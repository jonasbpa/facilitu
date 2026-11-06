import type { Category } from '@facilitoo/contracts';
import { useTranslation } from 'react-i18next';

/** The household's name for a category: its rename, or the translated system name. */
export function useCategoryName() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  return (category: Category | undefined | null): string => {
    if (!category) return t('transactions.uncategorized');
    if (category.name) return category.name;
    return category.key ? t(`categories:${category.key}` as 'categories:groceries') : '';
  };
}
