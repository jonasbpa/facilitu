import { describe, expect, it } from 'vitest';

import {
  addDays,
  categorize,
  categoryFitsAmount,
  cleanDescription,
  daysBetween,
  foldText,
  isDateOnly,
  matchTransfers,
  merchantKeyOf,
  normalizeProviderAmount,
  providerCategoryKey,
  systemCategories,
  systemCategoryKeys,
  validateSplit,
} from './index.js';

describe('system categories', () => {
  it('has unique keys and parents that exist and are top-level', () => {
    expect(new Set(systemCategoryKeys).size).toBe(systemCategoryKeys.length);
    for (const category of systemCategories) {
      if (!category.parent) continue;
      const parent = systemCategories.find((candidate) => candidate.key === category.parent);
      expect(parent, category.key).toBeDefined();
      expect(parent?.parent).toBeUndefined();
      expect(parent?.kind).toBe(category.kind);
    }
  });

  it('maps Pluggy categories to keys we have', () => {
    expect(providerCategoryKey('Groceries')).toBe('groceries');
    expect(providerCategoryKey('Taxi and ride-hailing')).toBe('ride_hailing');
    expect(providerCategoryKey('Credit card payment')).toBe('card_payment');
    expect(providerCategoryKey('Transfer - PIX')).toBeNull();
    expect(providerCategoryKey('Transfers')).toBeNull();
    expect(providerCategoryKey('Same person transfer')).toBe('transfer');
    expect(providerCategoryKey('Transfer - Internal')).toBe('transfer');
    expect(providerCategoryKey('Some new transfer kind')).toBe('transfer');
    expect(providerCategoryKey('Unheard of')).toBeNull();
    expect(providerCategoryKey(null)).toBeNull();
    for (const name of ['Groceries', 'Pharmacy', 'Salary', 'Rent', 'Video streaming']) {
      expect(systemCategoryKeys).toContain(providerCategoryKey(name));
    }
  });
});

describe('text', () => {
  it('folds accents, case and spaces', () => {
    expect(foldText('  Farmácia   SÃO João ')).toBe('farmacia sao joao');
  });

  it('cleans bank descriptions', () => {
    expect(cleanDescription('MERCADOLIVRE*LOJA   PARC 02/10')).toBe('Mercadolivre*Loja');
    expect(cleanDescription('Netflix.com 3/12')).toBe('Netflix.com');
    expect(cleanDescription('PADARIA PAO QUENTE *1234')).toBe('Padaria Pao Quente');
    expect(cleanDescription('Uber do Brasil')).toBe('Uber do Brasil');
    expect(cleanDescription('LOJA 1234  -  PARCELA (02/10)  ')).toBe('Loja');
    expect(cleanDescription('LOJA 123/10')).toBe('Loja 1');
    expect(cleanDescription('02/10')).toBe('02/10');
  });

  it('cleans long runs of spaces in linear time', () => {
    const inputs = [
      `${' '.repeat(100_000)}x`,
      `LOJA${' 	'.repeat(50_000)}PARC${' '.repeat(50_000)}02/10${' '.repeat(50_000)}x`,
      `${'- '.repeat(50_000)}x`,
    ];
    for (const input of inputs) {
      const started = Date.now();
      cleanDescription(input);
      expect(Date.now() - started).toBeLessThan(500);
    }
  });

  it('builds merchant keys that survive payment noise', () => {
    expect(merchantKeyOf('IFD*IFOOD COM AGENCIA DE RESTAURANTES')).toBe(
      'ifood agencia restaurantes',
    );
    expect(merchantKeyOf('Pix enviado Maria da Silva')).toBe('maria silva');
    expect(merchantKeyOf('x', 'Drogasil')).toBe('drogasil');
    expect(merchantKeyOf('12345')).toBeNull();
  });
});

describe('categorize', () => {
  const context = {
    rules: [
      { id: 'r2', categoryId: 'cat-health', matchText: 'drogasil', accountId: null, priority: 100 },
      {
        id: 'r1',
        categoryId: 'cat-kids',
        matchText: 'drogasil infantil',
        accountId: null,
        priority: 100,
      },
      { id: 'r3', categoryId: 'cat-rent', matchText: 'aluguel', accountId: 'acc-2', priority: 100 },
    ],
    memory: new Map([['padaria pao quente', 'cat-food']]),
    categoryIdByKey: new Map([['groceries', 'cat-groceries']]),
  };
  const input = {
    description: 'x',
    merchantKey: null,
    accountId: 'acc-1',
    providerCategory: null,
  };

  it('tries rules first, the most specific one winning', () => {
    expect(categorize({ ...input, description: 'DROGASIL INFANTIL 123' }, context)).toEqual({
      categoryId: 'cat-kids',
      source: 'RULE',
      ruleId: 'r1',
    });
    expect(categorize({ ...input, description: 'Drogasil' }, context)?.categoryId).toBe(
      'cat-health',
    );
  });

  it('respects rules limited to one account', () => {
    expect(categorize({ ...input, description: 'Aluguel' }, context)).toBeNull();
    expect(
      categorize({ ...input, description: 'Aluguel', accountId: 'acc-2' }, context)?.categoryId,
    ).toBe('cat-rent');
  });

  it('falls back to merchant memory, then to the provider category', () => {
    expect(categorize({ ...input, merchantKey: 'padaria pao quente' }, context)).toEqual({
      categoryId: 'cat-food',
      source: 'MEMORY',
    });
    expect(categorize({ ...input, providerCategory: 'Groceries' }, context)).toEqual({
      categoryId: 'cat-groceries',
      source: 'PROVIDER',
    });
  });
});

describe('category type rule', () => {
  it('keeps income categories off money out and allows refunds on expense categories', () => {
    expect(categoryFitsAmount('INCOME', -100)).toBe(false);
    expect(categoryFitsAmount('EXPENSE', -100)).toBe(true);
    expect(categoryFitsAmount('INCOME', 100)).toBe(true);
    expect(categoryFitsAmount('EXPENSE', 100)).toBe(true);
    expect(categoryFitsAmount('EXPENSE', 100, { refunds: false })).toBe(false);
    expect(categoryFitsAmount('TRANSFER', -100)).toBe(true);
    expect(categoryFitsAmount('TRANSFER', 100, { refunds: false })).toBe(true);
  });

  it('skips a rule, memory or provider match that does not fit and tries the next step', () => {
    const context = {
      rules: [
        { id: 'r1', categoryId: 'cat-salary', matchText: 'acme', accountId: null, priority: 100 },
      ],
      memory: new Map([['acme', 'cat-other-income']]),
      categoryIdByKey: new Map([
        ['other_income', 'cat-other-income'],
        ['shopping', 'cat-shopping'],
      ]),
      kindById: new Map([
        ['cat-salary', 'INCOME' as const],
        ['cat-other-income', 'INCOME' as const],
        ['cat-shopping', 'EXPENSE' as const],
      ]),
    };
    const base = { accountId: 'acc-1', merchantKey: 'acme', description: 'ACME' };
    expect(
      categorize({ ...base, providerCategory: 'Non-recurring income', amountCents: -500 }, context),
    ).toBeNull();
    expect(
      categorize({ ...base, providerCategory: 'Shopping', amountCents: -500 }, context),
    ).toEqual({ categoryId: 'cat-shopping', source: 'PROVIDER' });
    expect(categorize({ ...base, providerCategory: null, amountCents: 500 }, context)).toEqual({
      categoryId: 'cat-salary',
      source: 'RULE',
      ruleId: 'r1',
    });
  });
});

describe('dates', () => {
  it('does calendar arithmetic without time zones', () => {
    expect(addDays('2026-02-27', 2)).toBe('2026-03-01');
    expect(daysBetween('2026-11-01', '2026-10-29')).toBe(-3);
    expect(isDateOnly('2026-02-30')).toBe(false);
  });
});

describe('matchTransfers', () => {
  const tx = (
    id: string,
    accountId: string,
    date: string,
    amountCents: number,
    type = 'CHECKING',
  ) => ({
    id,
    accountId,
    accountType: type,
    date,
    amountCents,
  });

  it('pairs a card bill payment with the payment on the card', () => {
    expect(
      matchTransfers([
        tx('out', 'checking', '2026-11-10', -150000),
        tx('in', 'card', '2026-11-13', 150000, 'CREDIT_CARD'),
        tx('purchase', 'card', '2026-11-02', -150000, 'CREDIT_CARD'),
      ]),
    ).toEqual([['out', 'in']]);
  });

  it('never pairs a card purchase with money arriving elsewhere', () => {
    expect(
      matchTransfers([
        tx('purchase', 'card', '2026-03-28', -700, 'CREDIT_CARD'),
        tx('pix', 'checking', '2026-03-28', 700),
        tx('other-card', 'card-2', '2026-03-29', 700, 'CREDIT_CARD'),
      ]),
    ).toEqual([]);
  });

  it('takes the closest match and never reuses a leg', () => {
    expect(
      matchTransfers([
        tx('a', 'nubank', '2026-11-10', -5000),
        tx('b', 'inter', '2026-11-10', -5000),
        tx('far', 'c6', '2026-11-12', 5000),
        tx('near', 'c6', '2026-11-10', 5000),
      ]),
    ).toEqual([
      ['a', 'near'],
      ['b', 'far'],
    ]);
  });

  it('ignores the same account, other amounts and distant dates', () => {
    expect(
      matchTransfers([
        tx('a', 'nubank', '2026-11-10', -5000),
        tx('b', 'nubank', '2026-11-10', 5000),
        tx('c', 'inter', '2026-11-10', 5001),
        tx('d', 'inter', '2026-11-20', 5000),
      ]),
    ).toEqual([]);
  });
});

describe('normalizeProviderAmount', () => {
  it('uses the transaction type on bank accounts', () => {
    expect(
      normalizeProviderAmount({ amount: -212.45, type: 'DEBIT', accountType: 'CHECKING' }),
    ).toBe(-21245);
    expect(
      normalizeProviderAmount({ amount: 212.45, type: 'DEBIT', accountType: 'CHECKING' }),
    ).toBe(-21245);
    expect(
      normalizeProviderAmount({ amount: 2482.26, type: 'CREDIT', accountType: 'SAVINGS' }),
    ).toBe(248226);
  });

  it('flips card amounts: purchases are positive at the provider', () => {
    expect(
      normalizeProviderAmount({ amount: 159.2, type: 'CREDIT', accountType: 'CREDIT_CARD' }),
    ).toBe(-15920);
    expect(normalizeProviderAmount({ amount: -500, accountType: 'CREDIT_CARD' })).toBe(50000);
  });
});

describe('validateSplit', () => {
  it('accepts parts that add up with the same sign', () => {
    expect(validateSplit(-10000, [-7000, -3000])).toBeNull();
    expect(validateSplit(-10000, [-7000, -2000])).toBe('SUM');
    expect(validateSplit(-10000, [-11000, 1000])).toBe('SIGN');
    expect(validateSplit(-10000, [-10000])).toBe('TOO_FEW_PARTS');
    expect(validateSplit(-10000, [-10000, 0])).toBe('ZERO_PART');
  });
});
