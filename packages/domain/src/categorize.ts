import { type CategoryKind, providerCategoryKey } from './categories.js';
import { foldText } from './text.js';

export interface CategoryRuleLike {
  id: string;
  categoryId: string;
  /** Already folded (`foldText`) when stored. */
  matchText: string;
  accountId: string | null;
  priority: number;
}

export interface CategorizationContext {
  rules: readonly CategoryRuleLike[];
  /** merchantKey → categoryId. */
  memory: ReadonlyMap<string, string>;
  /** System category key → this household's category id. */
  categoryIdByKey: ReadonlyMap<string, string>;
  /** Category id → kind. With `amountCents` on the input, a match that does not fit is skipped. */
  kindById?: ReadonlyMap<string, CategoryKind>;
}

export interface CategorizationInput {
  description: string;
  descriptionRaw?: string;
  merchantKey: string | null;
  accountId: string;
  providerCategory: string | null;
  /** Signed amount; when known, only categories that fit it (`categoryFitsAmount`) are picked. */
  amountCents?: number;
}

export type CategorizationSource = 'RULE' | 'MEMORY' | 'PROVIDER';

export interface Categorization {
  categoryId: string;
  source: CategorizationSource;
  ruleId?: string;
}

/** Rules in the order they are tried: priority, then the more specific (longer) text first. */
export function orderRules<Rule extends CategoryRuleLike>(rules: readonly Rule[]): Rule[] {
  return [...rules].sort(
    (a, b) =>
      a.priority - b.priority ||
      b.matchText.length - a.matchText.length ||
      a.id.localeCompare(b.id),
  );
}

export function ruleMatches(rule: CategoryRuleLike, input: CategorizationInput): boolean {
  if (rule.accountId !== null && rule.accountId !== input.accountId) return false;
  if (rule.matchText.length === 0) return false;
  const haystack = foldText(`${input.description} ${input.descriptionRaw ?? ''}`);
  return haystack.includes(rule.matchText);
}

/**
 * Enrichment order of docs/PLAN.md section 6: 1. the household's rules, 2. merchant memory,
 * 3. the provider's category. Step 4, the LLM fallback, runs later in the worker, on what is left.
 */
export function categorize(
  input: CategorizationInput,
  context: CategorizationContext,
): Categorization | null {
  // A match whose kind does not fit the money's direction falls through to the next step.
  const fits = (categoryId: string) => {
    const kind = context.kindById?.get(categoryId);
    return input.amountCents === undefined || kind === undefined
      ? true
      : categoryFitsAmount(kind, input.amountCents);
  };
  for (const rule of orderRules(context.rules)) {
    if (ruleMatches(rule, input) && fits(rule.categoryId)) {
      return { categoryId: rule.categoryId, source: 'RULE', ruleId: rule.id };
    }
  }
  if (input.merchantKey) {
    const remembered = context.memory.get(input.merchantKey);
    if (remembered && fits(remembered)) return { categoryId: remembered, source: 'MEMORY' };
  }
  const key = providerCategoryKey(input.providerCategory);
  const fromProvider = key ? context.categoryIdByKey.get(key) : undefined;
  return fromProvider && fits(fromProvider)
    ? { categoryId: fromProvider, source: 'PROVIDER' }
    : null;
}

export interface CategoryFitOptions {
  /**
   * Money in on an expense category is a refund that nets against it (the reports and budgets
   * rely on it). Recurring entries have no refunds, so they turn this off.
   */
  refunds?: boolean;
}

/**
 * The category type rule: money out never takes an income category. Money in takes an income
 * category or, as a refund, an expense one. Transfer categories fit both ways, and so does no
 * category at all.
 */
export function categoryFitsAmount(
  kind: CategoryKind,
  amountCents: number,
  { refunds = true }: CategoryFitOptions = {},
): boolean {
  if (kind === 'TRANSFER' || amountCents === 0) return true;
  if (amountCents < 0) return kind === 'EXPENSE';
  return kind === 'INCOME' || (refunds && kind === 'EXPENSE');
}

/** The category kinds a picker offers for an amount, by `categoryFitsAmount`. */
export function categoryKindsFor(
  amountCents: number,
  options: CategoryFitOptions = {},
): CategoryKind[] {
  return (['EXPENSE', 'INCOME', 'TRANSFER'] as const).filter((kind) =>
    categoryFitsAmount(kind, amountCents, options),
  );
}

/** True when `kind` is one of `wanted` (a kind or a list of them); no filter when undefined. */
export function kindAllowed(
  kind: CategoryKind,
  wanted: CategoryKind | readonly CategoryKind[] | undefined,
): boolean {
  if (wanted === undefined) return true;
  return typeof wanted === 'string' ? kind === wanted : wanted.includes(kind);
}
