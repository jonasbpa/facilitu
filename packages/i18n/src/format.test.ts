import { describe, expect, it } from 'vitest';

import { createI18n } from './create-i18n.js';
import {
  formatDate,
  formatDateRange,
  formatMoney,
  formatMonth,
  formatPercent,
  MINUS_SIGN,
} from './format.js';
import { notificationMessage } from './notifications.js';

const NBSP = ' ';

describe('formatMoney', () => {
  it('formats cents as BRL in pt-BR', () => {
    expect(formatMoney(123456)).toBe(`R$${NBSP}1.234,56`);
    expect(formatMoney(0)).toBe(`R$${NBSP}0,00`);
    expect(formatMoney(5)).toBe(`R$${NBSP}0,05`);
  });

  it('uses the real minus sign and a no-break space for negatives', () => {
    expect(formatMoney(-8990)).toBe(`${MINUS_SIGN}${NBSP}R$${NBSP}89,90`);
    expect(MINUS_SIGN).toBe('−');
  });

  it('signs incoming movements when asked', () => {
    expect(formatMoney(320000, { sign: 'always' })).toBe(`+${NBSP}R$${NBSP}3.200,00`);
    expect(formatMoney(0, { sign: 'always' })).toBe(`R$${NBSP}0,00`);
  });

  it('hides values', () => {
    expect(formatMoney(-123456, { hidden: true })).toBe(`R$${NBSP}••••`);
  });

  it('rejects fractional cents', () => {
    expect(() => formatMoney(1.5)).toThrow(RangeError);
  });
});

describe('formatDate', () => {
  it('formats the three design-system styles', () => {
    expect(formatDate('2026-11-04', 'list')).toBe('04 nov');
    expect(formatDate('2026-11-04', 'sentence')).toBe('4 de novembro');
    expect(formatDate('2026-11-04', 'form')).toBe('04/11/2026');
  });

  it('never shifts date-only values across time zones', () => {
    expect(formatDate('2026-01-01', 'form', { timeZone: 'Pacific/Honolulu' })).toBe('01/01/2026');
  });

  it('formats instants in the household time zone', () => {
    // 02:00 UTC is still the previous day in São Paulo (UTC-3).
    expect(formatDate(new Date('2026-12-05T02:00:00Z'), 'form')).toBe('04/12/2026');
    expect(formatDate('2026-12-05T02:00:00Z', 'list')).toBe('04 dez');
  });

  it('rejects invalid dates', () => {
    expect(() => formatDate('not a date', 'form')).toThrow(RangeError);
  });
});

describe('formatPercent', () => {
  it('formats ratios', () => {
    expect(formatPercent(0.82)).toBe('82%');
    expect(formatPercent(0.825, { maximumFractionDigits: 1 })).toBe('82,5%');
  });
});

describe('formatMonth', () => {
  it('formats months long and short', () => {
    expect(formatMonth('2026-11', 'long')).toBe('novembro de 2026');
    expect(formatMonth('2027-02', 'short')).toBe('fev 2027');
    expect(() => formatMonth('2026-13-01', 'long')).toThrow(RangeError);
  });
});

describe('notificationMessage', () => {
  it('formats amounts, dates, months and fee kinds into the sentence', () => {
    const { t } = createI18n({ escapeValue: false });
    expect(
      notificationMessage(t, 'BUDGET_EXCEEDED', {
        category: 'Restaurantes',
        spentCents: 81_000,
        limitCents: 70_000,
        month: '2026-11',
      }),
    ).toBe(
      `O orçamento de Restaurantes passou do limite: R$${NBSP}810,00 de R$${NBSP}700,00 em novembro de 2026.`,
    );
    expect(
      notificationMessage(t, 'FEE_CHARGED', {
        feeKind: 'IOF',
        description: 'IOF compra',
        amountCents: 380,
        date: '2026-11-03',
      }),
    ).toBe(`IOF: IOF compra, R$${NBSP}3,80 em 3 de novembro.`);
  });
});

describe('formatDateRange', () => {
  it('formats months, years and day spans as short as they read', () => {
    expect(formatDateRange('2026-11-01', '2026-11-30')).toBe('novembro de 2026');
    expect(formatDateRange('2026-01-01', '2026-12-31')).toBe('2026');
    expect(formatDateRange('2024-01-01', '2026-12-31')).toBe('2024 – 2026');
    expect(formatDateRange('2026-09-01', '2026-11-30')).toBe('set – nov 2026');
    expect(formatDateRange('2025-11-01', '2026-02-28')).toBe('nov 2025 – fev 2026');
    expect(formatDateRange('2026-11-04', '2026-11-15')).toBe('04 nov – 15 nov 2026');
    expect(formatDateRange('2025-11-20', '2026-01-05')).toBe('20/11/2025 – 05/01/2026');
  });
});
