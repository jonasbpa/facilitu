import { maskSensitive } from '@facilitu/llm';

export interface PresentLookups {
  categories: ReadonlyMap<string, string>;
  people: ReadonlyMap<string, string>;
  accounts: ReadonlyMap<string, string>;
}

/** Ids turned into the name a person would use. */
const NAMED_IDS: Record<string, { key: string; from: keyof PresentLookups }> = {
  categoryId: { key: 'category', from: 'categories' },
  userId: { key: 'person', from: 'people' },
  spentById: { key: 'person', from: 'people' },
  ownerId: { key: 'owner', from: 'people' },
  accountId: { key: 'account', from: 'accounts' },
};

/** Never sent: bank identifiers, raw bank text (often with a CPF) and people's own notes. */
const LEFT_OUT = new Set([
  'number',
  'descriptionRaw',
  'notes',
  'merchantKey',
  'institutionImageUrl',
  'externalId',
]);

const FREE_TEXT = new Set(['description', 'merchantName']);

/**
 * What a tool result looks like to the model: amounts in reais (it should not have to divide
 * cents), names instead of ids, and nothing it does not need. Uses the API's own response shapes,
 * so a new field reaches the model only after passing through these rules.
 */
export function presentForModel(value: unknown, lookups: PresentLookups): unknown {
  if (Array.isArray(value)) return value.map((item) => presentForModel(item, lookups));
  if (value === null || typeof value !== 'object') return value;

  const output: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    const named = NAMED_IDS[key];
    if (named) {
      output[named.key] =
        typeof field === 'string' ? (lookups[named.from].get(field) ?? null) : null;
    } else if (key === 'id' || key.endsWith('Id') || key.endsWith('Ids') || LEFT_OUT.has(key)) {
      continue;
    } else if (key.endsWith('Cents')) {
      output[`${key.slice(0, -'Cents'.length)}Brl`] =
        typeof field === 'number' ? field / 100 : null;
    } else if (FREE_TEXT.has(key) && typeof field === 'string') {
      output[key] = maskSensitive(field);
    } else {
      output[key] = presentForModel(field, lookups);
    }
  }
  return output;
}
