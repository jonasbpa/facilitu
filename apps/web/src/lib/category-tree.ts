import type { Category, CategoryKind } from '@facilitu/contracts';
import { kindAllowed } from '@facilitu/domain';

import type { MultiSelectOption } from '../components/form';
import { useCategoryName } from './category-name';
import { categoryMark } from './chart-colors';

/** Visible categories as parents (sorted by name), each followed by its sorted children. */
export function useCategoryTree(
  categories: readonly Category[],
  kind?: CategoryKind | readonly CategoryKind[],
) {
  const name = useCategoryName();
  const visible = categories.filter(
    (category) => !category.archived && kindAllowed(category.kind, kind),
  );
  const byName = (a: Category, b: Category) => name(a).localeCompare(name(b), 'pt-BR');
  return {
    name,
    tree: visible
      .filter((category) => !category.parentId)
      .sort(byName)
      .map((top) => ({
        top,
        children: visible.filter((child) => child.parentId === top.id).sort(byName),
      })),
  };
}

/** The same two-level list as options of a MultiSelect. */
export function useCategoryMultiOptions(
  categories: readonly Category[],
  kind?: CategoryKind,
): MultiSelectOption[] {
  const { name, tree } = useCategoryTree(categories, kind);
  return tree.flatMap(({ top, children }) => [
    { value: top.id, label: name(top), group: name(top), mark: categoryMark(top, categories) },
    ...children.map((child) => ({
      value: child.id,
      label: name(child),
      group: name(top),
      indent: true,
      mark: categoryMark(child, categories),
    })),
  ]);
}
