import { type Cents, isCents, sumCents } from './money.js';

export const MAX_SPLIT_PARTS = 20;

export type SplitProblem = 'TOO_FEW_PARTS' | 'TOO_MANY_PARTS' | 'ZERO_PART' | 'SIGN' | 'SUM';

/**
 * A split replaces one transaction with parts that add up exactly to it, each with the same
 * direction (money out stays out). Returns the first problem, or null when the split is valid.
 */
export function validateSplit(total: Cents, parts: readonly Cents[]): SplitProblem | null {
  if (parts.length < 2) return 'TOO_FEW_PARTS';
  if (parts.length > MAX_SPLIT_PARTS) return 'TOO_MANY_PARTS';
  if (parts.some((part) => !isCents(part) || part === 0)) return 'ZERO_PART';
  if (parts.some((part) => Math.sign(part) !== Math.sign(total))) return 'SIGN';
  return sumCents(parts) === total ? null : 'SUM';
}
