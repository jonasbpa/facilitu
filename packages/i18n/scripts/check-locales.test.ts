import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { compareCatalogs, flattenKeys, readLocales } from './check-locales.ts';

describe('flattenKeys', () => {
  it('produces dotted keys for nested catalogs', () => {
    expect(flattenKeys({ a: 'x', b: { c: 'y', d: { e: 'z' } } })).toEqual(['a', 'b.c', 'b.d.e']);
  });
});

describe('compareCatalogs', () => {
  const reference = { common: { app: { name: 'Facilitoo', tagline: 'x' } }, errors: { A: 'a' } };

  it('passes when every locale has the same keys', () => {
    expect(
      compareCatalogs({
        'pt-BR': reference,
        en: { common: { app: { name: 'Facilitoo', tagline: 'y' } }, errors: { A: 'b' } },
      }),
    ).toEqual([]);
  });

  it('reports missing and extra keys and namespaces', () => {
    expect(
      compareCatalogs({
        'pt-BR': reference,
        en: { common: { app: { name: 'Facilitoo', extra: 'y' } }, other: {} },
      }),
    ).toEqual([
      'en/common.json is missing "app.tagline"',
      'en/common.json has extra "app.extra"',
      'en/errors.json is missing',
      'en/other.json does not exist in pt-BR',
    ]);
  });

  it('requires the reference locale', () => {
    expect(compareCatalogs({ en: {} })).toEqual(['missing reference locale pt-BR']);
  });
});

describe('repository catalogs', () => {
  it('are consistent', async () => {
    const locales = await readLocales(join(import.meta.dirname, '..', 'src', 'locales'));
    expect(Object.keys(locales)).toContain('pt-BR');
    expect(compareCatalogs(locales)).toEqual([]);
  });
});
