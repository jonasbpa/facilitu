import type { CategoryKind } from './categories.js';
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
 * C6 "Pgto Fat Cartao C6" or a bare "C6 BANK" under "Loans". A boleto under "Credit card
 * payment" (BB "Pagamento de Boleto") does not say which card it paid.
 */
export interface PaymentSignals {
  descriptionRaw?: string | null;
  /** The provider's cleaned text, kept apart: refund or credit wording in either one counts. */
  descriptionClean?: string | null;
  /** Provider category name (Pluggy's English taxonomy). */
  providerCategory?: string | null;
  /**
   * Name of the row's account ("BANCO INTER TITULAR", "C6 BANK"): it names the bank, so a bank's
   * own bill payment text counts only there. Pluggy's institution name cannot, since MeuPluggy
   * reports every account as "MeuPluggy".
   */
  accountName?: string | null;
  /** Pluggy `operationType`, when the connector reports it. */
  operationType?: string | null;
  /** Our category key, when the row has one. */
  categoryKey?: string | null;
  /** That category's kind; a household's own categories have no key. */
  categoryKind?: CategoryKind | null;
  /**
   * Who set that category. Only a person's choice (USER) is strong evidence: a card_payment set
   * by an old match (RULE) may be wrong, so it weighs less than fee or refund evidence.
   */
  categorySource?: string | null;
  /**
   * Whether the bank reported the row (a synced one). On a row a person typed or imported there is
   * no bank evidence, only text a person wrote or chose, so their refund category beats it. Unknown
   * (undefined or null) counts as the bank's.
   */
  fromBank?: boolean | null;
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

/** Refunds, cashback, debt renegotiation ("Encerramento de dívida"), a converted limit. */
const REFUND_TEXT =
  /estorno|refund|reembolso|devolucao|cashback|chargeback|encerramento de divida|limite convertido/;
/** Generic credit wording ("Crédito de confiança", "Crédito de atraso"): not a payment unless an
 * explicit payment operation says it is. */
const CREDIT_TEXT = /credito de/;
const NOT_PAYMENT_TEXT = new RegExp(`${REFUND_TEXT.source}|${CREDIT_TEXT.source}`);
const CARD_PAYMENT_TEXT =
  /pagamento|pagto|pgto|deb(ito)? aut|inclusao de pag|pag(to)? fatura|pagamento recebido/;
/** Text of money leaving a bank account to pay a card bill. */
const BILL_PAYMENT_TEXT =
  /fatura|pgto fat|pagto fat|pag(amento|to)? (de )?cart(ao)? de credito|pagamento (de )?cartao/;

const fold = (value: string | null | undefined) => (value ? foldText(value) : '');
/** Whether the raw or the cleaned description has this wording. */
const eitherText = (signals: PaymentSignals, wording: RegExp) =>
  wording.test(fold(signals.descriptionRaw)) || wording.test(fold(signals.descriptionClean));
const chosenAsPayment = (signals: PaymentSignals) =>
  signals.categoryKey === 'card_payment' && signals.categorySource === 'USER';

/**
 * An explicit sign that a card credit is not a payment: a refund, cashback, fee or credit
 * operation, refund-like text, or a fee category. It beats every category, a person's too.
 */
function vetoesPayment(signals: PaymentSignals): boolean {
  const operation = signals.operationType?.toUpperCase() ?? '';
  if (CARD_NOT_PAYMENT_OPERATIONS.has(operation)) return true;
  if (eitherText(signals, REFUND_TEXT)) return true;
  if (eitherText(signals, CREDIT_TEXT) && !CARD_PAYMENT_OPERATIONS.has(operation)) return true;
  return FEE_CATEGORIES.has(fold(signals.providerCategory));
}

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
  // The provider's explicit payment category, or a person's choice, beats the text ("Crédito de
  // pagamento de fatura").
  if (category === EXPLICIT_PAYMENT_CATEGORY || chosenAsPayment(signals)) return 'PAYMENT';
  // On a typed or imported row, a person's refund category beats its text ("Loja Pagamentos").
  if (signals.fromBank === false && chosenAsRefund(signals)) return 'NOT_PAYMENT';
  if (eitherText(signals, NOT_PAYMENT_TEXT)) return 'NOT_PAYMENT';
  if (CARD_PAYMENT_CATEGORIES.has(category)) return 'PAYMENT';
  if (FEE_CATEGORIES.has(category)) return 'NOT_PAYMENT';
  if (signals.categoryKey === 'card_payment') return 'PAYMENT';
  if (eitherText(signals, CARD_PAYMENT_TEXT)) return 'PAYMENT';
  return 'UNKNOWN';
}

/** Operations that reduce what was charged: a purchase refunded, cashback. */
const CHARGE_REDUCTION_OPERATIONS = new Set(['ESTORNO', 'CASHBACK']);
/** Text of a charge given back (a fee reversal included), not of debt relief or credit. */
const CHARGE_REDUCTION_TEXT = /estorno|refund|reembolso|devolucao|cashback|chargeback/;
/** Text of a credit that is neither a payment nor a refund: debt relief, a converted limit. */
const OTHER_CREDIT_TEXT = new RegExp(
  `encerramento de divida|limite convertido|${CREDIT_TEXT.source}`,
);

/**
 * Whether a person categorised a card credit as a refund: an expense category it nets against
 * (ADR 0017) or "Reembolsos". An automatic category never says so, and what the bank says the
 * credit is (a payment, a fee, contracted credit, debt relief) beats the person's category. On a
 * row a person typed or imported only the structured fields can say so, never its text: that
 * text is theirs too ("Crédito de compra cancelada").
 */
function chosenAsRefund(signals: PaymentSignals): boolean {
  if (signals.categorySource !== 'USER') return false;
  if (signals.categoryKind !== 'EXPENSE' && signals.categoryKey !== 'refunds') return false;
  const operation = signals.operationType?.toUpperCase() ?? '';
  if (CARD_NOT_PAYMENT_OPERATIONS.has(operation)) return false;
  if (signals.fromBank === false) {
    return (
      !CARD_PAYMENT_OPERATIONS.has(operation) &&
      !CARD_PAYMENT_CATEGORIES.has(fold(signals.providerCategory))
    );
  }
  return !eitherText(signals, OTHER_CREDIT_TEXT) && cardCreditKind(signals) !== 'PAYMENT';
}

/**
 * Whether a credit on a card explicitly gives back something charged: a refund or cashback
 * operation, refund wording without any operation ("Estorno Tarifa Anuidade"), or a refund
 * category a person chose. Contracted credit, late-fee credit ("Crédito de atraso"), debt
 * renegotiation or a converted limit are not: they are neither a payment nor a refund, and stay
 * out of the bill.
 */
export function isChargeReduction(signals: PaymentSignals): boolean {
  const operation = signals.operationType?.toUpperCase() ?? '';
  if (CHARGE_REDUCTION_OPERATIONS.has(operation)) return true;
  if (!operation && eitherText(signals, CHARGE_REDUCTION_TEXT)) return true;
  return chosenAsRefund(signals);
}

/**
 * Whether a credit on a card counts as a bill payment even when no outflow pairs with it: the
 * structured fields say so (operation, "Credit card payment", "Transfer - Internal"). Text alone
 * is not enough here, since an unpaired credit could be anything.
 */
export function isStructuredCardPayment(signals: PaymentSignals): boolean {
  if (vetoesPayment(signals)) return false;
  if (CARD_PAYMENT_OPERATIONS.has(signals.operationType?.toUpperCase() ?? '')) return true;
  return CARD_PAYMENT_CATEGORIES.has(fold(signals.providerCategory));
}

/**
 * Whether a POSTED card credit pays the bill on its own: the bank posts it as a payment, or a
 * person categorised it as one, and nothing explicit says it is a refund, fee or cashback.
 */
export function isConfirmedCardPayment(signals: PaymentSignals): boolean {
  if (vetoesPayment(signals)) return false;
  return isStructuredCardPayment(signals) || chosenAsPayment(signals);
}

/**
 * Whether money leaving a bank account may be a bill payment, read broadly: such a debit never
 * pairs as a transfer between bank accounts, and two of them may be one payment's copies. Pairing
 * with a card credit needs the stricter `isQualifiedBillPaymentDebit`.
 */
export function isBillPaymentOutflow(signals: PaymentSignals): boolean {
  // The bank's bill payment operation says a card bill was paid, even when not which card.
  if (signals.operationType?.toUpperCase() === 'PAGAMENTO_FATURA') return true;
  if (fold(signals.providerCategory) === 'credit card payment') return true;
  if (signals.categoryKey === 'card_payment') return true;
  // "Pagamento de fatura de energia" under Electricity is a utility bill, not a card's.
  if (!isTransferLikeOutflow(signals) && !isLoanOutflow(signals)) return false;
  return BILL_PAYMENT_TEXT.test(fold(signals.descriptionRaw));
}

/**
 * A bank's known bill payment description, matched whole (only the account holder's name may
 * follow), and the provider categories it may come with. "Débito automático fatura de energia"
 * or a description under Electricity is not one.
 */
interface Descriptor {
  text: RegExp;
  categories: readonly string[];
  /** The bank whose text it is, matched against the account's name. */
  bank?: RegExp;
}

const INTER = /\binter\b/;
const NUBANK = /\bnu(bank)?\b|nu pagamentos/;
const C6 = /\bc6\b/;

/** Categories a bank's own bill payment debit comes under. */
const DEBIT_CATEGORIES = ['', 'transfers', EXPLICIT_PAYMENT_CATEGORY];
/** Bill payment debits: Inter (online, automatic debit), Nubank, C6. */
const QUALIFIED_DEBITS: readonly Descriptor[] = [
  {
    text: /^pagamento efetuado - (pagamento fatura|fatura cartao inter)( - [a-z .']+)?$/,
    categories: DEBIT_CATEGORIES,
    bank: INTER,
  },
  {
    text: /^debito automatico fatura - debito automatico fatura( cartao inter)?$/,
    categories: DEBIT_CATEGORIES,
    bank: INTER,
  },
  { text: /^pagamento de fatura$/, categories: DEBIT_CATEGORIES, bank: NUBANK },
  { text: /^pgto fat cartao c6$/, categories: DEBIT_CATEGORIES, bank: C6 },
  // C6's own bill payment, tagged as a loan: only this bare text.
  { text: /^c6 bank$/, categories: ['loans'], bank: C6 },
];
/** Card payment credits: Inter (automatic debit, online), Nubank and C6, C6. */
const QUALIFIED_CREDITS: readonly Descriptor[] = [
  { text: /^pagto debito automatico$/, categories: ['', 'transfers'] },
  { text: /^pagamento on line$/, categories: ['', 'shopping'] },
  { text: /^pagamento recebido$/, categories: ['', 'transfers'] },
  { text: /^inclusao de pagamento( ciclo corrente)?$/, categories: ['', 'transfers'] },
];

const describedAs = (signals: PaymentSignals, descriptors: readonly Descriptor[]) => {
  const text = fold(signals.descriptionRaw);
  const category = fold(signals.providerCategory);
  const account = fold(signals.accountName);
  return descriptors.some(
    (descriptor) =>
      descriptor.categories.includes(category) &&
      descriptor.text.test(text) &&
      (!descriptor.bank || descriptor.bank.test(account)),
  );
};

/**
 * Whether a debit is strong evidence of paying its own bank login's card: a person's
 * card_payment category, or a bank's known bill payment description on an account named after
 * that bank (under no operation or the bill payment one; an account name without it never is). The operation
 * and the "Credit card payment" category alone only say that some card bill was paid, perhaps
 * another issuer's by boleto or Pix, so they never are. Any other operation the provider reports
 * vetoes the text, and free text that only mentions a "fatura" never is.
 */
export function isQualifiedBillPaymentDebit(signals: PaymentSignals): boolean {
  if (chosenAsPayment(signals)) return true;
  const operation = signals.operationType?.toUpperCase() ?? '';
  if (operation && operation !== 'PAGAMENTO_FATURA') return false;
  return describedAs(signals, QUALIFIED_DEBITS);
}

/**
 * Whether a credit on a card is strong evidence of a bill payment: the payment operation, the
 * provider's payment categories, a person's card_payment category, or a bank's known payment
 * description. Refunds, fees and anything ambiguous never are, and any other operation the
 * provider reports vetoes the text.
 */
export function isQualifiedCardPaymentCredit(signals: PaymentSignals): boolean {
  if (vetoesPayment(signals)) return false;
  const operation = signals.operationType?.toUpperCase() ?? '';
  if (CARD_PAYMENT_OPERATIONS.has(operation)) return true;
  if (CARD_PAYMENT_CATEGORIES.has(fold(signals.providerCategory))) return true;
  if (chosenAsPayment(signals)) return true;
  if (operation) return false;
  return describedAs(signals, QUALIFIED_CREDITS);
}

/**
 * Whether a read that carries only one of a credit's two descriptions (raw or cleaned) corrects
 * it into a payment, so the omitted one is out of date: the text has no refund or credit wording,
 * and either the read newly reports a payment operation, or the bank changed this same text to a
 * known card payment description. Text that was already there, or whose earlier value is not
 * known, is no correction.
 */
export function isCardPaymentCorrection(read: {
  text: string;
  previousText: string | null;
  operationType: string | null;
  previousOperationType: string | null;
}): boolean {
  if (NOT_PAYMENT_TEXT.test(fold(read.text))) return false;
  const pays = (operation: string | null) =>
    CARD_PAYMENT_OPERATIONS.has(operation?.toUpperCase() ?? '');
  if (pays(read.operationType) && !pays(read.previousOperationType)) return true;
  return (
    read.previousText !== null &&
    fold(read.previousText) !== fold(read.text) &&
    describedAs({ descriptionRaw: read.text }, QUALIFIED_CREDITS)
  );
}

/**
 * Whether a description has wording the payment and refund checks read: refund, credit or
 * payment words, or a bank's known bill payment text. Text without any ("Compra a vista") is no
 * evidence either way.
 */
export function hasCardPaymentWording(text: string): boolean {
  const folded = fold(text);
  if (NOT_PAYMENT_TEXT.test(folded) || OTHER_CREDIT_TEXT.test(folded)) return true;
  if (CARD_PAYMENT_TEXT.test(folded) || BILL_PAYMENT_TEXT.test(folded)) return true;
  return [...QUALIFIED_DEBITS, ...QUALIFIED_CREDITS].some((descriptor) =>
    descriptor.text.test(folded),
  );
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
