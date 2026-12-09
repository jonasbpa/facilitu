import type { AccountType, ConnectionStatus } from '@facilitu/contracts';
import type { DateOnly } from '@facilitu/domain';

/**
 * The contract every bank data connector implements (ADR 0003, ADR 0018, docs/connectors.md).
 * A connector is registered once per provider id; the sync asks the registry for a reader bound
 * to one connection. Adapters normalize at their edge: integer cents, our sign convention,
 * calendar dates in the household's time zone, PENDING/POSTED and stable external ids. Nothing
 * provider-specific crosses this boundary.
 */

/** State of one connection (a Pluggy item, a bank login or consent). */
export interface ProviderItem {
  externalId: string;
  status: ConnectionStatus;
  /** Provider status or error code, never a message. */
  statusDetail: string | null;
  institutionName: string | null;
  institutionImageUrl: string | null;
  consentExpiresAt: Date | null;
}

/** A balance the provider actually reported. */
export interface Balance {
  /** Our sign convention: a card's balance is the amount owed, so it is negative. */
  cents: number;
  /** ISO 4217. Only BRL is stored today. */
  currency: string;
  observedAt: Date;
}

export interface ProviderAccount {
  externalId: string;
  type: AccountType;
  name: string;
  /** Last four digits; only masked identifiers are kept. */
  number: string | null;
  /**
   * `null` when the provider did not report one: the stored balance and its time are kept, never
   * replaced by zero.
   */
  balance: Balance | null;
  creditLimitCents: number | null;
  availableCreditCents: number | null;
  closingDay: number | null;
  dueDay: number | null;
}

/** What a reader needs to address one of the connection's accounts. */
export type ProviderAccountRef = Pick<ProviderAccount, 'externalId' | 'type'>;

/**
 * `descriptionRaw` when the provider sent no description at all: the row needs one, but it says
 * nothing about the transaction, so sync keeps a description it already knows.
 */
export const MISSING_DESCRIPTION = '-';

export interface ProviderTransaction {
  /** Stable across repeated reads and PENDING → POSTED. */
  externalId: string;
  date: DateOnly;
  /** Our sign convention: negative = money out. */
  amountCents: number;
  status: 'PENDING' | 'POSTED';
  /** The bank's raw text, else the cleaned one, else `MISSING_DESCRIPTION`. */
  descriptionRaw: string;
  /** The provider's own cleaned text, null when it sent none. */
  descriptionClean: string | null;
  /** Whether `descriptionRaw` is not the bank's raw text, because this read had none. */
  descriptionIsFallback: boolean;
  merchantName: string | null;
  providerCategory: string | null;
  /** Provider operation type (Pluggy `operationType`), when reported. */
  operationType: string | null;
  /**
   * The institution's own id for the transaction (Pluggy `providerId`, Open Finance), stable
   * when the provider restates a transaction under a new id.
   */
  providerId: string | null;
  installmentNumber: number | null;
  totalInstallments: number | null;
  providerBillId: string | null;
}

/** A credit card bill as the provider reports it (Pluggy's Bills product). */
export interface ProviderBill {
  externalId: string;
  dueDate: DateOnly;
  /** Positive: what the bill asks for. */
  totalCents: number;
  minimumPaymentCents: number | null;
  /** IOF, interest, late fees, positive. */
  financeCharges: { type: string; amountCents: number }[];
  /** Payments the provider lists on the bill, positive. */
  payments: { externalId: string; date: DateOnly; amountCents: number }[];
}

/** A read over a date window (inclusive), page by page. */
export interface SyncRequest {
  from: DateOnly;
  to: DateOnly;
  /** Opaque token from the previous page of this same request. */
  pageToken?: string;
}

export interface SyncPage<T> {
  items: readonly T[];
  /** Absent on the last page. */
  nextPageToken?: string;
}

/** Reads one connection. Optional methods exist only when the capability says so. */
export interface ConnectionReader {
  getItem(): Promise<ProviderItem>;
  listAccounts(): Promise<readonly ProviderAccount[]>;
  listTransactions(
    account: ProviderAccountRef,
    request: SyncRequest,
  ): Promise<SyncPage<ProviderTransaction>>;
  /** Bills of a credit card account; empty when this connection has no bills for it. */
  listBills?(account: ProviderAccountRef): Promise<readonly ProviderBill[]>;
}

/** How a provider tells us data changed. */
export type ConnectorEventMode = 'webhook' | 'polling';

/** What a connector can read. Checked by the sync and by the contract tests. */
export interface ConnectorCapabilities {
  /** Whether accounts carry a balance. Even when true, a single account may report `null`. */
  balances: boolean;
  /** Which account kinds have a transaction stream. */
  transactions: { bank: boolean; card: boolean };
  /** Official card bills (`listBills`); `null` means bills are only derived from transactions. */
  bills: { refreshHours: number } | null;
  /** Investment positions. No reader method or model yet; declared for planning. */
  positions: boolean;
  /** Investment movements. No reader method or model yet; declared for planning. */
  investmentMovements: boolean;
  /** Longest history the provider serves, in days; `null` when it declares no limit. */
  maxHistoryDays: number | null;
  /** Webhooks are fetch signals; polling is the daily reconcile job. */
  events: readonly ConnectorEventMode[];
}

/** The connection fields a connector may use. Credentials never travel through here. */
export interface ConnectionRef {
  id: string;
  provider: string;
  externalId: string;
}

export interface BankConnector {
  /** Matches `Connection.provider`. */
  readonly provider: string;
  readonly capabilities: ConnectorCapabilities;
  reader(connection: ConnectionRef): ConnectionReader;
}

/** Errors with a code the sync stores on the SyncRun and the connection. */
export class ProviderError extends Error {
  constructor(
    readonly code:
      | 'PROVIDER_NOT_CONFIGURED'
      | 'PROVIDER_AUTH_FAILED'
      | 'PROVIDER_NOT_FOUND'
      | 'PROVIDER_RATE_LIMITED'
      | 'PROVIDER_UNAVAILABLE',
    /** Whether retrying later can help. */
    readonly retryable: boolean,
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'ProviderError';
  }
}

/** Whether a connector reads transactions for this kind of account. */
export function readsTransactions(capabilities: ConnectorCapabilities, type: AccountType): boolean {
  return type === 'CREDIT_CARD' ? capabilities.transactions.card : capabilities.transactions.bank;
}
