import {
  isBillPaymentOutflow,
  isChargeReduction,
  isQualifiedBillPaymentDebit,
  isQualifiedCardPaymentCredit,
  type PaymentSignals,
} from './card-payments.js';
import { minCostMaxMatching } from './assignment.js';
import { type DateOnly, daysBetween } from './dates.js';
import type { Cents } from './money.js';

export interface TransferCandidate extends PaymentSignals {
  id: string;
  accountId: string;
  /** Credit card bill payments land on the card a few days after leaving checking. */
  accountType: string;
  /** Provider connection (one bank login): a card and the account that pays it share one. */
  connectionId?: string | null;
  date: DateOnly;
  amountCents: Cents;
  /** PENDING rows may come back POSTED under another id (Inter, C6). */
  status?: 'PENDING' | 'POSTED';
  /** A person showed this row again after a sync hid it as a copy: never treat it as one. */
  userShown?: boolean;
  /** The institution's own id: two rows are one payment's copies only when they share it. */
  providerId?: string | null;
  /** Normalized merchant, when known. */
  merchantKey?: string | null;
}

/** A row already in a pair, by the institution id it carries on its account. */
export interface PairedIdentity {
  accountId: string;
  providerId?: string | null;
}

export interface TransferMatchOptions {
  /** Days between the two legs of a transfer between bank accounts. */
  maxDays?: number;
  /** Days allowed when one leg is on a credit card (bill payment). */
  maxCardPaymentDays?: number;
  /** Rows already paired: any other row with the same identity is that payment, never another. */
  pairedIdentities?: readonly PairedIdentity[];
  /** Rows dated after this day (scheduled money) never pair. */
  today?: DateOnly;
  /**
   * Every other row the bill reads for the card identities among the candidates, from any date
   * (the candidates come from a date window): they decide with the candidates whether an
   * identity agrees (`cardIdentityAgrees`), never pair themselves.
   */
  identityObservations?: readonly IdentityObservation[];
  /**
   * Bank logins with more than one card: a debit does not say which card it paid, so a card
   * credit on such a login never pairs.
   */
  ambiguousLogins?: ReadonlySet<string>;
}

const isCard = (candidate: TransferCandidate) => candidate.accountType === 'CREDIT_CARD';
const byDateThenId = (a: TransferCandidate, b: TransferCandidate) =>
  a.date.localeCompare(b.date) || a.id.localeCompare(b.id);

/** One leg of a card bill payment pair, as `isCardPaymentPair` checks it. */
export interface CardPaymentLeg extends PaymentSignals {
  accountType: string;
  connectionId?: string | null;
  date: DateOnly;
  amountCents: Cents;
  status?: 'PENDING' | 'POSTED';
}

/**
 * Whether a bank debit and a card credit are strong evidence of one bill payment (both when
 * matching and when a stored pair is counted): a bank account and a card of the same bank login,
 * exact opposite amounts a few days apart, neither dated after `today`, at least one leg POSTED
 * (two PENDING legs prove no money left), and a qualified bill payment descriptor on both legs.
 * Anything else (a Pix, TED or boleto from another bank, an untagged transfer, text that only
 * mentions a "fatura") stays unpaired: a pair is permanent, so it is never a guess.
 */
export function isCardPaymentPair(
  debit: CardPaymentLeg,
  credit: CardPaymentLeg,
  {
    today,
    maxDays = 5,
    ambiguousLogins,
  }: { today?: DateOnly; maxDays?: number; ambiguousLogins?: ReadonlySet<string> } = {},
): boolean {
  if (debit.accountType === 'CREDIT_CARD' || credit.accountType !== 'CREDIT_CARD') return false;
  if (credit.amountCents <= 0 || debit.amountCents !== -credit.amountCents) return false;
  if (!credit.connectionId || debit.connectionId !== credit.connectionId) return false;
  if (ambiguousLogins?.has(credit.connectionId)) return false;
  if (today && (debit.date > today || credit.date > today)) return false;
  if (Math.abs(daysBetween(debit.date, credit.date)) > maxDays) return false;
  if (debit.status === 'PENDING' && credit.status === 'PENDING') return false;
  return isQualifiedBillPaymentDebit(debit) && isQualifiedCardPaymentCredit(credit);
}

/** One row of a card identity, as the bill reads it. */
export interface CardObservation extends PaymentSignals {
  date: DateOnly;
  amountCents: Cents;
  status?: 'PENDING' | 'POSTED';
}

/** A row of a card identity outside the candidates, by its id, account and institution id. */
export interface IdentityObservation extends CardObservation {
  id: string;
  accountId: string;
  providerId?: string | null;
}

/**
 * Whether every row of one card identity (the rows sharing a card and an institution id, the
 * paired credit included) agrees as the bill reads them with the debit that would pay it: one
 * positive amount (money out under the id contests it), no POSTED refund (by the bank or by a
 * person's category, `isChargeReduction`), and every date and the debit's within `maxDays` of
 * each other. Otherwise the bill counts nothing of it, so it never pairs, and a pair moved onto
 * it is released.
 */
export function cardIdentityAgrees(
  observations: readonly CardObservation[],
  debitDate: DateOnly,
  maxDays = 5,
): boolean {
  const [first] = observations;
  if (!first) return true;
  if (observations.some((row) => row.amountCents <= 0 || row.amountCents !== first.amountCents)) {
    return false;
  }
  if (observations.some((row) => row.status !== 'PENDING' && isChargeReduction(row))) return false;
  const dates = [debitDate, ...observations.map((row) => row.date)].sort();
  return daysBetween(dates[0] ?? debitDate, dates.at(-1) ?? debitDate) <= maxDays;
}

const identityOf = (row: { accountId: string; providerId?: string | null }) =>
  row.providerId ? `${row.accountId}|${row.providerId}` : null;

/**
 * Rows that may not take part in a card payment pair because another row is the same payment
 * (docs/architecture.md): one institution id on one account is one unit of evidence. A row whose
 * identity is already paired never pairs again; of a PENDING and a POSTED copy only the POSTED one
 * may pair; and two POSTED (or two PENDING, with no POSTED) rows of one identity are a conflict
 * left unresolved. Amount and date alone never make a copy, and a row a person showed again
 * counts on its own.
 */
function unresolvedAliases(
  rows: readonly TransferCandidate[],
  paired: readonly PairedIdentity[],
): Set<string> {
  const pairedKeys = new Set(paired.map(identityOf).filter((key) => key !== null));
  const groups = new Map<string, TransferCandidate[]>();
  for (const row of rows) {
    const key = row.userShown ? null : identityOf(row);
    if (key === null) continue;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const excluded = new Set<string>();
  for (const [key, group] of groups) {
    const posted = group.filter((row) => row.status !== 'PENDING');
    const pending = group.filter((row) => row.status === 'PENDING');
    const blocked = pairedKeys.has(key)
      ? group
      : posted.length > 1 || (posted.length === 0 && pending.length > 1)
        ? group
        : posted.length === 1
          ? pending
          : [];
    for (const row of blocked) excluded.add(row.id);
  }
  return excluded;
}

/**
 * Pairs money leaving one of the household's accounts with the same amount arriving on another
 * of its accounts within a few days (docs/architecture.md). Without this, paying the card bill
 * counts twice: once as the purchases on the card, once as the payment from checking.
 *
 * 1. Card bill payments, on strong evidence only: a qualified card payment credit pairs with a
 *    qualified bill payment of the exact amount from the card's own bank login
 *    (`isCardPaymentPair`; never on a login with more than one card), as a minimum-cost maximum
 *    matching (closest dates first). One institution id on one account is one payment: it pairs
 *    once, through its POSTED copy, and conflicting copies stay unpaired (`unresolvedAliases`).
 * 2. Transfers between bank accounts: outflows in date order take the closest unpaired inflow of
 *    the exact opposite amount on another non-card account. A bill payment never takes part: it
 *    waits for its card credit instead of pairing with an unrelated transfer of the same amount
 *    (a savings box redemption, a Pix to oneself).
 *
 * Money only leaves a credit card as a purchase or a fee, never toward another account, so card
 * outflows are never paired; refunds, cashback and fee reversals are not payments and never
 * pair either. Rows dated after `today` (scheduled money) never pair. Callers pass only
 * unpaired, non-ignored rows.
 */
export function matchTransfers(
  candidates: readonly TransferCandidate[],
  {
    maxDays = 3,
    maxCardPaymentDays = 5,
    pairedIdentities = [],
    today,
    ambiguousLogins,
    identityObservations = [],
  }: TransferMatchOptions = {},
): [outflowId: string, inflowId: string][] {
  const current = today ? candidates.filter((candidate) => candidate.date <= today) : candidates;
  const outflows = current
    .filter((candidate) => candidate.amountCents < 0 && !isCard(candidate))
    .sort(byDateThenId);
  const used = new Set<string>();
  const pairs: [string, string][] = [];

  // 1. Card bill payments.
  const payable = current.filter(
    (candidate) =>
      isCard(candidate) && candidate.amountCents > 0 && isQualifiedCardPaymentCredit(candidate),
  );
  const aliases = unresolvedAliases(current, pairedIdentities);
  const cardCredits = payable.filter((credit) => !aliases.has(credit.id));
  const identityRows = (card: TransferCandidate): CardObservation[] => {
    if (!card.providerId) return [card];
    const own = (row: { accountId: string; providerId?: string | null }) =>
      row.accountId === card.accountId && row.providerId === card.providerId;
    const inWindow = current.filter(own);
    const seen = new Set(inWindow.map((row) => row.id));
    return [...inWindow, ...identityObservations.filter((row) => own(row) && !seen.has(row.id))];
  };
  const edges = cardCredits.flatMap((card) =>
    outflows
      .filter(
        (outflow) =>
          !aliases.has(outflow.id) &&
          isCardPaymentPair(outflow, card, {
            today,
            maxDays: maxCardPaymentDays,
            ambiguousLogins,
          }) &&
          cardIdentityAgrees(identityRows(card), outflow.date, maxCardPaymentDays),
      )
      .map((outflow) => ({
        left: card.id,
        right: outflow.id,
        cost: Math.abs(daysBetween(outflow.date, card.date)),
      })),
  );
  for (const [cardId, outflowId] of minCostMaxMatching(edges)) {
    used.add(cardId);
    used.add(outflowId);
    pairs.push([outflowId, cardId]);
  }

  // 2. Transfers between bank accounts.
  const inflowsByAmount = new Map<Cents, TransferCandidate[]>();
  for (const inflow of current) {
    if (inflow.amountCents <= 0 || isCard(inflow)) continue;
    const list = inflowsByAmount.get(inflow.amountCents) ?? [];
    list.push(inflow);
    inflowsByAmount.set(inflow.amountCents, list);
  }
  for (const outflow of outflows) {
    // A debit that may pay a card (read broadly, or a bank's own bill payment descriptor such as
    // C6's bare "C6 BANK") waits for its card credit: a pair is permanent.
    if (
      used.has(outflow.id) ||
      isBillPaymentOutflow(outflow) ||
      isQualifiedBillPaymentDebit(outflow)
    ) {
      continue;
    }
    let best: TransferCandidate | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const inflow of inflowsByAmount.get(-outflow.amountCents) ?? []) {
      if (used.has(inflow.id) || inflow.accountId === outflow.accountId) continue;
      const distance = Math.abs(daysBetween(outflow.date, inflow.date));
      if (distance > maxDays) continue;
      if (distance < bestDistance || (distance === bestDistance && best && inflow.id < best.id)) {
        best = inflow;
        bestDistance = distance;
      }
    }
    if (best) {
      used.add(outflow.id);
      used.add(best.id);
      pairs.push([outflow.id, best.id]);
    }
  }
  return pairs;
}
