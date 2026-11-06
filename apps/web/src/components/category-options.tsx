import type { Category, CategoryKind } from '@facilitu/contracts';

import { useCategoryName } from '../lib/category-name';

/** Categories as a two-level list for selects: parents, then their children indented. */
export function CategoryOptions({
  categories,
  kind,
}: {
  categories: readonly Category[];
  kind?: CategoryKind;
}) {
  const name = useCategoryName();
  const visible = categories.filter(
    (category) => !category.archived && (!kind || category.kind === kind),
  );
  const tops = visible
    .filter((category) => !category.parentId)
    .sort((a, b) => name(a).localeCompare(name(b), 'pt-BR'));
  return (
    <>
      {tops.map((top) => (
        <optgroup key={top.id} label={name(top)}>
          <option value={top.id}>{name(top)}</option>
          {visible
            .filter((child) => child.parentId === top.id)
            .sort((a, b) => name(a).localeCompare(name(b), 'pt-BR'))
            .map((child) => (
              <option key={child.id} value={child.id}>
                {`· ${name(child)}`}
              </option>
            ))}
        </optgroup>
      ))}
    </>
  );
}
