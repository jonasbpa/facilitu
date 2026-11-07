/**
 * The system category tree every household starts with. Clients translate `key` through the
 * `categories` catalog of @facilitu/i18n; households can rename, hide or add categories.
 */
export type CategoryKind = 'EXPENSE' | 'INCOME' | 'TRANSFER';

export interface SystemCategory {
  key: string;
  kind: CategoryKind;
  /** Key of the parent category, for the second level. */
  parent?: string;
}

const expense = (key: string, parent?: string): SystemCategory =>
  parent ? { key, kind: 'EXPENSE', parent } : { key, kind: 'EXPENSE' };

export const systemCategories: readonly SystemCategory[] = [
  expense('housing'),
  expense('rent', 'housing'),
  expense('utilities', 'housing'),
  expense('telecom', 'housing'),
  expense('groceries'),
  expense('eating_out'),
  expense('delivery', 'eating_out'),
  expense('transport'),
  expense('fuel', 'transport'),
  expense('ride_hailing', 'transport'),
  expense('public_transport', 'transport'),
  expense('parking_tolls', 'transport'),
  expense('vehicle', 'transport'),
  expense('health'),
  expense('pharmacy', 'health'),
  expense('health_insurance', 'health'),
  expense('education'),
  expense('shopping'),
  expense('clothing', 'shopping'),
  expense('electronics', 'shopping'),
  expense('subscriptions'),
  expense('leisure'),
  expense('travel'),
  expense('personal_care'),
  expense('pets'),
  expense('kids'),
  expense('gifts_donations'),
  expense('taxes'),
  expense('bank_fees'),
  expense('insurance'),
  expense('other_expense'),
  { key: 'salary', kind: 'INCOME' },
  { key: 'investment_income', kind: 'INCOME' },
  { key: 'refunds', kind: 'INCOME' },
  { key: 'other_income', kind: 'INCOME' },
  { key: 'transfer', kind: 'TRANSFER' },
  { key: 'card_payment', kind: 'TRANSFER' },
  { key: 'investments', kind: 'TRANSFER' },
];

export const systemCategoryKeys = systemCategories.map((category) => category.key);

/**
 * Pluggy category names (its English taxonomy) mapped to our keys. Unknown names fall back to
 * keyword matching in `providerCategoryKey`, then to no category.
 */
const pluggyNames: Record<string, string> = {
  income: 'other_income',
  salary: 'salary',
  retirement: 'other_income',
  'entrepreneurial activities': 'other_income',
  'government aid': 'other_income',
  'non-recurring income': 'other_income',
  'proceeds interests and dividends': 'investment_income',
  investments: 'investments',
  'automatic investment': 'investments',
  'fixed income': 'investments',
  'mutual funds': 'investments',
  'variable income': 'investments',
  'same person transfer': 'transfer',
  'same person transfer - pix': 'transfer',
  'same person transfer - ted': 'transfer',
  'transfer - internal': 'transfer',
  'credit card payment': 'card_payment',
  'loans and financing': 'other_expense',
  telecommunications: 'telecom',
  internet: 'telecom',
  mobile: 'telecom',
  tv: 'telecom',
  education: 'education',
  'online courses': 'education',
  university: 'education',
  school: 'education',
  'wellness and fitness': 'health',
  'gyms and fitness centers': 'health',
  shopping: 'shopping',
  'online shopping': 'shopping',
  electronics: 'electronics',
  'pet supplies and vet': 'pets',
  clothing: 'clothing',
  'kids and toys': 'kids',
  bookstore: 'shopping',
  'digital services': 'subscriptions',
  gaming: 'leisure',
  'video streaming': 'subscriptions',
  'music streaming': 'subscriptions',
  groceries: 'groceries',
  'food and drinks': 'eating_out',
  'eating out': 'eating_out',
  'food delivery': 'delivery',
  travel: 'travel',
  'airport and airlines': 'travel',
  accomodation: 'travel',
  accommodation: 'travel',
  'mileage programs': 'travel',
  'bus tickets': 'travel',
  donations: 'gifts_donations',
  gambling: 'leisure',
  taxes: 'taxes',
  'income taxes': 'taxes',
  'tax on financial operations': 'taxes',
  'bank fees': 'bank_fees',
  'account fees': 'bank_fees',
  'wire transfer fees and atm fees': 'bank_fees',
  'credit card fees': 'bank_fees',
  housing: 'housing',
  rent: 'rent',
  utilities: 'utilities',
  water: 'utilities',
  electricity: 'utilities',
  gas: 'utilities',
  'urban land and building tax': 'taxes',
  healthcare: 'health',
  dentist: 'health',
  pharmacy: 'pharmacy',
  optometry: 'health',
  'hospital clinics and labs': 'health',
  transportation: 'transport',
  'taxi and ride-hailing': 'ride_hailing',
  'public transportation': 'public_transport',
  'car rental': 'transport',
  automotive: 'vehicle',
  'gas stations': 'fuel',
  parking: 'parking_tolls',
  'tolls and in vehicle payment': 'parking_tolls',
  insurance: 'insurance',
  'health insurance': 'health_insurance',
  leisure: 'leisure',
  'cinema, theater and concerts': 'leisure',
  tickets: 'leisure',
  'personal care': 'personal_care',
};

/**
 * Generic transfers: a Pix or TED to or from anyone, salary and rent included. They count as
 * income or spending (no category) unless transfer matching pairs them with an own account.
 */
const thirdPartyTransfers = new Set([
  'transfers',
  'transfer - pix',
  'transfer - ted',
  'transfer - doc',
  'transfer - bank slip',
]);

const keywordFallbacks: [RegExp, string][] = [
  [/transfer/, 'transfer'],
  [/invest/, 'investments'],
  [/insurance/, 'insurance'],
  [/tax/, 'taxes'],
  [/fee/, 'bank_fees'],
  [/food|restaurant/, 'eating_out'],
  [/health|medic/, 'health'],
  [/travel|hotel/, 'travel'],
];

/** Our category key for a provider's category name, or null when nothing fits. */
export function providerCategoryKey(providerCategory: string | null | undefined): string | null {
  if (!providerCategory) return null;
  const name = providerCategory.trim().toLowerCase();
  if (thirdPartyTransfers.has(name)) return null;
  const exact = pluggyNames[name];
  if (exact) return exact;
  for (const [pattern, key] of keywordFallbacks) {
    if (pattern.test(name)) return key;
  }
  return null;
}
