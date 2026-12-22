import type { AccountType, ConnectionStatus } from '@facilitu/contracts';
import { type Cents, negateCents, toCents, todayIn, withDirection } from '@facilitu/domain';
import type { Redis } from 'ioredis';

import {
  type BankConnector,
  type ConnectionReader,
  type ConnectionRef,
  type ConnectorCapabilities,
  ProviderError,
  type ProviderAccount,
  type ProviderAccountRef,
  type ProviderBill,
  type ProviderItem,
  type ProviderTransaction,
  type SyncPage,
  type SyncRequest,
  MISSING_DESCRIPTION,
} from './connector.js';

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
  /** The institution's id for the transaction (Open Finance only). */
  providerId?: string | null;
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
  /** Payments the institution reports on the bill (docs.pluggy.ai, credit card bills). */
  payments?: { id?: string | null; paymentDate?: string | null; amount?: number | null }[] | null;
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

export interface PluggyConnectorOptions {
  clientId: string | undefined;
  clientSecret: string | undefined;
  credentials?: () => Promise<{
    clientId: string | undefined;
    clientSecret: string | undefined;
    cacheKey: string;
  }>;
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

/**
 * Applies our sign convention (negative = money out) to a Pluggy amount.
 *
 * - Bank accounts: `type` decides the direction when present, whatever the sign of `amount`.
 * - Credit cards: Pluggy reports purchases as positive amounts (the debt grows) and payments
 *   or refunds as negative, so the sign flips.
 *
 * The card convention comes from Pluggy's examples and is to be confirmed per bank against
 * real data (docs/architecture.md); it lives only here so a correction is one change.
 */
export function pluggyAmountCents(
  amount: number,
  type: string | null | undefined,
  accountType: AccountType,
): Cents {
  const value = toCents(amount);
  if (accountType === 'CREDIT_CARD') return negateCents(value);
  if (type === 'DEBIT') return withDirection(value, 'out');
  if (type === 'CREDIT') return withDirection(value, 'in');
  return value;
}

const cents = (value: number | null | undefined) =>
  value === null || value === undefined ? null : toCents(value);

/**
 * The transaction's two descriptions, kept apart: sync merges each on its own. A blank text or
 * the placeholder is no text. `descriptionRaw` falls back to the cleaned text, and says so; only
 * when neither has text is it the placeholder.
 */
function descriptionsOf(transaction: Pick<PluggyTransaction, 'descriptionRaw' | 'description'>) {
  const usable = (text: string | null | undefined) => {
    const trimmed = text?.trim();
    return trimmed && trimmed !== MISSING_DESCRIPTION ? trimmed : null;
  };
  const raw = usable(transaction.descriptionRaw);
  const clean = usable(transaction.description);
  return {
    descriptionRaw: raw ?? clean ?? MISSING_DESCRIPTION,
    descriptionClean: clean,
    descriptionIsFallback: raw === null,
  };
}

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

  account(account: PluggyAccount, observedAt = new Date()): ProviderAccount {
    const type = accountType(account);
    const balance = cents(account.balance);
    return {
      externalId: account.id,
      type,
      name: account.marketingName || account.name || type,
      number: account.number ? account.number.replace(/\D/g, '').slice(-4) || null : null,
      // Pluggy reports what a card owes as a positive balance. No balance is no balance, not 0.
      balance:
        balance === null
          ? null
          : {
              cents: type === 'CREDIT_CARD' ? negateCents(balance) : balance,
              currency: 'BRL',
              observedAt,
            },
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
      amountCents: pluggyAmountCents(transaction.amount, transaction.type, type),
      status: transaction.status === 'PENDING' ? 'PENDING' : 'POSTED',
      ...descriptionsOf(transaction),
      merchantName: transaction.merchant?.name || transaction.merchant?.businessName || null,
      // Blank is no value: it must not replace the category or operation stored before.
      providerCategory: transaction.category?.trim() || null,
      operationType: transaction.operationType?.trim() || null,
      providerId: transaction.providerId || null,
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
      payments: (bill.payments ?? []).flatMap((payment) => {
        const date = payment.paymentDate ? calendarDate(payment.paymentDate) : null;
        const amountCents = Math.abs(cents(payment.amount) ?? 0);
        if (!payment.id || !date || amountCents === 0) return [];
        return [{ externalId: payment.id, date, amountCents }];
      }),
    };
  },
};

/** Pluggy as the registry sees it: one connection is one Pluggy item. */
export const PLUGGY_CAPABILITIES: ConnectorCapabilities = {
  balances: true,
  transactions: { bank: true, card: true },
  // The Bills product allows 30 calls a month per institution (docs/architecture.md).
  bills: { refreshHours: 20 },
  positions: false,
  investmentMovements: false,
  // Bounded by SYNC_HISTORY_DAYS (at most 365) and Pluggy's monthly limits, not declared here.
  maxHistoryDays: null,
  events: ['webhook', 'polling'],
};

/** Opaque page token: where the next page of `/v2/transactions` lives. */
interface TransactionCursor {
  path: string;
  query: Record<string, string>;
}

function encodeCursor(cursor: TransactionCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

function decodeCursor(token: string): TransactionCursor {
  try {
    const cursor = JSON.parse(
      Buffer.from(token, 'base64url').toString('utf8'),
    ) as TransactionCursor;
    if (typeof cursor.path === 'string' && cursor.path.startsWith('/') && cursor.query) {
      return cursor;
    }
  } catch {
    // Falls through to the error below.
  }
  throw new ProviderError('PROVIDER_UNAVAILABLE', false, 'Invalid transactions page token');
}

/**
 * Pluggy over plain fetch (no SDK). The API key comes from POST /auth and is cached in Redis
 * for every worker; it never leaves the backend (docs/architecture.md).
 */
export class PluggyConnector implements BankConnector {
  readonly provider = 'pluggy';
  readonly capabilities = PLUGGY_CAPABILITIES;
  private readonly fetch: typeof fetch;

  constructor(private readonly options: PluggyConnectorOptions) {
    this.fetch = options.fetch ?? ((...args) => globalThis.fetch(...args));
  }

  reader(connection: ConnectionRef): ConnectionReader {
    const itemId = connection.externalId;
    return {
      getItem: () => this.getItem(itemId),
      listAccounts: () => this.listAccounts(itemId),
      listTransactions: (account, request) => this.listTransactions(account, request),
      listBills: (account) => this.listBills(account),
    };
  }

  private async getItem(externalId: string): Promise<ProviderItem> {
    return pluggyMappers.item(
      await this.get<PluggyItem>(`/items/${encodeURIComponent(externalId)}`),
    );
  }

  private async listAccounts(itemExternalId: string): Promise<ProviderAccount[]> {
    const accounts: PluggyAccount[] = [];
    for (let page = 1; ; page += 1) {
      const result = await this.get<Page<PluggyAccount>>('/accounts', {
        itemId: itemExternalId,
        page: String(page),
      });
      accounts.push(...result.results);
      if (!result.totalPages || page >= result.totalPages) break;
    }
    const observedAt = new Date();
    return accounts.map((account) => pluggyMappers.account(account, observedAt));
  }

  /**
   * One page of GET /v2/transactions (v1 is removed after 2026-12-31). The page token carries
   * Pluggy's `next` cursor.
   */
  private async listTransactions(
    account: ProviderAccountRef,
    request: SyncRequest,
  ): Promise<SyncPage<ProviderTransaction>> {
    const query: Record<string, string> = {
      accountId: account.externalId,
      dateFrom: request.from,
      dateTo: request.to,
    };
    const cursor: TransactionCursor = request.pageToken
      ? decodeCursor(request.pageToken)
      : { path: '/v2/transactions', query };
    const result = await this.get<Page<PluggyTransaction>>(cursor.path, cursor.query);
    const items = result.results.map((transaction) =>
      pluggyMappers.transaction(transaction, account.type),
    );
    const next = result.next;
    if (!next) return { items };
    // `next` is appended to the path as is (a query string); accept a full URL or a bare cursor.
    let following: TransactionCursor;
    if (next.startsWith('?')) {
      following = {
        path: cursor.path,
        query: Object.fromEntries(new URLSearchParams(next.slice(1))),
      };
    } else if (next.startsWith('http')) {
      const url = new URL(next);
      following = { path: url.pathname, query: Object.fromEntries(url.searchParams) };
    } else {
      following = { path: cursor.path, query: { ...cursor.query, after: next } };
    }
    return { items, nextPageToken: encodeCursor(following) };
  }

  /**
   * GET /bills for one card. Connectors without the Bills product answer an empty page or an
   * error; both mean "derive the bills from transactions".
   */
  private async listBills(account: ProviderAccountRef): Promise<ProviderBill[]> {
    const bills: PluggyBill[] = [];
    try {
      for (let page = 1; ; page += 1) {
        const result = await this.get<Page<PluggyBill>>('/bills', {
          accountId: account.externalId,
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
    const credentials = this.options.credentials
      ? await this.options.credentials().catch(() => {
          // The settings could not be read. The reason is ours, not the provider's, and may be long.
          throw new ProviderError('PROVIDER_UNAVAILABLE', true);
        })
      : {
          clientId: this.options.clientId,
          clientSecret: this.options.clientSecret,
          cacheKey: API_KEY_CACHE,
        };
    let response: Response;
    try {
      response = await this.fetch(url, {
        headers: { 'X-API-KEY': await this.apiKey(credentials), accept: 'application/json' },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError('PROVIDER_UNAVAILABLE', true, String(error));
    }
    if (response.status === 401 && !retried) {
      await this.options.redis.del(credentials.cacheKey);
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

  private async apiKey({
    clientId,
    clientSecret,
    cacheKey,
  }: {
    clientId: string | undefined;
    clientSecret: string | undefined;
    cacheKey: string;
  }): Promise<string> {
    const { baseUrl, redis } = this.options;
    if (!clientId || !clientSecret) throw new ProviderError('PROVIDER_NOT_CONFIGURED', false);
    const cached = await redis.get(cacheKey);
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
    await redis.set(cacheKey, apiKey, 'EX', API_KEY_TTL_SECONDS);
    return apiKey;
  }
}
