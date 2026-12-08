import {
  cardCreditKind,
  isBillPaymentOutflow,
  isLoanTaggedBillPayment,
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
  /** PENDING rows may come back POSTED under another id (Inter, C6). */
  status?: 'PENDING' | 'POSTED';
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
}

/** Days between a PENDING card credit and the POSTED one that settles it. */
const REPLACEMENT_DAYS = 5;

const isCard = (candidate: TransferCandidate) => candidate.accountType === 'CREDIT_CARD';
const byDateThenId = (a: TransferCandidate, b: TransferCandidate) =>
  a.date.localeCompare(b.date) || a.id.localeCompare(b.id);

/**
 * How well an outflow fits as the payment of a card credit, lower is better; null = never.
 * 0: a bill payment ("Pagamento de fatura", "Credit card payment"); 1: an untagged transfer from
 * the card's own bank login; 2: an untagged transfer from elsewhere (a Pix to the issuer); 3: a
 * bare debit the card's own bank tags as a loan (C6 "C6 BANK"), last so a real transfer wins.
 * Spending never pays a bill, not even from the card's own login.
 */
function cardPaymentTier(outflow: TransferCandidate, card: TransferCandidate): number | null {
  if (isBillPaymentOutflow(outflow)) return 0;
  const sameLogin = Boolean(outflow.connectionId) && outflow.connectionId === card.connectionId;
  if (isTransferLikeOutflow(outflow)) return sameLogin ? 1 : 2;
  if (sameLogin && isLoanTaggedBillPayment(outflow)) return 3;
  return null;
}

const TIERS = [0, 1, 2, 3];

const sameReplacementSlot = (
  a: { accountId: string; amountCents: Cents; date: DateOnly },
  b: { accountId: string; amountCents: Cents; date: DateOnly },
) =>
  a.accountId === b.accountId &&
  a.amountCents === b.amountCents &&
  Math.abs(daysBetween(a.date, b.date)) <= REPLACEMENT_DAYS;

/**
 * Card credits that are the PENDING/POSTED copy of one payment the bank still returns twice.
 * A credit whose opposite copy (PENDING for POSTED, POSTED for PENDING) already paired is that
 * same payment; a PENDING credit also gives way to an unpaired POSTED twin. Each copy stands
 * for one payment only, so a second credit of the same amount stays eligible as another
 * payment.
 */
function replacedCardCredits(
  credits: readonly TransferCandidate[],
  paired: readonly PairedCardCredit[],
): Set<string> {
  const replaced = new Set<string>();
  const usedPaired = new Set<number>();
  const usedPosted = new Set<string>();
  const opposite = (status: string | undefined) =>
    status === 'PENDING' ? 'POSTED' : status === 'POSTED' ? 'PENDING' : null;
  const ordered = [...credits].sort(
    (a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id),
  );
  for (const credit of ordered) {
    const want = opposite(credit.status);
    if (!want) continue;
    const index = paired.findIndex(
      (other, position) =>
        !usedPaired.has(position) && other.status === want && sameReplacementSlot(other, credit),
    );
    if (index === -1) continue;
    usedPaired.add(index);
    replaced.add(credit.id);
  }
  for (const credit of ordered) {
    if (credit.status !== 'PENDING' || replaced.has(credit.id)) continue;
    const twin = ordered.find(
      (other) =>
        other.status === 'POSTED' &&
        !usedPosted.has(other.id) &&
        !replaced.has(other.id) &&
        sameReplacementSlot(other, credit),
    );
    if (!twin) continue;
    usedPosted.add(twin.id);
    replaced.add(credit.id);
  }
  return replaced;
}

/**
 * Pairs money leaving one of the household's accounts with the same amount arriving on another
 * of its accounts within a few days (docs/architecture.md). Without this, paying the card bill
 * counts twice: once as the purchases on the card, once as the payment from checking.
 *
 * Three steps, deterministic:
 *
 * 1. Tagged card payments. Credits on a card that may be bill payments (`cardCreditKind`) pair
 *    with bill-payment outflows of the exact amount. Each tier is a maximum matching, so as many
 *    payments as possible pair, two cards with the same amount each get their own payer, a
 *    card's own-login pair is kept when another pairing exists, and a PENDING/POSTED copy of one
 *    payment pairs once. A PENDING debit whose POSTED copy is there
 *    never pays a card: the copy does.
 * 2. Account pass. Outflows in date order take the closest unpaired inflow of the exact opposite
 *    amount on another non-card account. A bill payment never takes part: it waits for its card
 *    credit, which some banks (Inter) post days later, instead of pairing with an unrelated
 *    transfer of the same amount (a savings box redemption, a Pix to oneself).
 * 3. Untagged card payments, from what is left (`cardPaymentTier` 1-3): a transfer whose money
 *    arrived on another household account already paired in step 2 and never pays a card.
 *
 * Money only leaves a credit card as a purchase or a fee, never toward another account: a card
 * leg is always the inflow, so card outflows are never paired. Refunds, cashback and fee
 * reversals on a card are not payments and are never paired either. Callers pass only unpaired,
 * non-ignored rows.
 */
export function matchTransfers(
  candidates: readonly TransferCandidate[],
  { maxDays = 3, maxCardPaymentDays = 5, pairedCardCredits = [] }: TransferMatchOptions = {},
): [outflowId: string, inflowId: string][] {
  const outflows = candidates
    .filter((candidate) => candidate.amountCents < 0 && !isCard(candidate))
    .sort(byDateThenId);
  const used = new Set<string>();
  const pairs: [string, string][] = [];

  // 1. Card pass, one tier at a time. Inside a tier, a maximum matching (augmenting paths)
  // pairs as many credits as possible, so the closest pair never blocks a complete pairing;
  // each credit tries the card's own bank login and closer dates first.
  const payable = candidates.filter(
    (candidate) =>
      isCard(candidate) && candidate.amountCents > 0 && cardCreditKind(candidate) !== 'NOT_PAYMENT',
  );
  const replaced = replacedCardCredits(payable, pairedCardCredits);
  const cardCredits = payable.filter((credit) => !replaced.has(credit.id)).sort(byDateThenId);
  type Option = { outflow: TransferCandidate; rank: number[] };
  const settledCopies = new Set(
    outflows
      .filter(
        (outflow) =>
          outflow.status === 'PENDING' &&
          outflows.some(
            (other) =>
              other.status === 'POSTED' && sameReplacementSlot(other, outflow) && other !== outflow,
          ),
      )
      .map((outflow) => outflow.id),
  );
  const optionsByTier = new Map<number, Map<string, Option[]>>();
  for (const card of cardCredits) {
    const kind = cardCreditKind(card) === 'PAYMENT' ? 0 : 1;
    for (const outflow of outflows) {
      if (outflow.accountId === card.accountId || outflow.amountCents !== -card.amountCents) {
        continue;
      }
      // A PENDING debit pays only while its settled copy is not there (Inter shows its bill debit
      // as PENDING for a day); once the POSTED copy exists, that copy is the payment.
      if (outflow.status === 'PENDING' && settledCopies.has(outflow.id)) continue;
      const distance = Math.abs(daysBetween(outflow.date, card.date));
      if (distance > maxCardPaymentDays) continue;
      const tier = cardPaymentTier(outflow, card);
      if (tier === null) continue;
      const sameLogin = outflow.connectionId && outflow.connectionId === card.connectionId ? 0 : 1;
      const byCard = optionsByTier.get(tier) ?? new Map<string, Option[]>();
      const options = byCard.get(card.id) ?? [];
      options.push({ outflow, rank: [sameLogin, distance, kind] });
      byCard.set(card.id, options);
      optionsByTier.set(tier, byCard);
    }
  }
  const runTier = (tier: number) => {
    const byCard = optionsByTier.get(tier);
    if (!byCard) return;
    for (const options of byCard.values()) {
      options.sort((a, b) => {
        for (let index = 0; index < a.rank.length; index += 1) {
          const diff = (a.rank[index] ?? 0) - (b.rank[index] ?? 0);
          if (diff !== 0) return diff;
        }
        return byDateThenId(a.outflow, b.outflow);
      });
    }
    // outflow id → card id, for this tier.
    const owner = new Map<string, string>();
    // A free outflow is taken before another credit is moved, so a credit keeps its own-login
    // pair unless moving it is the only way to pair one more payment.
    const augment = (cardId: string, seen: Set<string>): boolean => {
      const options = (byCard.get(cardId) ?? []).filter(
        ({ outflow }) => !used.has(outflow.id) && !seen.has(outflow.id),
      );
      const free = options.find(({ outflow }) => !owner.has(outflow.id));
      if (free) {
        seen.add(free.outflow.id);
        owner.set(free.outflow.id, cardId);
        return true;
      }
      for (const { outflow } of options) {
        if (seen.has(outflow.id)) continue;
        seen.add(outflow.id);
        const current = owner.get(outflow.id);
        if (current === undefined || augment(current, seen)) {
          owner.set(outflow.id, cardId);
          return true;
        }
      }
      return false;
    };
    for (const card of cardCredits) {
      if (used.has(card.id) || !byCard.has(card.id)) continue;
      augment(card.id, new Set());
    }
    for (const [outflowId, cardId] of owner) {
      used.add(outflowId);
      used.add(cardId);
      pairs.push([outflowId, cardId]);
    }
  };

  runTier(0);

  // 2. Account pass, before untagged card payments: a Pix whose money arrived on another
  // household account is that transfer, not a card payment.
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

  // 3. Untagged card payments, from what is left.
  for (const tier of TIERS.slice(1)) runTier(tier);
  return pairs;
}
