import type { Category, CategoryKind } from '@facilitu/contracts';

import { useCategoryName } from '../lib/category-name';
import { SelectGroup, SelectItem } from './form';

/** Categories as a two-level list for selects: each parent heads a group, children indented. */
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
        <SelectGroup key={top.id} label={name(top)}>
          <SelectItem value={top.id}>{name(top)}</SelectItem>
          {visible
            .filter((child) => child.parentId === top.id)
            .sort((a, b) => name(a).localeCompare(name(b), 'pt-BR'))
            .map((child) => (
              <SelectItem key={child.id} value={child.id} indent>
                {name(child)}
              </SelectItem>
            ))}
        </SelectGroup>
      ))}
    </>
  );
}
