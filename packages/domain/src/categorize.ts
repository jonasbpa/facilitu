import { providerCategoryKey } from './categories.js';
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
}

export interface CategorizationInput {
  description: string;
  descriptionRaw?: string;
  merchantKey: string | null;
  accountId: string;
  providerCategory: string | null;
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
  for (const rule of orderRules(context.rules)) {
    if (ruleMatches(rule, input)) {
      return { categoryId: rule.categoryId, source: 'RULE', ruleId: rule.id };
    }
  }
  if (input.merchantKey) {
    const remembered = context.memory.get(input.merchantKey);
    if (remembered) return { categoryId: remembered, source: 'MEMORY' };
  }
  const key = providerCategoryKey(input.providerCategory);
  const fromProvider = key ? context.categoryIdByKey.get(key) : undefined;
  return fromProvider ? { categoryId: fromProvider, source: 'PROVIDER' } : null;
}
