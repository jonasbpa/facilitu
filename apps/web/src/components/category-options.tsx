import type { Category, CategoryKind } from '@facilitu/contracts';

import { useCategoryTree } from '../lib/category-tree';
import { categoryMark } from '../lib/chart-colors';
import { cx } from '../lib/cx';
import { SelectGroup, SelectItem } from './form';

function Dot({ category, categories }: { category: Category; categories: readonly Category[] }) {
  return (
    <span
      aria-hidden
      className={cx(
        'mr-2 inline-block size-2 shrink-0 rounded-full align-middle',
        categoryMark(category, categories),
      )}
    />
  );
}

/** Categories as a two-level list for selects: each parent heads a group, children indented. */
export function CategoryOptions({
  categories,
  kind,
}: {
  categories: readonly Category[];
  /** Only these kinds; a transaction passes `categoryKindsFor(amount)` (the type rule). */
  kind?: CategoryKind | readonly CategoryKind[];
}) {
  const { name, tree } = useCategoryTree(categories, kind);
  return (
    <>
      {tree.map(({ top, children }) => (
        <SelectGroup key={top.id} label={name(top)}>
          <SelectItem value={top.id}>
            <Dot category={top} categories={categories} />
            {name(top)}
          </SelectItem>
          {children.map((child) => (
            <SelectItem key={child.id} value={child.id} indent>
              <Dot category={child} categories={categories} />
              {name(child)}
            </SelectItem>
          ))}
        </SelectGroup>
      ))}
    </>
  );
}
