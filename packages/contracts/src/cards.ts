import { z } from 'zod';

import { accountSchema, centsSchema, dateOnlySchema } from './finance.js';

/** `YYYY-MM`. */
export const monthSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

/** UNCONFIRMED: past its due date with no strong evidence of payment ("pagamento não confirmado"). */
export const billStatusSchema = z.enum(['OPEN', 'CLOSED', 'PAID', 'UNCONFIRMED', 'FUTURE']);
export type BillStatus = z.infer<typeof billStatusSchema>;

/**
 * Clients that know the UNCONFIRMED bill status send this header with `BILL_STATUS_VERSION`.
 * Older installed apps reject a status they do not know, so without it the API reports an
 * UNCONFIRMED bill as CLOSED, a status they already accept.
 */
export const BILL_STATUS_HEADER = 'x-facilitu-bill-status';
export const BILL_STATUS_VERSION = '2';

export const financeChargeSchema = z.object({
  /** Provider charge type, e.g. IOF, LATE_PAYMENT_INTEREST, LATE_PAYMENT_FEE. */
  type: z.string(),
  amountCents: centsSchema,
});

/**
 * One credit card bill. DERIVED bills come from transactions and the card's closing and due
 * day; PROVIDER totals come from the bank; FUTURE bills hold only installments still to come.
 */
export const creditCardBillSchema = z.object({
  /** Month the bill closes in. */
  month: monthSchema,
  startDate: dateOnlySchema,
  closingDate: dateOnlySchema,
  dueDate: dateOnlySchema,
  status: billStatusSchema,
  source: z.enum(['DERIVED', 'PROVIDER', 'PROJECTED']),
  /** Positive when owed. */
  totalCents: centsSchema,
  /** Total from the transactions, when a provider total replaced it. */
  derivedTotalCents: centsSchema,
  paidCents: centsSchema,
  minimumPaymentCents: centsSchema.nullable(),
  financeChargesCents: centsSchema,
  financeCharges: z.array(financeChargeSchema),
  /** Installments of earlier purchases inside this bill (all of a FUTURE bill). */
  installmentsCents: centsSchema,
  /** Installments the bank has not posted yet, projected from earlier ones; part of the total. */
  pendingInstallmentsCents: centsSchema,
  byCategory: z.array(z.object({ categoryId: z.uuid().nullable(), totalCents: centsSchema })),
  transactionCount: z.number().int(),
});
export type CreditCardBill = z.infer<typeof creditCardBillSchema>;

export const installmentPlanSchema = z.object({
  key: z.string(),
  accountId: z.uuid(),
  description: z.string(),
  installmentCents: centsSchema,
  totalInstallments: z.number().int(),
  paidInstallments: z.number().int(),
  remainingInstallments: z.number().int(),
  remainingCents: centsSchema,
  firstBillMonth: monthSchema,
  lastBillMonth: monthSchema,
});
export type InstallmentPlan = z.infer<typeof installmentPlanSchema>;

export const commitmentSchema = z.object({
  month: monthSchema,
  totalCents: centsSchema,
});

/** Cards page: one entry per credit card account. */
export const cardSummarySchema = z.object({
  account: accountSchema,
  /** False until the closing and due days are known (provider or typed by hand). */
  configured: z.boolean(),
  bestPurchaseDay: z.number().int().nullable(),
  nextBestPurchaseDate: dateOnlySchema.nullable(),
  /** Days a purchase made today waits until its bill is due. */
  daysToPayToday: z.number().int().nullable(),
  openBill: creditCardBillSchema.nullable(),
  /** The last closed bill (paid or not). */
  lastBill: creditCardBillSchema.nullable(),
  /** Installments still to come on this card, all months together. */
  committedCents: centsSchema,
  limitUsedCents: centsSchema.nullable(),
});
export type CardSummary = z.infer<typeof cardSummarySchema>;

export const cardsOverviewSchema = z.object({
  cards: z.array(cardSummarySchema),
  /** Every card's future installments per bill month, from next month on. */
  commitments: z.array(commitmentSchema),
});
export type CardsOverview = z.infer<typeof cardsOverviewSchema>;

export const cardDetailSchema = z.object({
  summary: cardSummarySchema,
  /** Oldest first: up to 12 past bills, the open one and up to 6 future ones. */
  bills: z.array(creditCardBillSchema),
  installments: z.array(installmentPlanSchema),
});
export type CardDetail = z.infer<typeof cardDetailSchema>;
