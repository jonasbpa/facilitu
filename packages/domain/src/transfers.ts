import {
  cardCreditKind,
  isBillPaymentOutflow,
  isExternalBillPayment,
  isLoanTaggedBillPayment,
  isTransferLikeOutflow,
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
  /**
   * Bank logins that own a card. A debit from such a login most likely pays that card, so it
   * pays another card only when nothing else can.
   */
  cardLogins?: readonly string[];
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
 * Three steps, deterministic:
 *
 * 1. Tagged card payments. Credits on a card that may be bill payments (`cardCreditKind`) pair
 *    with bill-payment outflows of the exact amount. Each tier is a minimum-cost maximum
 *    matching: as many payments as possible pair, then the card's own bank login wins, then a
 *    login without a card of its own (a debit from a login that owns another card most likely
 *    pays that card), then the closest dates. A PENDING/POSTED copy of one payment pairs once,
 *    and a PENDING debit whose POSTED copy is there never pays a card: the copy does.
 * 2. Account pass. Outflows in date order take the closest unpaired inflow of the exact opposite
 *    amount on another non-card account. A bill payment never takes part: it waits for its card
 *    credit, which some banks (Inter) post days later, instead of pairing with an unrelated
 *    transfer of the same amount (a savings box redemption, a Pix to oneself).
 * 3. Untagged card payments, from what is left (`cardPaymentTier` 1-3): a transfer whose money
 *    arrived on another household account already paired in step 2 and never pays a card.
 *
 * Money only leaves a credit card as a purchase or a fee, never toward another account: a card
 * leg is always the inflow, so card outflows are never paired. Refunds, cashback and fee
 * reversals on a card are not payments and are never paired either. Rows dated after `today`
 * (scheduled money) never pair. Callers pass only unpaired, non-ignored rows.
 */
export function matchTransfers(
  candidates: readonly TransferCandidate[],
  {
    maxDays = 3,
    maxCardPaymentDays = 5,
    pairedCardCredits = [],
    today,
    cardLogins = [],
  }: TransferMatchOptions = {},
): [outflowId: string, inflowId: string][] {
  // Scheduled money (dated after today) has not moved yet.
  const current = today ? candidates.filter((candidate) => candidate.date <= today) : candidates;
  const outflows = current
    .filter((candidate) => candidate.amountCents < 0 && !isCard(candidate))
    .sort(byDateThenId);
  const used = new Set<string>();
  const pairs: [string, string][] = [];
  const ownsCard = new Set(cardLogins);

  // 1. Card pass, one tier at a time.
  const payable = current.filter(
    (candidate) =>
      isCard(candidate) && candidate.amountCents > 0 && cardCreditKind(candidate) !== 'NOT_PAYMENT',
  );
  const replaced = replacedCardCredits(payable, pairedCardCredits);
  const cardCredits = payable.filter((credit) => !replaced.has(credit.id)).sort(byDateThenId);
  // A PENDING debit pays only while its settled copy is not there (Inter shows its bill debit
  // as PENDING for a day); each POSTED copy stands for one PENDING debit.
  const settledCopies = new Set(
    matchCopies(
      outflows.filter((outflow) => outflow.status === 'PENDING' && !outflow.userShown),
      outflows.filter((outflow) => outflow.status === 'POSTED'),
      { allow: sameOutflow },
    ).keys(),
  );
  type Edge = { left: string; right: string; cost: number };
  const edgesByTier = new Map<number, Edge[]>();
  // Only outflows of the exact amount can pay a credit: bucket them once.
  const outflowsByAmount = new Map<Cents, TransferCandidate[]>();
  for (const outflow of outflows) {
    const list = outflowsByAmount.get(-outflow.amountCents) ?? [];
    list.push(outflow);
    outflowsByAmount.set(-outflow.amountCents, list);
  }
  for (const card of cardCredits) {
    const kind = cardCreditKind(card) === 'PAYMENT' ? 0 : 1;
    for (const outflow of outflowsByAmount.get(card.amountCents) ?? []) {
      if (outflow.accountId === card.accountId) continue;
      if (settledCopies.has(outflow.id)) continue;
      const distance = Math.abs(daysBetween(outflow.date, card.date));
      if (distance > maxCardPaymentDays) continue;
      const tier = cardPaymentTier(outflow, card);
      if (tier === null) continue;
      const sameLogin = Boolean(outflow.connectionId) && outflow.connectionId === card.connectionId;
      // A debit from a login that owns another card pays that card, unless it is a boleto (how
      // one bank pays another's bill): it never pays this one, even when it arrives first.
      if (
        !sameLogin &&
        outflow.connectionId &&
        ownsCard.has(outflow.connectionId) &&
        !isExternalBillPayment(outflow)
      ) {
        continue;
      }
      // The card's own login first; then a login without a card of its own; a login that owns
      // another card last, since its debit most likely pays that card.
      const login = sameLogin
        ? 0
        : outflow.connectionId && ownsCard.has(outflow.connectionId)
          ? 2_000_000
          : 1_000_000;
      const edges = edgesByTier.get(tier) ?? [];
      edges.push({ left: card.id, right: outflow.id, cost: login + distance * 10 + kind });
      edgesByTier.set(tier, edges);
    }
  }
  // Inside a tier: as many pairs as possible, then the cheapest (own login, closest dates).
  const runTier = (tier: number) => {
    const edges = (edgesByTier.get(tier) ?? []).filter(
      (edge) => !used.has(edge.left) && !used.has(edge.right),
    );
    for (const [cardId, outflowId] of minCostMaxMatching(edges)) {
      used.add(outflowId);
      used.add(cardId);
      pairs.push([outflowId, cardId]);
    }
  };

  runTier(0);

  // 2. Account pass, before untagged card payments: a Pix whose money arrived on another
  // household account is that transfer, not a card payment.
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

  // 3. Untagged card payments, from what is left.
  for (const tier of TIERS.slice(1)) runTier(tier);
  return pairs;
}
