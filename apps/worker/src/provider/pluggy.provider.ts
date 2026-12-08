import type { AccountType, ConnectionStatus } from '@facilitu/contracts';
import { normalizeProviderAmount, toCents, todayIn } from '@facilitu/domain';
import type { Redis } from 'ioredis';

import {
  type FinancialDataProvider,
  ProviderError,
  type ProviderAccount,
  type ProviderBill,
  type ProviderItem,
  type ProviderTransaction,
} from './financial-data-provider.js';

/** Fields of the Pluggy API this provider reads (docs.pluggy.ai, API reference). */
interface PluggyItem {
  id: string;
  status?: string;
  executionStatus?: string;
  error?: { code?: string } | null;
  consentExpiresAt?: string | null;
  connector?: { name?: string; imageUrl?: string } | null;
}

interface PluggyAccount {
  id: string;
  type?: string;
  subtype?: string;
  name?: string;
  marketingName?: string | null;
  number?: string | null;
  balance?: number | null;
  creditData?: {
    creditLimit?: number | null;
    availableCreditLimit?: number | null;
    balanceCloseDate?: string | null;
    balanceDueDate?: string | null;
  } | null;
}

interface PluggyTransaction {
  id: string;
  date: string;
  description?: string | null;
  descriptionRaw?: string | null;
  amount: number;
  type?: string | null;
  status?: string | null;
  category?: string | null;
  /** Open Finance operation, e.g. PIX, BOLETO, PAGAMENTO_FATURA, ESTORNO. */
  operationType?: string | null;
  merchant?: { name?: string | null; businessName?: string | null } | null;
  creditCardMetadata?: {
    installmentNumber?: number | null;
    totalInstallments?: number | null;
    billId?: string | null;
  } | null;
}

interface PluggyBill {
  id: string;
  dueDate: string;
  totalAmount?: number | null;
  minimumPaymentAmount?: number | null;
  financeCharges?: { type?: string | null; amount?: number | null }[] | null;
}

interface Page<T> {
  results: T[];
  page?: number;
  totalPages?: number;
  next?: string | null;
}

const API_KEY_CACHE = 'facilitu:pluggy:api-key';
/** The API key lasts 2 h; cache it for less so a request never carries an expired one. */
const API_KEY_TTL_SECONDS = 100 * 60;
const HOUSEHOLD_TIME_ZONE = 'America/Sao_Paulo';

export interface PluggyProviderOptions {
  clientId: string | undefined;
  clientSecret: string | undefined;
  baseUrl: string;
  redis: Redis;
  fetch?: typeof fetch;
}

const statusMap: Record<string, ConnectionStatus> = {
  UPDATED: 'UPDATED',
  UPDATING: 'UPDATING',
  LOGIN_ERROR: 'LOGIN_ERROR',
  OUTDATED: 'OUTDATED',
  WAITING_USER_INPUT: 'WAITING_USER_INPUT',
  WAITING_USER_ACTION: 'WAITING_USER_INPUT',
  CREATED: 'PENDING',
};

function accountType(account: PluggyAccount): AccountType {
  if (account.type === 'CREDIT') return 'CREDIT_CARD';
  if (account.type === 'INVESTMENT') return 'INVESTMENT';
  if (account.type === 'LOAN') return 'LOAN';
  if (account.subtype === 'SAVINGS_ACCOUNT') return 'SAVINGS';
  if (account.type === 'BANK') return 'CHECKING';
  return 'OTHER';
}

/**
 * Calendar day of a provider date. Bill and card dates are plain dates that Pluggy sends as UTC
 * midnight (`2026-10-20T00:00:00.000Z`): read in São Paulo they would fall on the day before, so
 * they are taken as written. Other instants are read in the household's time zone.
 */
export function calendarDate(value: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}(T00:00:00(\.0+)?Z)?$/.test(value)) return value.slice(0, 10);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return todayIn(HOUSEHOLD_TIME_ZONE, date);
}

/** Day of the month of a provider date. */
function dayOf(value: string | null | undefined): number | null {
  const date = value ? calendarDate(value) : null;
  return date ? Number(date.slice(8, 10)) : null;
}

const cents = (value: number | null | undefined) =>
  value === null || value === undefined ? null : toCents(value);

/** Maps Pluggy objects to the provider-neutral shapes. Exported for tests. */
export const pluggyMappers = {
  item(item: PluggyItem): ProviderItem {
    const status = statusMap[item.status ?? ''] ?? 'ERROR';
    return {
      externalId: item.id,
      status,
      statusDetail: item.error?.code ?? item.executionStatus ?? null,
      institutionName: item.connector?.name ?? null,
      institutionImageUrl: item.connector?.imageUrl ?? null,
      consentExpiresAt: item.consentExpiresAt ? new Date(item.consentExpiresAt) : null,
    };
  },

  account(account: PluggyAccount): ProviderAccount {
    const type = accountType(account);
    const balance = cents(account.balance) ?? 0;
    return {
      externalId: account.id,
      type,
      name: account.marketingName || account.name || type,
      number: account.number ? account.number.replace(/\D/g, '').slice(-4) || null : null,
      // Pluggy reports what a card owes as a positive balance.
      balanceCents: type === 'CREDIT_CARD' ? -balance : balance,
      creditLimitCents: cents(account.creditData?.creditLimit),
      availableCreditCents: cents(account.creditData?.availableCreditLimit),
      closingDay: dayOf(account.creditData?.balanceCloseDate),
      dueDay: dayOf(account.creditData?.balanceDueDate),
    };
  },

  transaction(transaction: PluggyTransaction, type: AccountType): ProviderTransaction {
    return {
      externalId: transaction.id,
      // Pluggy dates are instants (local midnight in UTC); the household's calendar day counts.
      date: todayIn(HOUSEHOLD_TIME_ZONE, new Date(transaction.date)),
      amountCents: normalizeProviderAmount({
        amount: transaction.amount,
        type: transaction.type ?? null,
        accountType: type,
      }),
      status: transaction.status === 'PENDING' ? 'PENDING' : 'POSTED',
      descriptionRaw: (transaction.descriptionRaw || transaction.description || '').trim() || '-',
      merchantName: transaction.merchant?.name || transaction.merchant?.businessName || null,
      providerCategory: transaction.category ?? null,
      operationType: transaction.operationType || null,
      installmentNumber: transaction.creditCardMetadata?.installmentNumber ?? null,
      totalInstallments: transaction.creditCardMetadata?.totalInstallments ?? null,
      providerBillId: transaction.creditCardMetadata?.billId ?? null,
    };
  },

  bill(bill: PluggyBill): ProviderBill {
    return {
      externalId: bill.id,
      dueDate: calendarDate(bill.dueDate) ?? todayIn(HOUSEHOLD_TIME_ZONE),
      totalCents: Math.abs(cents(bill.totalAmount) ?? 0),
      minimumPaymentCents: cents(bill.minimumPaymentAmount),
      financeCharges: (bill.financeCharges ?? [])
        .filter((charge) => charge.amount)
        .map((charge) => ({
          type: charge.type ?? 'OTHER',
          amountCents: Math.abs(cents(charge.amount) ?? 0),
        })),
    };
  },
};

/**
 * Pluggy over plain fetch (no SDK). The API key comes from POST /auth and is cached in Redis
 * for every worker; it never leaves the backend (docs/architecture.md).
 */
export class PluggyProvider implements FinancialDataProvider {
  readonly name = 'pluggy';
  private readonly fetch: typeof fetch;

  constructor(private readonly options: PluggyProviderOptions) {
    this.fetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
  }

  async getItem(externalId: string): Promise<ProviderItem> {
    return pluggyMappers.item(
      await this.get<PluggyItem>(`/items/${encodeURIComponent(externalId)}`),
    );
  }

  async listAccounts(itemExternalId: string): Promise<ProviderAccount[]> {
    const accounts: PluggyAccount[] = [];
    for (let page = 1; ; page += 1) {
      const result = await this.get<Page<PluggyAccount>>('/accounts', {
        itemId: itemExternalId,
        page: String(page),
      });
      accounts.push(...result.results);
      if (!result.totalPages || page >= result.totalPages) break;
    }
    return accounts.map((account) => pluggyMappers.account(account));
  }

  /** GET /v2/transactions, following the `next` cursor (v1 is removed after 2026-12-31). */
  async listTransactions(
    account: { externalId: string; type: AccountType },
    range: { from: string; to: string },
  ): Promise<ProviderTransaction[]> {
    const transactions: PluggyTransaction[] = [];
    let query: Record<string, string> | null = {
      accountId: account.externalId,
      dateFrom: range.from,
      dateTo: range.to,
    };
    let path = '/v2/transactions';
    for (let guard = 0; query && guard < 1000; guard += 1) {
      const result: Page<PluggyTransaction> = await this.get(path, query);
      transactions.push(...result.results);
      const next = result.next;
      if (!next) break;
      // `next` is appended to the path as is (a query string); accept a bare cursor too.
      if (next.startsWith('?')) {
        query = Object.fromEntries(new URLSearchParams(next.slice(1)));
      } else if (next.startsWith('http')) {
        const url = new URL(next);
        path = url.pathname;
        query = Object.fromEntries(url.searchParams);
      } else {
        query = { ...query, after: next };
      }
    }
    return transactions.map((transaction) => pluggyMappers.transaction(transaction, account.type));
  }

  /**
   * GET /bills for one card. Connectors without the Bills product answer an empty page or an
   * error; both mean "derive the bills from transactions".
   */
  async listBills(accountExternalId: string): Promise<ProviderBill[]> {
    const bills: PluggyBill[] = [];
    try {
      for (let page = 1; ; page += 1) {
        const result = await this.get<Page<PluggyBill>>('/bills', {
          accountId: accountExternalId,
          page: String(page),
        });
        bills.push(...result.results);
        if (!result.totalPages || page >= result.totalPages) break;
      }
    } catch (error) {
      if (error instanceof ProviderError && !error.retryable) return [];
      throw error;
    }
    return bills.map((bill) => pluggyMappers.bill(bill));
  }

  private async get<T>(
    path: string,
    query: Record<string, string> = {},
    retried = false,
  ): Promise<T> {
    const url = new URL(path, this.options.baseUrl);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    let response: Response;
    try {
      response = await this.fetch(url, {
        headers: { 'X-API-KEY': await this.apiKey(), accept: 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError('PROVIDER_UNAVAILABLE', true, String(error));
    }
    if (response.status === 401 && !retried) {
      await this.options.redis.del(API_KEY_CACHE);
      return this.get(path, query, true);
    }
    if (response.status === 404) throw new ProviderError('PROVIDER_NOT_FOUND', false);
    if (response.status === 429) throw new ProviderError('PROVIDER_RATE_LIMITED', true);
    if (!response.ok) {
      throw new ProviderError(
        'PROVIDER_UNAVAILABLE',
        response.status >= 500,
        `HTTP ${String(response.status)}`,
      );
    }
    return (await response.json()) as T;
  }

  private async apiKey(): Promise<string> {
    const { clientId, clientSecret, baseUrl, redis } = this.options;
    if (!clientId || !clientSecret) throw new ProviderError('PROVIDER_NOT_CONFIGURED', false);
    const cached = await redis.get(API_KEY_CACHE);
    if (cached) return cached;

    const response = await this.fetch(new URL('/auth', baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId, clientSecret }),
      signal: AbortSignal.timeout(15_000),
    }).catch((error: unknown) => {
      throw new ProviderError('PROVIDER_UNAVAILABLE', true, String(error));
    });
    if (response.status === 401 || response.status === 403) {
      throw new ProviderError('PROVIDER_AUTH_FAILED', false);
    }
    if (!response.ok) throw new ProviderError('PROVIDER_UNAVAILABLE', true);
    const { apiKey } = (await response.json()) as { apiKey?: string };
    if (!apiKey) throw new ProviderError('PROVIDER_AUTH_FAILED', false);
    await redis.set(API_KEY_CACHE, apiKey, 'EX', API_KEY_TTL_SECONDS);
    return apiKey;
  }
}
