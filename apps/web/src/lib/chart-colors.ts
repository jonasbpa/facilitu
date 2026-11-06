import type { Category } from '@facilitu/contracts';

/** Six category colors in fixed order (tokens cat-1 to cat-6). Marks only, never text. */
export const categoryMarks = [
  'bg-cat-1',
  'bg-cat-2',
  'bg-cat-3',
  'bg-cat-4',
  'bg-cat-5',
  'bg-cat-6',
] as const;

/**
 * Stable color per top-level category, so a category keeps its color on every screen and
 * filter (color follows the entity, never its rank). Uncategorized money is neutral.
 */
export function categoryMark(
  category: Category | undefined | null,
  categories: readonly Category[],
): string {
  if (!category) return 'bg-line-strong';
  const topId = category.parentId ?? category.id;
  const tops = categories.filter((candidate) => !candidate.parentId);
  const index = Math.max(
    0,
    tops.findIndex((candidate) => candidate.id === topId),
  );
  return categoryMarks[index % categoryMarks.length] ?? 'bg-cat-1';
}
