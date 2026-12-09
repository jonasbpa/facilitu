import {
  isBillPaymentOutflow,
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

/** A card credit already paired with a debit, as `matchTransfers` needs to know it. */
export interface PairedCardCredit {
  accountId: string;
  date: DateOnly;
  amountCents: Cents;
  status?: 'PENDING' | 'POSTED';
  providerId?: string | null;
}

export interface TransferMatchOptions {
  /** Days between the two legs of a transfer between bank accounts. */
  maxDays?: number;
  /** Days allowed when one leg is on a credit card (bill payment). */
  maxCardPaymentDays?: number;
  /** Card credits already paired: their PENDING/POSTED twin is the same payment, not another. */
  pairedCardCredits?: readonly PairedCardCredit[];
  /** Rows dated after this day (scheduled money) never pair. */
  today?: DateOnly;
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

/** Two rows of one account that share the institution's id: one payment returned twice. */
const sameIdentity = (
  a: { accountId: string; providerId?: string | null },
  b: { accountId: string; providerId?: string | null },
) => a.accountId === b.accountId && !!a.providerId && a.providerId === b.providerId;

/**
 * Card credits that are a copy of one payment the bank returns twice, known only by a shared
 * institution id: a credit whose copy already paired is that same payment, and a PENDING credit
 * gives way to its POSTED copy. Amount and date alone never make a copy, so a second payment of
 * the same amount stays eligible; a copy a person showed again is never suppressed.
 */
function replacedCardCredits(
  credits: readonly TransferCandidate[],
  paired: readonly PairedCardCredit[],
): Set<string> {
  const replaced = new Set<string>();
  for (const credit of credits) {
    if (credit.userShown) continue;
    const pairedCopy = paired.some((other) => sameIdentity(other, credit));
    const postedCopy =
      credit.status === 'PENDING' &&
      credits.some(
        (other) =>
          other.id !== credit.id && other.status === 'POSTED' && sameIdentity(other, credit),
      );
    if (pairedCopy || postedCopy) replaced.add(credit.id);
  }
  return replaced;
}

/**
 * Pairs money leaving one of the household's accounts with the same amount arriving on another
 * of its accounts within a few days (docs/architecture.md). Without this, paying the card bill
 * counts twice: once as the purchases on the card, once as the payment from checking.
 *
 * 1. Card bill payments, on strong evidence only: a qualified card payment credit pairs with a
 *    qualified bill payment of the exact amount from the card's own bank login
 *    (`isCardPaymentPair`; never on a login with more than one card), as a minimum-cost maximum
 *    matching (closest dates first). Copies of one payment (same institution id) pair once, and
 *    a PENDING debit whose POSTED copy is there never pays: the copy does.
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
    pairedCardCredits = [],
    today,
    ambiguousLogins,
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
  const replaced = replacedCardCredits(payable, pairedCardCredits);
  const cardCredits = payable.filter((credit) => !replaced.has(credit.id));
  // A PENDING debit whose POSTED copy (same institution id) is here never pays: the copy does.
  const settledCopies = new Set(
    outflows
      .filter(
        (outflow) =>
          outflow.status === 'PENDING' &&
          !outflow.userShown &&
          outflows.some((other) => other.status === 'POSTED' && sameIdentity(other, outflow)),
      )
      .map((outflow) => outflow.id),
  );
  const edges = cardCredits.flatMap((card) =>
    outflows
      .filter(
        (outflow) =>
          !settledCopies.has(outflow.id) &&
          isCardPaymentPair(outflow, card, { today, maxDays: maxCardPaymentDays, ambiguousLogins }),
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
    if (used.has(outflow.id) || isBillPaymentOutflow(outflow)) continue;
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
