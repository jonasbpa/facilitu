import type { AccountType, ConnectionStatus } from '@facilitu/contracts';
import type { DateOnly } from '@facilitu/domain';

/**
 * Provider-neutral view of bank data (ADR 0003). PluggyProvider implements it today; the
 * commercial Pluggy Connect mode and other providers plug in here.
 */
export interface ProviderItem {
  externalId: string;
  status: ConnectionStatus;
  /** Provider status or error code, never a message. */
  statusDetail: string | null;
  institutionName: string | null;
  institutionImageUrl: string | null;
  consentExpiresAt: Date | null;
}

export interface ProviderAccount {
  externalId: string;
  type: AccountType;
  name: string;
  /** Last four digits. */
  number: string | null;
  /** Our sign convention: a card's balance is the amount owed, so it is negative. */
  balanceCents: number;
  creditLimitCents: number | null;
  availableCreditCents: number | null;
  closingDay: number | null;
  dueDay: number | null;
}

export interface ProviderTransaction {
  externalId: string;
  date: DateOnly;
  /** Our sign convention: negative = money out. */
  amountCents: number;
  status: 'PENDING' | 'POSTED';
  descriptionRaw: string;
  merchantName: string | null;
  providerCategory: string | null;
  /** Provider operation type (Pluggy `operationType`), when reported. */
  operationType: string | null;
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
}

export interface FinancialDataProvider {
  readonly name: string;
  getItem(externalId: string): Promise<ProviderItem>;
  listAccounts(itemExternalId: string): Promise<ProviderAccount[]>;
  listTransactions(
    account: { externalId: string; type: AccountType },
    range: { from: DateOnly; to: DateOnly },
  ): Promise<ProviderTransaction[]>;
  /** Bills of a credit card account; empty when the connector has no Bills product. */
  listBills(accountExternalId: string): Promise<ProviderBill[]>;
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

export const FINANCIAL_DATA_PROVIDER = Symbol('FINANCIAL_DATA_PROVIDER');
