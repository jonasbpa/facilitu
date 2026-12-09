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
  /**
   * Who set that category. Only a person's choice (USER) is strong evidence: a card_payment set
   * by an old match (RULE) may be wrong, so it weighs less than fee or refund evidence.
   */
  categorySource?: string | null;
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
/** The provider's explicit bill payment category: it wins over any description. */
const EXPLICIT_PAYMENT_CATEGORY = 'credit card payment';
/** Provider categories that mark a credit on a card as a bill payment. */
const CARD_PAYMENT_CATEGORIES = new Set([EXPLICIT_PAYMENT_CATEGORY, 'transfer - internal']);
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

/**
 * Whether an outflow is spending: neither a bill payment, nor a transfer, nor C6's bare
 * loan-tagged bill payment. Spending never stands in for a payment.
 */
export function isSpendingOutflow(signals: PaymentSignals): boolean {
  return (
    !isBillPaymentOutflow(signals) &&
    !isTransferLikeOutflow(signals) &&
    !isLoanTaggedBillPayment(signals)
  );
}

/** Whether a credit on a card is a bill payment, from structured fields first, then the text. */
export function cardCreditKind(signals: PaymentSignals): CardCreditKind {
  const operation = signals.operationType?.toUpperCase() ?? '';
  if (CARD_NOT_PAYMENT_OPERATIONS.has(operation)) return 'NOT_PAYMENT';
  if (CARD_PAYMENT_OPERATIONS.has(operation)) return 'PAYMENT';
  const category = fold(signals.providerCategory);
  const text = fold(signals.descriptionRaw);
  const chosenPayment = signals.categoryKey === 'card_payment' && signals.categorySource === 'USER';
  // The provider's explicit payment category, or a person's choice, beats the text ("Crédito de
  // pagamento de fatura").
  if (category === EXPLICIT_PAYMENT_CATEGORY || chosenPayment) return 'PAYMENT';
  if (NOT_PAYMENT_TEXT.test(text)) return 'NOT_PAYMENT';
  if (CARD_PAYMENT_CATEGORIES.has(category)) return 'PAYMENT';
  if (FEE_CATEGORIES.has(category)) return 'NOT_PAYMENT';
  // A card_payment category an old match set: only when nothing says otherwise.
  if (signals.categoryKey === 'card_payment') return 'PAYMENT';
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
  const category = fold(signals.providerCategory);
  if (category === EXPLICIT_PAYMENT_CATEGORY) return true;
  if (NOT_PAYMENT_TEXT.test(fold(signals.descriptionRaw))) return false;
  return CARD_PAYMENT_CATEGORIES.has(category);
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

/** Words of a real loan or financing installment, never of a bill payment. */
const LOAN_TEXT =
  /parcela|prestacao|emprestimo|financiamento|contrato|consignado|juros|\b\d{1,3} ?\/ ?\d{1,3}\b/;

/**
 * A bill payment the card's own bank tags as a loan (C6: "C6 BANK" under "Loans"). Only a bare
 * debit without loan or installment wording qualifies, so a real loan installment of the same
 * amount never pays the bill.
 */
export function isLoanTaggedBillPayment(signals: PaymentSignals): boolean {
  return isLoanOutflow(signals) && !LOAN_TEXT.test(fold(signals.descriptionRaw));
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

/** Operations a person uses to pay another institution's bill (not an automatic debit). */
const OUTBOUND_PAYMENT_OPERATIONS = new Set(['BOLETO', 'PIX', 'TED', 'DOC']);

/**
 * Whether a debit can pay a card of another bank login: a boleto, or a bill payment the bank
 * tags explicitly ("Credit card payment") made by Pix, TED or DOC. A login's automatic debit or
 * untagged transfer pays its own card, never another one.
 */
export function isExternalBillPayment(signals: PaymentSignals): boolean {
  const operation = signals.operationType?.toUpperCase() ?? '';
  if (isBoletoPayment(signals)) return true;
  return (
    fold(signals.providerCategory) === EXPLICIT_PAYMENT_CATEGORY &&
    OUTBOUND_PAYMENT_OPERATIONS.has(operation)
  );
}

/**
 * A boleto: it carries the bill's own barcode, so it pays one specific bill. The only debit
 * from another card's login that transfer matching pairs for good; a Pix or TED could pay any
 * card, and a permanent pair must not guess.
 */
export function isBoletoPayment(signals: PaymentSignals): boolean {
  return (
    signals.operationType?.toUpperCase() === 'BOLETO' || /boleto/.test(fold(signals.descriptionRaw))
  );
}

/** Text that says nothing: empty, or the connector's placeholder for a missing description. */
export function isMeaningfulText(text: string | null | undefined): boolean {
  const folded = fold(text);
  return folded !== '' && /[a-z0-9]/.test(folded);
}

/**
 * Whether two debits on one account can be the PENDING and POSTED copy of one payment: both bill
 * payments, or the same merchant, or the same text. Amount and date alone never make a copy.
 */
export function sameOutflow(
  a: PaymentSignals & { merchantKey?: string | null },
  b: PaymentSignals & { merchantKey?: string | null },
): boolean {
  if (isBillPaymentOutflow(a) && isBillPaymentOutflow(b)) return true;
  if (a.merchantKey && a.merchantKey === b.merchantKey) return true;
  if (!isMeaningfulText(a.descriptionRaw)) return false;
  return fold(a.descriptionRaw) === fold(b.descriptionRaw);
}
