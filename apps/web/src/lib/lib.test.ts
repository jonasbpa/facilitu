import { maskMoneyInText } from './mask-money';
import type { Connection } from '@facilitu/contracts';
import { describe, expect, it } from 'vitest';

import { connectionAttention, connectionTone } from './connections';
import { centsToInput, parseMoneyInput } from './money-input';
import { monthRange, thisMonth } from './months';

describe('parseMoneyInput', () => {
  it.each([
    ['1.234,56', 123456],
    ['1234,56', 123456],
    ['-89,90', -8990],
    ['89.90', 8990],
    ['R$ 10', 1000],
    ['0,5', 50],
  ])('reads %s as %d cents', (text, cents) => {
    expect(parseMoneyInput(text)).toBe(cents);
  });

  it('rejects text that is not money', () => {
    expect(parseMoneyInput('abc')).toBeNull();
    expect(parseMoneyInput('1,2,3')).toBeNull();
    expect(parseMoneyInput('')).toBeNull();
  });

  it('round-trips with centsToInput', () => {
    for (const cents of [0, 5, -8990, 123456]) {
      expect(parseMoneyInput(centsToInput(cents))).toBe(cents);
    }
  });
});

describe('months', () => {
  it('spans the whole month, leap years included', () => {
    expect(monthRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(monthRange('2026-11')).toEqual({ from: '2026-11-01', to: '2026-11-30' });
  });

  it('reads the current month in São Paulo', () => {
    // 01:00 UTC on Dec 1st is still November 30th in São Paulo.
    expect(thisMonth(new Date('2026-12-01T01:00:00Z'))).toBe('2026-11');
  });
});

describe('connection attention', () => {
  const base: Connection = {
    id: '01890a5d-ac96-774b-bcce-b302099a8057',
    provider: 'pluggy',
    institutionName: 'Inter',
    institutionImageUrl: null,
    status: 'UPDATED',
    statusDetail: null,
    consentExpiresAt: null,
    lastSyncAt: null,
    ownerId: '01890a5d-ac96-774b-bcce-b302099a8058',
    ownerName: 'Ana',
    accountCount: 1,
    createdAt: '2026-11-01T00:00:00.000Z',
  };
  const now = Date.parse('2026-11-05T00:00:00Z');

  it('flags broken syncs as danger and expiring consent as warning', () => {
    expect(connectionAttention({ ...base, status: 'LOGIN_ERROR' }, now)).toBe('danger');
    expect(connectionAttention({ ...base, consentExpiresAt: '2026-11-20T00:00:00Z' }, now)).toBe(
      'warning',
    );
    expect(
      connectionAttention({ ...base, consentExpiresAt: '2027-06-01T00:00:00Z' }, now),
    ).toBeNull();
    expect(connectionTone('UPDATED')).toBe('positive');
  });
});

describe('maskMoneyInText', () => {
  const hidden = 'R$ ••••';

  it.each([
    ['Você gastou R$ 1.234,56 em mercado.', 'Você gastou R$ •••• em mercado.'],
    ['De R$ 10,00 para R$ 12', 'De R$ •••• para R$ ••••'],
    ['Saldo de −R$ 89,90', 'Saldo de R$ ••••'],
    ['Saldo de - R$ 5,00', 'Saldo de R$ ••••'],
    ['Parcela 3/10 em 4 de novembro', 'Parcela 3/10 em 4 de novembro'],
  ])('%s', (text, expected) => {
    expect(maskMoneyInText(text, hidden)).toBe(expected);
  });
});
