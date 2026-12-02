import { errorCodes, validationIssueCodes } from '@facilitu/contracts';
import { systemCategoryKeys } from '@facilitu/domain';
import { describe, expect, it } from 'vitest';

import { actionValueText, createI18n, errorKey, resources, validationKey } from './index.js';

describe('createI18n', () => {
  it('is ready synchronously in pt-BR', () => {
    const i18n = createI18n();
    expect(i18n.isInitialized).toBe(true);
    expect(i18n.language).toBe('pt-BR');
    expect(i18n.t('common.loading')).toBe('Carregando');
    expect(i18n.t('app.name')).toBe('Facilitu');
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

  it('has a message for every error code in @facilitu/contracts', () => {
    for (const code of errorCodes) {
      expect(errors[code], code).toEqual(expect.any(String));
    }
  });

  it('has a message for every validation issue code', () => {
    for (const code of validationIssueCodes) {
      expect(validation[code], code).toEqual(expect.any(String));
    }
  });

  it('names every system category of @facilitu/domain', () => {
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

describe('actionValueText', () => {
  it('writes proposal values for people, hiding money when asked', () => {
    const { t } = createI18n();
    expect(actionValueText(t, 'limit', { type: 'money', cents: 80_000 })).toBe('R$ 800,00');
    expect(
      actionValueText(t, 'limit', { type: 'money', cents: 80_000 }, { hidden: true }),
    ).not.toContain('800');
    expect(actionValueText(t, 'category', { type: 'category', key: 'groceries', name: null })).toBe(
      'Mercado',
    );
    expect(actionValueText(t, 'category', { type: 'category', key: null, name: 'Feira' })).toBe(
      'Feira',
    );
    expect(actionValueText(t, 'goalKind', { type: 'text', text: 'EMERGENCY_FUND' })).toBe(
      'Reserva de emergência',
    );
    expect(actionValueText(t, 'endMonth', { type: 'month', month: '2027-01' })).toBe(
      'janeiro de 2027',
    );
    expect(actionValueText(t, 'category', { type: 'mixed' })).toBe('várias');
    expect(actionValueText(t, 'category', null)).toBe('nenhum');
  });
});
