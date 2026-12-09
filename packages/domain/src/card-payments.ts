import { foldText } from './text.js';

/**
 * Recognizes credit card bill payments on both sides: the money leaving a bank account to pay a
 * bill, and the credit that lands on the card. Banks differ a lot (Open Finance via Pluggy):
 *
 * - Pluggy's `operationType` is the strongest signal. On cards, PAGAMENTO_FATURA / PAGAMENTO
 *   are payments and ESTORNO / CASHBACK / TARIFA / OPERACOES_CREDITO_CONTRATADAS_CARTAO are not.
 *   It is often missing, so the provider category comes next ("Credit card payment",
 *   "Transfer - Internal").
 * - Otherwise only a bank's known description counts, matched from its start. Inter posts its
 *   card payment as "PAGAMENTO ON LINE" under "Shopping", C6 as "Inclusao de Pagamento" under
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

/** What a credit arriving on a card looks like, read broadly. */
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
const chosenAsPayment = (signals: PaymentSignals) =>
  signals.categoryKey === 'card_payment' && signals.categorySource === 'USER';

/**
 * What a credit on a card looks like, read broadly (an old match's card_payment category and
 * payment-like text count). Never evidence of payment: it only keeps a credit that may be a
 * payment from being taken for a refund that lowers the charges.
 */
export function cardCreditKind(signals: PaymentSignals): CardCreditKind {
  const operation = signals.operationType?.toUpperCase() ?? '';
  if (CARD_NOT_PAYMENT_OPERATIONS.has(operation)) return 'NOT_PAYMENT';
  if (CARD_PAYMENT_OPERATIONS.has(operation)) return 'PAYMENT';
  const category = fold(signals.providerCategory);
  const text = fold(signals.descriptionRaw);
  // The provider's explicit payment category, or a person's choice, beats the text ("Crédito de
  // pagamento de fatura").
  if (category === EXPLICIT_PAYMENT_CATEGORY || chosenAsPayment(signals)) return 'PAYMENT';
  if (NOT_PAYMENT_TEXT.test(text)) return 'NOT_PAYMENT';
  if (CARD_PAYMENT_CATEGORIES.has(category)) return 'PAYMENT';
  if (FEE_CATEGORIES.has(category)) return 'NOT_PAYMENT';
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

/**
 * Whether money leaving a bank account may be a bill payment, read broadly: such a debit never
 * pairs as a transfer between bank accounts, and two of them may be one payment's copies. Pairing
 * with a card credit needs the stricter `isQualifiedBillPaymentDebit`.
 */
export function isBillPaymentOutflow(signals: PaymentSignals): boolean {
  if (fold(signals.providerCategory) === 'credit card payment') return true;
  if (signals.categoryKey === 'card_payment') return true;
  // "Pagamento de fatura de energia" under Electricity is a utility bill, not a card's.
  if (!isTransferLikeOutflow(signals) && !isLoanOutflow(signals)) return false;
  return BILL_PAYMENT_TEXT.test(fold(signals.descriptionRaw));
}

/**
 * Known bill payment debits, as each bank writes them (whole description from its start, so
 * "Pagamento de fatura de energia" is not one): Inter, Inter's automatic debit, Nubank, C6.
 */
const QUALIFIED_DEBIT_TEXT = [
  /^pagamento efetuado - (pagamento )?fatura\b/,
  /^debito automatico fatura\b/,
  /^pagamento de fatura$/,
  /^pgto fat cartao\b/,
];
/** C6's own bill payment, tagged as a loan: only this bare text. */
const C6_LOAN_TAGGED_TEXT = /^c6 bank$/;
/** Known card payment credits: Inter's automatic debit and online payment, Nubank/C6, C6. */
const QUALIFIED_CREDIT_TEXT = [
  /^pagto debito automatico$/,
  /^pagamento on line$/,
  /^pagamento recebido$/,
  /^inclusao de pagamento\b/,
];

/**
 * Whether a debit is strong evidence of paying a card bill: the bill payment operation, the
 * provider's "Credit card payment" category, a person's card_payment category, or a bank's
 * known bill payment description. Free text that only mentions a "fatura" never is.
 */
export function isQualifiedBillPaymentDebit(signals: PaymentSignals): boolean {
  if (signals.operationType?.toUpperCase() === 'PAGAMENTO_FATURA') return true;
  if (fold(signals.providerCategory) === EXPLICIT_PAYMENT_CATEGORY) return true;
  if (chosenAsPayment(signals)) return true;
  const text = fold(signals.descriptionRaw);
  if (isLoanOutflow(signals)) return C6_LOAN_TAGGED_TEXT.test(text);
  return QUALIFIED_DEBIT_TEXT.some((pattern) => pattern.test(text));
}

/**
 * Whether a credit on a card is strong evidence of a bill payment: the payment operation, the
 * provider's payment categories, a person's card_payment category, or a bank's known payment
 * description. Refunds, fees and anything ambiguous never are.
 */
export function isQualifiedCardPaymentCredit(signals: PaymentSignals): boolean {
  const operation = signals.operationType?.toUpperCase() ?? '';
  if (CARD_NOT_PAYMENT_OPERATIONS.has(operation)) return false;
  if (CARD_PAYMENT_OPERATIONS.has(operation)) return true;
  const category = fold(signals.providerCategory);
  if (category === EXPLICIT_PAYMENT_CATEGORY || chosenAsPayment(signals)) return true;
  const text = fold(signals.descriptionRaw);
  if (NOT_PAYMENT_TEXT.test(text) || FEE_CATEGORIES.has(category)) return false;
  if (CARD_PAYMENT_CATEGORIES.has(category)) return true;
  return QUALIFIED_CREDIT_TEXT.some((pattern) => pattern.test(text));
}

/** An outflow the bank tags as a loan: C6 tags its own bill payments this way. */
function isLoanOutflow(signals: PaymentSignals): boolean {
  return fold(signals.providerCategory).startsWith('loans');
}

/**
 * Whether an outflow is tagged as a transfer or not at all, the shape of a bill payment some
 * banks post without a payment tag. Spending categories (housing, groceries…) never pay a bill.
 */
function isTransferLikeOutflow(signals: PaymentSignals): boolean {
  const category = fold(signals.providerCategory);
  if (!category) return true;
  return category.startsWith('transfer') || category.startsWith('same person transfer');
}

/** Text that says nothing: empty, or the connector's placeholder for a missing description. */
function isMeaningfulText(text: string | null | undefined): boolean {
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
