import { accountTypeSchema, connectionStatusSchema } from '@facilitu/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  type BankConnector,
  type ConnectionReader,
  type ConnectionRef,
  type ProviderAccount,
  type ProviderTransaction,
  readsTransactions,
} from '../connector.js';

/**
 * The contract every connector passes (docs/connectors.md). An adapter's test calls
 * `describeConnectorContract` with recorded provider responses and the normalized values it
 * expects from them, so sign, date and id conventions are checked against real shapes, not
 * just types. Test-only: excluded from the build.
 */
export interface ConnectorContractFixture {
  connector: BankConnector;
  connection: ConnectionRef;
  /** The window the transaction reads use. */
  window: { from: string; to: string };
  /** What the fixtures must normalize to, by external id. */
  expected: {
    accounts: Record<string, { type: ProviderAccount['type']; balanceCents: number | null }>;
    /** Per account external id, per transaction external id. */
    transactions: Record<
      string,
      Record<string, Pick<ProviderTransaction, 'amountCents' | 'date' | 'status'>>
    >;
    /** Per card external id, bill ids and totals. Required when the connector reads bills. */
    bills?: Record<string, Record<string, { totalCents: number; dueDate: string }>>;
  };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PAGE_LIMIT = 1000;

async function readAll(
  reader: ConnectionReader,
  account: { externalId: string; type: ProviderAccount['type'] },
  window: { from: string; to: string },
): Promise<ProviderTransaction[]> {
  const rows: ProviderTransaction[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < PAGE_LIMIT; page += 1) {
    const result = await reader.listTransactions(account, { ...window, pageToken });
    rows.push(...result.items);
    if (!result.nextPageToken) return rows;
    expect(result.nextPageToken).not.toBe(pageToken);
    pageToken = result.nextPageToken;
  }
  throw new Error('Paging did not end');
}

export function describeConnectorContract(
  name: string,
  setup: () => ConnectorContractFixture | Promise<ConnectorContractFixture>,
): void {
  describe(`connector contract: ${name}`, () => {
    let fixture: ConnectorContractFixture;
    let reader: ConnectionReader;

    beforeEach(async () => {
      fixture = await setup();
      reader = fixture.connector.reader(fixture.connection);
    });

    it('declares a provider id and coherent capabilities', () => {
      const { provider, capabilities } = fixture.connector;
      expect(provider).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(fixture.connection.provider).toBe(provider);
      expect(Boolean(capabilities.bills)).toBe(typeof reader.listBills === 'function');
      if (capabilities.bills) expect(capabilities.bills.refreshHours).toBeGreaterThan(0);
      if (capabilities.maxHistoryDays !== null) {
        expect(Number.isInteger(capabilities.maxHistoryDays)).toBe(true);
        expect(capabilities.maxHistoryDays).toBeGreaterThan(0);
      }
      expect(capabilities.events.length).toBeGreaterThan(0);
      // No reader method or model exists for these yet: declaring them would promise data.
      expect(capabilities.positions).toBe(false);
      expect(capabilities.investmentMovements).toBe(false);
    });

    it('reads the bound connection, with codes rather than messages', async () => {
      const item = await reader.getItem();
      expect(item.externalId).toBe(fixture.connection.externalId);
      expect(connectionStatusSchema.safeParse(item.status).success).toBe(true);
      if (item.statusDetail !== null) expect(item.statusDetail).toMatch(/^[A-Za-z0-9_.-]+$/);
      if (item.consentExpiresAt !== null) {
        expect(Number.isNaN(item.consentExpiresAt.getTime())).toBe(false);
      }
    });

    it('normalizes accounts: unique ids, masked numbers, cents, null for a missing balance', async () => {
      const accounts = await reader.listAccounts();
      const ids = accounts.map((account) => account.externalId);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.toSorted()).toEqual(Object.keys(fixture.expected.accounts).toSorted());
      for (const account of accounts) {
        expect(account.externalId).not.toBe('');
        expect(accountTypeSchema.safeParse(account.type).success).toBe(true);
        expect(account.name.trim()).not.toBe('');
        if (account.number !== null) expect(account.number).toMatch(/^\d{1,4}$/);
        for (const value of [account.creditLimitCents, account.availableCreditCents]) {
          if (value !== null) expect(Number.isSafeInteger(value)).toBe(true);
        }
        for (const day of [account.closingDay, account.dueDay]) {
          if (day !== null) expect(day >= 1 && day <= 31).toBe(true);
        }
        if (account.balance !== null) {
          expect(fixture.connector.capabilities.balances).toBe(true);
          expect(Number.isSafeInteger(account.balance.cents)).toBe(true);
          expect(account.balance.currency).toMatch(/^[A-Z]{3}$/);
          expect(Number.isNaN(account.balance.observedAt.getTime())).toBe(false);
        }
        expect({
          type: account.type,
          balanceCents: account.balance?.cents ?? null,
        }).toEqual(fixture.expected.accounts[account.externalId]);
      }
    });

    it('reads every page of transactions with normalized, stable rows', async () => {
      const { capabilities } = fixture.connector;
      for (const account of await reader.listAccounts()) {
        if (!readsTransactions(capabilities, account.type)) continue;
        const rows = await readAll(reader, account, fixture.window);
        const ids = rows.map((row) => row.externalId);
        expect(new Set(ids).size).toBe(ids.length);
        expect(ids.toSorted()).toEqual(
          Object.keys(fixture.expected.transactions[account.externalId] ?? {}).toSorted(),
        );
        for (const row of rows) {
          expect(row.externalId).not.toBe('');
          expect(row.date).toMatch(DATE);
          expect(row.date >= fixture.window.from && row.date <= fixture.window.to).toBe(true);
          expect(Number.isSafeInteger(row.amountCents)).toBe(true);
          expect(['PENDING', 'POSTED']).toContain(row.status);
          expect(row.descriptionRaw).toBe(row.descriptionRaw.trim());
          expect(row.descriptionRaw).not.toBe('');
          if (row.installmentNumber !== null || row.totalInstallments !== null) {
            expect(row.installmentNumber).toBeGreaterThanOrEqual(1);
            expect(row.installmentNumber).toBeLessThanOrEqual(row.totalInstallments ?? 0);
          }
          expect({ amountCents: row.amountCents, date: row.date, status: row.status }).toEqual(
            fixture.expected.transactions[account.externalId]?.[row.externalId],
          );
        }
        // Reading again yields the same ids: upserts key on them.
        const again = await readAll(reader, account, fixture.window);
        expect(again.map((row) => row.externalId)).toEqual(ids);
      }
    });

    it('reads card bills with positive cents, when it reads bills at all', async () => {
      const listBills = reader.listBills?.bind(reader);
      if (!listBills) {
        expect(fixture.expected.bills).toBeUndefined();
        return;
      }
      const cards = (await reader.listAccounts()).filter((a) => a.type === 'CREDIT_CARD');
      for (const card of cards) {
        const bills = await listBills(card);
        const ids = bills.map((bill) => bill.externalId);
        expect(new Set(ids).size).toBe(ids.length);
        const expected = fixture.expected.bills?.[card.externalId] ?? {};
        expect(ids.toSorted()).toEqual(Object.keys(expected).toSorted());
        for (const bill of bills) {
          expect(bill.dueDate).toMatch(DATE);
          expect(Number.isSafeInteger(bill.totalCents) && bill.totalCents >= 0).toBe(true);
          if (bill.minimumPaymentCents !== null) {
            expect(Number.isSafeInteger(bill.minimumPaymentCents)).toBe(true);
          }
          for (const charge of bill.financeCharges) {
            expect(Number.isSafeInteger(charge.amountCents) && charge.amountCents > 0).toBe(true);
            expect(charge.type).not.toBe('');
          }
          expect({ totalCents: bill.totalCents, dueDate: bill.dueDate }).toEqual(
            expected[bill.externalId],
          );
        }
      }
    });
  });
}
