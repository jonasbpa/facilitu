import { type DateOnly, daysBetween } from './dates.js';
import type { Cents } from './money.js';
import { monthOf } from './months.js';
import { foldText } from './text.js';

/**
 * Anomaly alerts (Phase 7, docs/PLAN.md): duplicate charges, subscription price increases and
 * bank fees (IOF, interest, late fees). Pure functions over the household's movements; the
 * worker turns findings into notifications, deduplicated by `key`.
 */
export interface Movement {
  id: string;
  accountId: string;
  date: DateOnly;
  /** Negative = money out. */
  amountCents: Cents;
  description: string;
  merchantKey: string | null;
  categoryKey: string | null;
  /** Installments repeat the same amount on purpose: never a duplicate. */
  installment: boolean;
}

export interface DuplicateCharge {
  key: string;
  ids: [string, string];
  description: string;
  amountCents: Cents;
  date: DateOnly;
}

/** Two equal charges at the same merchant on the same account within a day. */
export function findDuplicateCharges(
  movements: readonly Movement[],
  maxDays = 1,
): DuplicateCharge[] {
  const outflows = movements
    .filter((movement) => movement.amountCents < 0 && !movement.installment)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const used = new Set<string>();
  const found: DuplicateCharge[] = [];
  for (let i = 0; i < outflows.length; i += 1) {
    const first = outflows[i];
    if (!first || used.has(first.id)) continue;
    const identity = first.merchantKey ?? foldText(first.description);
    for (let j = i + 1; j < outflows.length; j += 1) {
      const second = outflows[j];
      if (!second) continue;
      if (daysBetween(first.date, second.date) > maxDays) break;
      if (
        used.has(second.id) ||
        second.accountId !== first.accountId ||
        second.amountCents !== first.amountCents ||
        (second.merchantKey ?? foldText(second.description)) !== identity
      ) {
        continue;
      }
      used.add(first.id);
      used.add(second.id);
      found.push({
        key: `duplicate:${first.id}:${second.id}`,
        ids: [first.id, second.id],
        description: first.description,
        amountCents: -first.amountCents,
        date: second.date,
      });
      break;
    }
  }
  return found;
}

export interface PriceIncrease {
  key: string;
  merchantKey: string;
  description: string;
  previousCents: Cents;
  currentCents: Cents;
  /** Month of the higher charge. */
  month: string;
}

/**
 * A subscription that got more expensive: the same merchant charged in at least `minMonths`
 * different months, and the latest charge is at least 5% (and R$ 1) above the one before.
 */
export function findPriceIncreases(
  movements: readonly Movement[],
  { minMonths = 3, minRatio = 0.05, minCents = 100 } = {},
): PriceIncrease[] {
  const byMerchant = new Map<string, Movement[]>();
  for (const movement of movements) {
    if (movement.amountCents >= 0 || movement.installment || !movement.merchantKey) continue;
    const list = byMerchant.get(movement.merchantKey) ?? [];
    list.push(movement);
    byMerchant.set(movement.merchantKey, list);
  }
  const found: PriceIncrease[] = [];
  for (const [merchantKey, list] of byMerchant) {
    // One charge per month: subscriptions bill monthly; several a month is regular shopping.
    const months = new Map<string, Movement[]>();
    for (const movement of list) {
      const month = monthOf(movement.date);
      months.set(month, [...(months.get(month) ?? []), movement]);
    }
    if (months.size < minMonths || [...months.values()].some((rows) => rows.length > 1)) continue;
    const ordered = [...months.entries()].sort(([a], [b]) => a.localeCompare(b));
    const [lastMonth, [last] = []] = ordered.at(-1) ?? [];
    const [, [previous] = []] = ordered.at(-2) ?? [];
    if (!lastMonth || !last || !previous) continue;
    const currentCents = -last.amountCents;
    const previousCents = -previous.amountCents;
    if (
      currentCents - previousCents >= minCents &&
      currentCents >= previousCents * (1 + minRatio)
    ) {
      found.push({
        key: `price:${merchantKey}:${lastMonth}`,
        merchantKey,
        description: last.description,
        previousCents,
        currentCents,
        month: lastMonth,
      });
    }
  }
  return found;
}

export type FeeKind = 'IOF' | 'INTEREST' | 'LATE_FEE' | 'ANNUAL_FEE' | 'BANK_FEE';

const FEE_PATTERNS: [FeeKind, RegExp][] = [
  ['IOF', /\biof\b/],
  ['INTEREST', /\b(juros|encargos?|rotativo)\b/],
  ['LATE_FEE', /\b(multa|mora)\b/],
  ['ANNUAL_FEE', /\banuidade\b/],
  ['BANK_FEE', /\b(tarifa|taxa de manutencao|cesta de servicos)\b/],
];

/**
 * Phrases that name a fee only to say there is none: cards report plain purchases as
 * "Compra a Vista sem Juros" until the merchant arrives.
 */
const WAIVED_FEE =
  /\b(sem|isent[oa]s? de|isencao de|livre de)\s+(juros|encargos?|multa|mora|anuidade|tarifas?|iof)\b/g;

/** What kind of fee a charge is, from its description or the bank_fees category. */
export function feeKindOf(movement: Pick<Movement, 'description' | 'categoryKey'>): FeeKind | null {
  const text = foldText(movement.description).replace(WAIVED_FEE, ' ');
  for (const [kind, pattern] of FEE_PATTERNS) if (pattern.test(text)) return kind;
  return movement.categoryKey === 'bank_fees' ? 'BANK_FEE' : null;
}

export interface FeeCharge {
  key: string;
  id: string;
  kind: FeeKind;
  description: string;
  amountCents: Cents;
  date: DateOnly;
}

/** Fees, interest and IOF the household paid: money that buys nothing. */
export function findFees(movements: readonly Movement[]): FeeCharge[] {
  return movements.flatMap((movement) => {
    if (movement.amountCents >= 0) return [];
    const kind = feeKindOf(movement);
    return kind
      ? [
          {
            key: `fee:${movement.id}`,
            id: movement.id,
            kind,
            description: movement.description,
            amountCents: -movement.amountCents,
            date: movement.date,
          },
        ]
      : [];
  });
}

export interface RecurringCandidate {
  merchantKey: string;
  description: string;
  /** Money in (salary, rent received) or out (subscriptions, bills). */
  direction: 'in' | 'out';
  /** Signed, the latest charge. */
  lastCents: Cents;
  /** Signed average of the months seen. */
  averageCents: Cents;
  lastDate: DateOnly;
  /** The day of the month it usually happens (the median). */
  dayOfMonth: number;
  months: number;
}

/**
 * Movements that look like recurring income or expenses: the same merchant and direction once a
 * month in at least `minMonths` different months, with amounts within `maxSpread` of their
 * average. Installments repeat by construction and are left out.
 */
export function findRecurringCandidates(
  movements: readonly Movement[],
  { minMonths = 3, maxSpread = 0.25 } = {},
): RecurringCandidate[] {
  const groups = new Map<string, Movement[]>();
  for (const movement of movements) {
    if (movement.installment || !movement.merchantKey || movement.amountCents === 0) continue;
    const key = `${movement.amountCents > 0 ? 'in' : 'out'}:${movement.merchantKey}`;
    groups.set(key, [...(groups.get(key) ?? []), movement]);
  }
  const found: RecurringCandidate[] = [];
  for (const list of groups.values()) {
    const months = new Map<string, Movement[]>();
    for (const movement of list) {
      const month = monthOf(movement.date);
      months.set(month, [...(months.get(month) ?? []), movement]);
    }
    if (months.size < minMonths || [...months.values()].some((rows) => rows.length > 1)) continue;
    const ordered = [...list].sort((a, b) => a.date.localeCompare(b.date));
    const average = Math.round(
      ordered.reduce((sum, movement) => sum + movement.amountCents, 0) / ordered.length,
    );
    if (
      ordered.some(
        (movement) => Math.abs(movement.amountCents - average) > Math.abs(average) * maxSpread,
      )
    ) {
      continue;
    }
    const last = ordered.at(-1);
    if (!last?.merchantKey) continue;
    const daysOfMonth = ordered
      .map((movement) => Number(movement.date.slice(8, 10)))
      .sort((a, b) => a - b);
    found.push({
      merchantKey: last.merchantKey,
      description: last.description,
      direction: last.amountCents > 0 ? 'in' : 'out',
      lastCents: last.amountCents,
      averageCents: average,
      lastDate: last.date,
      dayOfMonth: daysOfMonth[Math.floor(daysOfMonth.length / 2)] ?? 1,
      months: months.size,
    });
  }
  return found.sort((a, b) => Math.abs(b.averageCents) - Math.abs(a.averageCents));
}
