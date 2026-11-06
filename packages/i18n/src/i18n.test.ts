import { errorCodes, validationIssueCodes } from '@facilitoo/contracts';
import { systemCategoryKeys } from '@facilitoo/domain';
import { describe, expect, it } from 'vitest';

import { createI18n, errorKey, resources, validationKey } from './index.js';

describe('createI18n', () => {
  it('is ready synchronously in pt-BR', () => {
    const i18n = createI18n();
    expect(i18n.isInitialized).toBe(true);
    expect(i18n.language).toBe('pt-BR');
    expect(i18n.t('apiStatus.unavailable')).toBe('Indisponível');
    expect(i18n.t('app.name')).toBe('Facilitoo');
  });

  it('creates independent instances', () => {
    const a = createI18n();
    const b = createI18n();
    expect(a).not.toBe(b);
  });

  it('translates error codes with params', () => {
    const i18n = createI18n();
    expect(i18n.t(errorKey('NOT_FOUND'))).toBe(
      'Não encontramos o que você procurou. Pode ter sido removido.',
    );
    expect(i18n.t(validationKey('TOO_SMALL'), { minimum: 2 })).toBe('O mínimo é 2.');
  });

  it('escapes interpolated HTML unless told otherwise', () => {
    const params = { keys: '<b>x</b>' };
    expect(createI18n().t(validationKey('UNRECOGNIZED_KEYS'), params)).toBe(
      'Campos não reconhecidos: &lt;b&gt;x&lt;&#x2F;b&gt;.',
    );
    expect(createI18n({ escapeValue: false }).t(validationKey('UNRECOGNIZED_KEYS'), params)).toBe(
      'Campos não reconhecidos: <b>x</b>.',
    );
  });
});

describe('errors catalog', () => {
  const errors: Record<string, unknown> = resources['pt-BR'].errors;
  const validation = resources['pt-BR'].errors.validation as Record<string, unknown>;

  it('has a message for every error code in @facilitoo/contracts', () => {
    for (const code of errorCodes) {
      expect(errors[code], code).toEqual(expect.any(String));
    }
  });

  it('has a message for every validation issue code', () => {
    for (const code of validationIssueCodes) {
      expect(validation[code], code).toEqual(expect.any(String));
    }
  });

  it('names every system category of @facilitoo/domain', () => {
    const categories: Record<string, unknown> = resources['pt-BR'].categories;
    for (const key of systemCategoryKeys) {
      expect(categories[key], key).toEqual(expect.any(String));
    }
    expect(Object.keys(categories).sort()).toEqual([...systemCategoryKeys].sort());
  });

  it('follows the copy rules: no exclamation marks', () => {
    const all = JSON.stringify(resources);
    expect(all).not.toContain('!');
  });
});
