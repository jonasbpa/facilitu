import {
  isBillPaymentOutflow,
  isQualifiedBillPaymentDebit,
  isQualifiedCardPaymentCredit,
  type PaymentSignals,
  sameOutflow,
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
  /** Normalized merchant, when known. */
  merchantKey?: string | null;
}

/** A card credit already paired with a debit, as `matchTransfers` needs to know it. */
export interface PairedCardCredit {
  accountId: string;
  date: DateOnly;
  amountCents: Cents;
  status?: 'PENDING' | 'POSTED';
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
}

/** Days between a PENDING card credit and the POSTED one that settles it. */
const REPLACEMENT_DAYS = 5;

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
  { today, maxDays = 5 }: { today?: DateOnly; maxDays?: number } = {},
): boolean {
  if (debit.accountType === 'CREDIT_CARD' || credit.accountType !== 'CREDIT_CARD') return false;
  if (credit.amountCents <= 0 || debit.amountCents !== -credit.amountCents) return false;
  if (!credit.connectionId || debit.connectionId !== credit.connectionId) return false;
  if (today && (debit.date > today || credit.date > today)) return false;
  if (Math.abs(daysBetween(debit.date, credit.date)) > maxDays) return false;
  if (debit.status === 'PENDING' && credit.status === 'PENDING') return false;
  return isQualifiedBillPaymentDebit(debit) && isQualifiedCardPaymentCredit(credit);
}

export interface Copy {
  id: string;
  accountId: string;
  amountCents: Cents;
  date: DateOnly;
}

const sameReplacementSlot = (a: Copy, b: Copy) =>
  a.accountId === b.accountId &&
  a.amountCents === b.amountCents &&
  Math.abs(daysBetween(a.date, b.date)) <= REPLACEMENT_DAYS;

/**
 * Pairs each copy on one side with at most one copy on the other side (same account, same
 * amount, a few days apart), as many as possible and the closest dates first, whatever order
 * the rows come in. Used for a PENDING row and the POSTED row the bank re-issued for it.
 * Returns left id → right id.
 */
export function matchCopies<T extends Copy>(
  left: readonly T[],
  right: readonly T[],
  { days = REPLACEMENT_DAYS, allow }: { days?: number; allow?: (a: T, b: T) => boolean } = {},
): Map<string, string> {
  const edges = left.flatMap((a) =>
    right
      .filter(
        (b) =>
          a.id !== b.id &&
          a.accountId === b.accountId &&
          a.amountCents === b.amountCents &&
          Math.abs(daysBetween(a.date, b.date)) <= days &&
          (!allow || allow(a, b)),
      )
      .map((b) => ({ left: a.id, right: b.id, cost: Math.abs(daysBetween(a.date, b.date)) })),
  );
  return minCostMaxMatching(edges);
}

/**
 * Card credits that are a copy of one payment the bank returns twice. A credit whose opposite
 * copy (PENDING for POSTED, POSTED for PENDING) already paired is that same payment; a PENDING
 * credit also gives way to an unpaired POSTED copy. One to one, so a second credit of the same
 * amount stays eligible as another payment; a copy a person showed again is never suppressed.
 */
function replacedCardCredits(
  credits: readonly TransferCandidate[],
  paired: readonly PairedCardCredit[],
): Set<string> {
  const eligible = credits.filter((credit) => !credit.userShown && credit.status);
  const pairedCopies = paired.map((other, index) => ({ ...other, id: `paired:${String(index)}` }));
  const edges = eligible.flatMap((credit) =>
    pairedCopies
      .filter((copy) => copy.status && copy.status !== credit.status)
      .filter((copy) => sameReplacementSlot(copy, credit))
      .map((copy) => ({
        left: credit.id,
        right: copy.id,
        cost: Math.abs(daysBetween(copy.date, credit.date)),
      })),
  );
  const replaced = new Set(minCostMaxMatching(edges).keys());
  const rest = eligible.filter((credit) => !replaced.has(credit.id));
  const copies = matchCopies(
    rest.filter((credit) => credit.status === 'PENDING'),
    rest.filter((credit) => credit.status === 'POSTED'),
  );
  for (const pendingId of copies.keys()) replaced.add(pendingId);
  return replaced;
}

/**
 * Pairs money leaving one of the household's accounts with the same amount arriving on another
 * of its accounts within a few days (docs/architecture.md). Without this, paying the card bill
 * counts twice: once as the purchases on the card, once as the payment from checking.
 *
 * 1. Card bill payments, on strong evidence only: a qualified card payment credit pairs with a
 *    qualified bill payment of the exact amount from the card's own bank login
 *    (`isCardPaymentPair`), as a minimum-cost maximum matching (closest dates first). A PENDING/POSTED copy of one payment
 *    pairs once, and a PENDING debit whose POSTED copy is there never pays: the copy does.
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
  { maxDays = 3, maxCardPaymentDays = 5, pairedCardCredits = [], today }: TransferMatchOptions = {},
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
  const settledCopies = new Set(
    matchCopies(
      outflows.filter((outflow) => outflow.status === 'PENDING' && !outflow.userShown),
      outflows.filter((outflow) => outflow.status === 'POSTED'),
      { allow: sameOutflow },
    ).keys(),
  );
  const edges = cardCredits.flatMap((card) =>
    outflows
      .filter(
        (outflow) =>
          !settledCopies.has(outflow.id) &&
          isCardPaymentPair(outflow, card, { today, maxDays: maxCardPaymentDays }),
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
