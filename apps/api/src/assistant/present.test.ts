import { describe, expect, it } from 'vitest';

import { presentForModel } from './present.js';

const lookups = {
  categories: new Map([['c1', 'Mercado']]),
  people: new Map([['u1', 'Ana']]),
  accounts: new Map([['a1', 'Conta']]),
};

describe('presentForModel', () => {
  it('turns cents into reais and ids into names', () => {
    expect(
      presentForModel(
        { outCents: 123_456, categoryId: 'c1', userId: 'u1', spentById: 'u1', accountId: 'a1' },
        lookups,
      ),
    ).toEqual({ outBrl: 1234.56, category: 'Mercado', person: 'Ana', account: 'Conta' });
  });

  it('keeps an account it cannot name out of the answer', () => {
    expect(presentForModel({ accountId: 'private-of-someone' }, lookups)).toEqual({
      account: null,
    });
  });

  it('leaves out ids, bank identifiers, raw text and notes, at any depth', () => {
    expect(
      presentForModel(
        {
          items: [
            {
              id: 'x',
              connectionId: 'y',
              number: '1234',
              descriptionRaw: 'PIX 123.456.789-09',
              notes: 'presente da Bia',
              merchantKey: 'k',
              kept: true,
            },
          ],
        },
        lookups,
      ),
    ).toEqual({ items: [{ kept: true }] });
  });

  it('masks documents in free text', () => {
    expect(
      presentForModel(
        { description: 'PIX 123.456.789-09 Maria', merchantName: 'contato@loja.com' },
        lookups,
      ),
    ).toEqual({ description: 'PIX *** Maria', merchantName: '***' });
  });

  it('passes other values through', () => {
    expect(presentForModel({ month: '2026-11', count: 3, none: null }, lookups)).toEqual({
      month: '2026-11',
      count: 3,
      none: null,
    });
  });
});
