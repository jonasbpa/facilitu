import type { Category, CategoryKind } from '@facilitu/contracts';
import { kindAllowed } from '@facilitu/domain';

import { useT } from './i18n';
import { categoryColors, type ColorName } from './theme';

/** The household's name for a category: its rename, or the translated system name. */
export function useCategoryName() {
  const t = useT();
  return (category: Category | undefined | null): string => {
    if (!category) return t('transactions.uncategorized');
    if (category.name) return category.name;
    return category.key ? t(`categories:${category.key}` as 'categories:groceries') : '';
  };
}

/**
 * Stable color per top-level category, so a category keeps its color on every screen (color
 * follows the entity, never its rank). Uncategorized money is neutral.
 */
export function categoryColor(
  category: Category | undefined | null,
  categories: readonly Category[],
): ColorName {
  if (!category) return 'lineStrong';
  const topId = category.parentId ?? category.id;
  const tops = categories.filter((candidate) => !candidate.parentId);
  const index = Math.max(
    0,
    tops.findIndex((candidate) => candidate.id === topId),
  );
  return categoryColors[index % categoryColors.length] ?? 'cat1';
}

export interface CategoryOption {
  value: string;
  label: string;
  /** Children are drawn indented under their parent. */
  indent: boolean;
  /** The category's color, drawn as a dot before the label. */
  color: ColorName;
}

/** Categories as a two-level list for pickers: each parent, then its children. */
export function useCategoryOptions(
  categories: readonly Category[],
  kind?: CategoryKind | readonly CategoryKind[],
) {
  const name = useCategoryName();
  const visible = categories.filter(
    (category) => !category.archived && kindAllowed(category.kind, kind),
  );
  const byName = (a: Category, b: Category) => name(a).localeCompare(name(b), 'pt-BR');
  const options: CategoryOption[] = [];
  for (const top of visible.filter((category) => !category.parentId).sort(byName)) {
    options.push({
      value: top.id,
      label: name(top),
      indent: false,
      color: categoryColor(top, categories),
    });
    for (const child of visible.filter((category) => category.parentId === top.id).sort(byName)) {
      options.push({
        value: child.id,
        label: name(child),
        indent: true,
        color: categoryColor(child, categories),
      });
    }
  }
  return options;
}
