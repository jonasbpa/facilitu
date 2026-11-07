import { type DateOnly, daysBetween } from './dates.js';
import type { Cents } from './money.js';

export interface TransferCandidate {
  id: string;
  accountId: string;
  /** Credit card bill payments land on the card a few days after leaving checking. */
  accountType: string;
  date: DateOnly;
  amountCents: Cents;
}

export interface TransferMatchOptions {
  /** Days between the two legs of a transfer between bank accounts. */
  maxDays?: number;
  /** Days allowed when one leg is on a credit card (bill payment). */
  maxCardPaymentDays?: number;
}

/**
 * Pairs money leaving one of the household's accounts with the same amount arriving on another
 * of its accounts within a few days (docs/PLAN.md section 6). Without this, paying the card bill
 * counts twice: once as the purchases on the card, once as the payment from checking.
 *
 * Greedy and deterministic: outflows in date order, each takes the closest unpaired inflow of
 * the exact opposite amount on another account. Callers pass only unpaired, non-ignored rows.
 *
 * Money only leaves a credit card as a purchase or a fee, never toward another account: a card
 * leg is always the inflow (the bill payment), so card outflows are never paired. Without this
 * guard a small purchase matched any Pix of the same amount and counted as a negative payment.
 */
export function matchTransfers(
  candidates: readonly TransferCandidate[],
  { maxDays = 3, maxCardPaymentDays = 5 }: TransferMatchOptions = {},
): [outflowId: string, inflowId: string][] {
  const inflows = candidates.filter((candidate) => candidate.amountCents > 0);
  const outflows = candidates
    .filter((candidate) => candidate.amountCents < 0 && candidate.accountType !== 'CREDIT_CARD')
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const used = new Set<string>();
  const pairs: [string, string][] = [];

  for (const outflow of outflows) {
    let best: TransferCandidate | undefined;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const inflow of inflows) {
      if (used.has(inflow.id) || inflow.accountId === outflow.accountId) continue;
      if (inflow.amountCents !== -outflow.amountCents) continue;
      const card = inflow.accountType === 'CREDIT_CARD' || outflow.accountType === 'CREDIT_CARD';
      const distance = Math.abs(daysBetween(outflow.date, inflow.date));
      if (distance > (card ? maxCardPaymentDays : maxDays)) continue;
      if (distance < bestDistance || (distance === bestDistance && best && inflow.id < best.id)) {
        best = inflow;
        bestDistance = distance;
      }
    }
    if (best) {
      used.add(best.id);
      pairs.push([outflow.id, best.id]);
    }
  }
  return pairs;
}
