import { describe, expect, it } from 'vitest';

import {
  feeKindOf,
  findDuplicateCharges,
  findFees,
  findPriceIncreases,
  findRecurringCandidates,
  type Movement,
} from './index.js';

const movement = (
  id: string,
  date: string,
  amountCents: number,
  extra: Partial<Movement> = {},
): Movement => ({
  id,
  accountId: 'card',
  date,
  amountCents,
  description: 'Netflix',
  merchantKey: 'netflix',
  categoryKey: 'subscriptions',
  installment: false,
  ...extra,
});

describe('duplicate charges', () => {
  it('pairs equal charges at the same merchant within a day, once', () => {
    const found = findDuplicateCharges([
      movement('a', '2026-11-01', -5_590),
      movement('b', '2026-11-02', -5_590),
      movement('c', '2026-11-02', -5_590),
      movement('d', '2026-11-05', -5_590),
      movement('e', '2026-11-02', -5_590, { accountId: 'other' }),
      movement('f', '2026-11-02', -5_590, { merchantKey: 'spotify' }),
      movement('g', '2026-11-03', -1_000, { installment: true }),
      movement('h', '2026-11-03', -1_000, { installment: true }),
    ]);
    expect(found).toEqual([
      {
        key: 'duplicate:a:b',
        ids: ['a', 'b'],
        description: 'Netflix',
        amountCents: 5_590,
        date: '2026-11-02',
      },
    ]);
  });
});

describe('price increases', () => {
  it('flags a monthly charge that went up at least 5%', () => {
    const found = findPriceIncreases([
      movement('1', '2026-08-10', -3_990),
      movement('2', '2026-09-10', -3_990),
      movement('3', '2026-10-10', -4_490),
    ]);
    expect(found).toEqual([
      {
        key: 'price:netflix:2026-10',
        merchantKey: 'netflix',
        description: 'Netflix',
        previousCents: 3_990,
        currentCents: 4_490,
        month: '2026-10',
      },
    ]);
  });

  it('ignores merchants charged several times a month or too few months', () => {
    expect(
      findPriceIncreases([
        movement('1', '2026-09-10', -3_990),
        movement('2', '2026-10-10', -4_990),
      ]),
    ).toEqual([]);
    expect(
      findPriceIncreases([
        movement('1', '2026-08-10', -1_000),
        movement('2', '2026-09-10', -1_000),
        movement('3', '2026-10-10', -2_000),
        movement('4', '2026-10-20', -2_000),
      ]),
    ).toEqual([]);
  });
});

describe('fees', () => {
  it('recognizes IOF, interest, late fees and bank fees', () => {
    expect(feeKindOf({ description: 'IOF compra internacional', categoryKey: null })).toBe('IOF');
    expect(feeKindOf({ description: 'Juros do rotativo', categoryKey: null })).toBe('INTEREST');
    expect(feeKindOf({ description: 'Multa por atraso', categoryKey: null })).toBe('LATE_FEE');
    expect(feeKindOf({ description: 'Anuidade', categoryKey: null })).toBe('ANNUAL_FEE');
    expect(feeKindOf({ description: 'Cesta de Serviços', categoryKey: null })).toBe('BANK_FEE');
    expect(feeKindOf({ description: 'Padaria', categoryKey: 'bank_fees' })).toBe('BANK_FEE');
    expect(feeKindOf({ description: 'Viol', categoryKey: null })).toBeNull();
  });

  it('ignores texts that say a fee was waived', () => {
    for (const description of [
      'Compra a Vista sem Juros MasterCard',
      'Parcelado sem juros 3/10',
      'Isento de tarifa',
      'Cartão sem anuidade',
    ]) {
      expect(feeKindOf({ description, categoryKey: null })).toBeNull();
    }
    expect(feeKindOf({ description: 'Compra sem juros', categoryKey: 'bank_fees' })).toBe(
      'BANK_FEE',
    );
    expect(feeKindOf({ description: 'Sem juros? Juros do rotativo', categoryKey: null })).toBe(
      'INTEREST',
    );
  });

  it('lists fees paid, not refunds', () => {
    const fees = findFees([
      movement('i', '2026-11-03', -380, { description: 'IOF' }),
      movement('r', '2026-11-04', 380, { description: 'Estorno IOF' }),
    ]);
    expect(fees).toEqual([
      {
        key: 'fee:i',
        id: 'i',
        kind: 'IOF',
        description: 'IOF',
        amountCents: 380,
        date: '2026-11-03',
      },
    ]);
  });
});

describe('recurring candidates', () => {
  it('finds monthly charges and income with steady amounts, skipping irregular ones', () => {
    const found = findRecurringCandidates([
      movement('n1', '2026-08-10', -5_590),
      movement('n2', '2026-09-10', -5_590),
      movement('n3', '2026-10-11', -5_990),
      movement('s1', '2026-08-05', 500_000, { merchantKey: 'acme', description: 'Salário' }),
      movement('s2', '2026-09-05', 500_000, { merchantKey: 'acme', description: 'Salário' }),
      movement('s3', '2026-10-05', 510_000, { merchantKey: 'acme', description: 'Salário' }),
      // Twice in a month is shopping, not a subscription.
      movement('m1', '2026-08-01', -3_000, { merchantKey: 'mercado' }),
      movement('m2', '2026-08-20', -3_000, { merchantKey: 'mercado' }),
      movement('m3', '2026-09-01', -3_000, { merchantKey: 'mercado' }),
      movement('m4', '2026-10-01', -3_000, { merchantKey: 'mercado' }),
      // Amounts too far apart.
      movement('u1', '2026-08-03', -1_000, { merchantKey: 'uber' }),
      movement('u2', '2026-09-03', -9_000, { merchantKey: 'uber' }),
      movement('u3', '2026-10-03', -2_000, { merchantKey: 'uber' }),
    ]);
    expect(found.map((candidate) => [candidate.merchantKey, candidate.direction])).toEqual([
      ['acme', 'in'],
      ['netflix', 'out'],
    ]);
    expect(found[1]).toMatchObject({ lastCents: -5_990, dayOfMonth: 10, months: 3 });
  });
});
