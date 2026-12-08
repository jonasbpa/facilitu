import {
  cardCreditKind,
  isBillPaymentOutflow,
  isLoanOutflow,
  isTransferLikeOutflow,
  type PaymentSignals,
} from './card-payments.js';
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
}

export interface TransferMatchOptions {
  /** Days between the two legs of a transfer between bank accounts. */
  maxDays?: number;
  /** Days allowed when one leg is on a credit card (bill payment). */
  maxCardPaymentDays?: number;
}

const isCard = (candidate: TransferCandidate) => candidate.accountType === 'CREDIT_CARD';
const byDateThenId = (a: TransferCandidate, b: TransferCandidate) =>
  a.date.localeCompare(b.date) || a.id.localeCompare(b.id);

/**
 * How well an outflow fits as the payment of a card credit, lower is better; null = never.
 * A bill payment ("Pagamento de fatura", "Credit card payment") beats an outflow from the
 * card's own bank login, which beats an untagged transfer (a Pix to the issuer). Outflows with
 * a spending category never pay a bill, not even from the card's own login.
 */
function cardPaymentTier(outflow: TransferCandidate, card: TransferCandidate): number | null {
  if (isBillPaymentOutflow(outflow)) return 0;
  const transferLike = isTransferLikeOutflow(outflow);
  const sameLogin = Boolean(outflow.connectionId) && outflow.connectionId === card.connectionId;
  // From the card's own login, C6 tags the bill payment as a loan ("C6 BANK", Loans).
  if (sameLogin && (transferLike || isLoanOutflow(outflow))) return 1;
  if (transferLike) return 2;
  return null;
}

/**
 * Pairs money leaving one of the household's accounts with the same amount arriving on another
 * of its accounts within a few days (docs/architecture.md). Without this, paying the card bill
 * counts twice: once as the purchases on the card, once as the payment from checking.
 *
 * Two passes, deterministic:
 *
 * 1. Card pass. Each credit on a card that may be a bill payment (`cardCreditKind`) takes the
 *    best unpaired outflow of the exact amount: bill payments first, then the card’s own bank
 *    login, then untagged transfers; within that, the card's own bank login, closer dates and
 *    lower ids break ties. All candidate edges are ranked together, so two cards with the same
 *    amount each get their own payer.
 * 2. Account pass. Outflows in date order take the closest unpaired inflow of the exact opposite
 *    amount on another non-card account. A bill payment never takes part: it waits for its card
 *    credit, which some banks (Inter) post days later, instead of pairing with an unrelated
 *    transfer of the same amount (a savings box redemption, a Pix to oneself).
 *
 * Money only leaves a credit card as a purchase or a fee, never toward another account: a card
 * leg is always the inflow, so card outflows are never paired. Refunds, cashback and fee
 * reversals on a card are not payments and are never paired either. Callers pass only unpaired,
 * non-ignored rows.
 */
export function matchTransfers(
  candidates: readonly TransferCandidate[],
  { maxDays = 3, maxCardPaymentDays = 5 }: TransferMatchOptions = {},
): [outflowId: string, inflowId: string][] {
  const outflows = candidates
    .filter((candidate) => candidate.amountCents < 0 && !isCard(candidate))
    .sort(byDateThenId);
  const used = new Set<string>();
  const pairs: [string, string][] = [];

  // 1. Card pass.
  const cardCredits = candidates
    .filter(
      (candidate) =>
        isCard(candidate) &&
        candidate.amountCents > 0 &&
        cardCreditKind(candidate) !== 'NOT_PAYMENT',
    )
    .sort(byDateThenId);
  const edges: { outflow: TransferCandidate; card: TransferCandidate; rank: number[] }[] = [];
  for (const card of cardCredits) {
    const kind = cardCreditKind(card) === 'PAYMENT' ? 0 : 1;
    for (const outflow of outflows) {
      if (outflow.accountId === card.accountId || outflow.amountCents !== -card.amountCents) {
        continue;
      }
      const distance = Math.abs(daysBetween(outflow.date, card.date));
      if (distance > maxCardPaymentDays) continue;
      const tier = cardPaymentTier(outflow, card);
      if (tier === null) continue;
      const sameLogin = outflow.connectionId && outflow.connectionId === card.connectionId ? 0 : 1;
      edges.push({ outflow, card, rank: [tier, sameLogin, distance, kind] });
    }
  }
  edges.sort((a, b) => {
    for (let index = 0; index < a.rank.length; index += 1) {
      const diff = (a.rank[index] ?? 0) - (b.rank[index] ?? 0);
      if (diff !== 0) return diff;
    }
    return byDateThenId(a.card, b.card) || byDateThenId(a.outflow, b.outflow);
  });
  for (const { outflow, card } of edges) {
    if (used.has(outflow.id) || used.has(card.id)) continue;
    used.add(outflow.id);
    used.add(card.id);
    pairs.push([outflow.id, card.id]);
  }

  // 2. Account pass.
  const inflows = candidates.filter((candidate) => candidate.amountCents > 0 && !isCard(candidate));
  for (const outflow of outflows) {
    if (used.has(outflow.id) || isBillPaymentOutflow(outflow)) continue;
    let best: TransferCandidate | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const inflow of inflows) {
      if (used.has(inflow.id) || inflow.accountId === outflow.accountId) continue;
      if (inflow.amountCents !== -outflow.amountCents) continue;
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
