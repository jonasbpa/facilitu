import { foldText } from './text.js';

/**
 * Recognizes credit card bill payments on both sides: the money leaving a bank account to pay a
 * bill, and the credit that lands on the card. Banks differ a lot (Open Finance via Pluggy):
 *
 * - Pluggy's `operationType` is the strongest signal. On cards, PAGAMENTO_FATURA / PAGAMENTO
 *   are payments and ESTORNO / CASHBACK / TARIFA / OPERACOES_CREDITO_CONTRATADAS_CARTAO are not.
 *   It is often missing, so the provider category comes next ("Credit card payment",
 *   "Transfer - Internal").
 * - The text is only a hint, used when the structured fields say nothing. Inter posts its card
 *   payment as "PAGAMENTO ON LINE" under "Shopping", C6 as "Inclusao de Pagamento" under
 *   "Transfers", Nubank as "Pagamento recebido" under "Credit card payment".
 *
 * Checking side: Inter "Pagamento efetuado - Pagamento Fatura", Nubank "Pagamento de fatura",
 * C6 "Pgto Fat Cartao C6" or a bare "C6 BANK" under "Loans", BB "Pagamento de Boleto" under
 * "Credit card payment".
 */
export interface PaymentSignals {
  descriptionRaw?: string | null;
  /** Provider category name (Pluggy's English taxonomy). */
  providerCategory?: string | null;
  /** Pluggy `operationType`, when the connector reports it. */
  operationType?: string | null;
  /** Our category key, when the row has one. */
  categoryKey?: string | null;
}

/** What a credit arriving on a card is. */
export type CardCreditKind = 'PAYMENT' | 'NOT_PAYMENT' | 'UNKNOWN';

const CARD_PAYMENT_OPERATIONS = new Set(['PAGAMENTO_FATURA', 'PAGAMENTO']);
const CARD_NOT_PAYMENT_OPERATIONS = new Set([
  'ESTORNO',
  'CASHBACK',
  'TARIFA',
  'OPERACOES_CREDITO_CONTRATADAS_CARTAO',
]);
/** Provider categories that mark a credit on a card as a bill payment. */
const CARD_PAYMENT_CATEGORIES = new Set(['credit card payment', 'transfer - internal']);
/** Provider categories of fees and their refunds: never a payment. */
const FEE_CATEGORIES = new Set(['credit card fees', 'bank fees', 'account fees']);

/** Refunds, cashback, credits of trust, debt renegotiation ("Encerramento de dívida"). */
const NOT_PAYMENT_TEXT =
  /estorno|refund|reembolso|devolucao|cashback|chargeback|encerramento de divida|credito de|limite convertido/;
const CARD_PAYMENT_TEXT =
  /pagamento|pagto|pgto|deb(ito)? aut|inclusao de pag|pag(to)? fatura|pagamento recebido/;
/** Text of money leaving a bank account to pay a card bill. */
const BILL_PAYMENT_TEXT =
  /fatura|pgto fat|pagto fat|pag(amento|to)? (de )?cart(ao)? de credito|pagamento (de )?cartao/;

const fold = (value: string | null | undefined) => (value ? foldText(value) : '');

/** Whether a credit on a card is a bill payment, from structured fields first, then the text. */
export function cardCreditKind(signals: PaymentSignals): CardCreditKind {
  const operation = signals.operationType?.toUpperCase() ?? '';
  if (CARD_NOT_PAYMENT_OPERATIONS.has(operation)) return 'NOT_PAYMENT';
  if (CARD_PAYMENT_OPERATIONS.has(operation)) return 'PAYMENT';
  const category = fold(signals.providerCategory);
  const text = fold(signals.descriptionRaw);
  if (NOT_PAYMENT_TEXT.test(text)) return 'NOT_PAYMENT';
  if (CARD_PAYMENT_CATEGORIES.has(category) || signals.categoryKey === 'card_payment') {
    return 'PAYMENT';
  }
  if (FEE_CATEGORIES.has(category)) return 'NOT_PAYMENT';
  if (CARD_PAYMENT_TEXT.test(text)) return 'PAYMENT';
  return 'UNKNOWN';
}

/**
 * Whether a credit on a card counts as a bill payment even when no outflow pairs with it: the
 * structured fields say so (operation, "Credit card payment", "Transfer - Internal"). Text alone
 * is not enough here, since an unpaired credit could be anything.
 */
export function isStructuredCardPayment(signals: PaymentSignals): boolean {
  const operation = signals.operationType?.toUpperCase() ?? '';
  if (CARD_NOT_PAYMENT_OPERATIONS.has(operation)) return false;
  if (CARD_PAYMENT_OPERATIONS.has(operation)) return true;
  if (NOT_PAYMENT_TEXT.test(fold(signals.descriptionRaw))) return false;
  return CARD_PAYMENT_CATEGORIES.has(fold(signals.providerCategory));
}

/** Whether money leaving a bank account pays a card bill. */
export function isBillPaymentOutflow(signals: PaymentSignals): boolean {
  if (fold(signals.providerCategory) === 'credit card payment') return true;
  if (signals.categoryKey === 'card_payment') return true;
  // "Pagamento de fatura de energia" under Electricity is a utility bill, not a card's.
  if (!isTransferLikeOutflow(signals) && !isLoanOutflow(signals)) return false;
  return BILL_PAYMENT_TEXT.test(fold(signals.descriptionRaw));
}

/** An outflow the bank tags as a loan: C6 tags its own bill payments this way. */
export function isLoanOutflow(signals: PaymentSignals): boolean {
  return fold(signals.providerCategory).startsWith('loans');
}

/**
 * Whether an outflow could be an untagged bill payment (a Pix or TED to the issuer): a transfer
 * category or none at all. Spending categories (housing, groceries…) never pay a bill.
 */
export function isTransferLikeOutflow(signals: PaymentSignals): boolean {
  const category = fold(signals.providerCategory);
  if (!category) return true;
  return category.startsWith('transfer') || category.startsWith('same person transfer');
}
