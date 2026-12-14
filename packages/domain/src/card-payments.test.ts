import { describe, expect, it } from 'vitest';

import {
  cardCreditKind,
  hasCardPaymentWording,
  isBillPaymentOutflow,
  isCardPaymentCorrection,
  isChargeReduction,
  isCardPaymentPair,
  isConfirmedCardPayment,
  isQualifiedBillPaymentDebit,
  isQualifiedCardPaymentCredit,
  isStructuredCardPayment,
  matchTransfers,
  type PaymentSignals,
  type TransferCandidate,
} from './index.js';

/**
 * How each bank's bill payments and card credits look through Pluggy (MeuPluggy, Open Finance),
 * with invented names, dates and amounts. "out" = the outflow from the bank
 * account, "card" = the credit on the card, "noise" = credits on the card that are not payments.
 */
const banks = {
  inter: {
    out: [
      {
        descriptionRaw: 'Pagamento efetuado - Pagamento Fatura - TITULAR',
        providerCategory: 'Transfers',
      },
      { descriptionRaw: 'Pagamento efetuado - Fatura cartão Inter', providerCategory: 'Transfers' },
      {
        descriptionRaw: 'Débito automático fatura - Débito Automático Fatura',
        providerCategory: 'Transfers',
      },
    ],
    card: [
      { descriptionRaw: 'PAGTO DEBITO AUTOMATICO', providerCategory: 'Transfer - Internal' },
      { descriptionRaw: 'DEB AUT PARCIAL', providerCategory: 'Transfer - Internal' },
      // Inter tags the online payment as shopping: only the text says it is a payment.
      { descriptionRaw: 'PAGAMENTO ON LINE', providerCategory: 'Shopping' },
    ],
    noise: [],
  },
  c6: {
    out: [{ descriptionRaw: 'Pgto Fat Cartao C6', providerCategory: 'Credit card payment' }],
    card: [
      { descriptionRaw: 'Pagamento recebido', providerCategory: 'Credit card payment' },
      { descriptionRaw: 'Inclusao de Pagamento Ciclo Corrente', providerCategory: 'Transfers' },
    ],
    noise: [
      {
        descriptionRaw: 'Estorno Tarifa Anuidade Diferenciada',
        providerCategory: 'Credit card fees',
      },
      { descriptionRaw: 'Refund', providerCategory: 'Transfers' },
    ],
  },
  nubank: {
    out: [{ descriptionRaw: 'Pagamento de fatura', providerCategory: 'Transfers' }],
    card: [{ descriptionRaw: 'Pagamento recebido', providerCategory: 'Credit card payment' }],
    noise: [
      { descriptionRaw: 'Encerramento de dívida', providerCategory: 'Transfers' },
      { descriptionRaw: 'Crédito de atraso', providerCategory: 'Bank fees' },
      { descriptionRaw: 'Estorno de Uber - NuPay', providerCategory: 'Transfers' },
      {
        descriptionRaw: 'Crédito de confiança de ACADEMIA',
        providerCategory: 'Gyms and fitness centers',
      },
    ],
  },
  bb: {
    // Paying another bank's card with the bill's boleto.
    out: [{ descriptionRaw: 'Pagamento de Boleto', providerCategory: 'Credit card payment' }],
    card: [],
    noise: [],
  },
  pluggy: {
    // Open Finance connectors that report the operation.
    out: [],
    card: [{ descriptionRaw: 'Pagamento', operationType: 'PAGAMENTO_FATURA' }],
    noise: [
      { descriptionRaw: 'Pagamento estornado', operationType: 'ESTORNO' },
      { descriptionRaw: 'Cashback', operationType: 'CASHBACK' },
      { descriptionRaw: 'PAGAMENTO TARIFA', operationType: 'TARIFA' },
    ],
  },
} satisfies Record<string, Record<'out' | 'card' | 'noise', PaymentSignals[]>>;

/** Outflows that are not bill payments, from the same banks. */
const notBillPayments: PaymentSignals[] = [
  { descriptionRaw: 'Pix enviado TITULAR', providerCategory: 'Same person transfer' },
  { descriptionRaw: 'Dinheiro retirado', providerCategory: 'Same person transfer - CASH' },
  { descriptionRaw: 'Pagamento de Boleto', providerCategory: 'Electricity' },
  { descriptionRaw: 'Transferência Pix enviada LOJA', providerCategory: 'Housing' },
  { descriptionRaw: 'C6 BANK', providerCategory: 'Loans' },
  { descriptionRaw: 'Pagamento de fatura de energia', providerCategory: 'Electricity' },
];

describe('card payment signals per bank', () => {
  for (const [bank, shapes] of Object.entries(banks)) {
    it(`${bank}: tells bill payments from other money`, () => {
      for (const out of shapes.out)
        expect(isBillPaymentOutflow(out), out.descriptionRaw ?? undefined).toBe(true);
      for (const card of shapes.card) {
        expect(isQualifiedCardPaymentCredit(card), card.descriptionRaw ?? undefined).toBe(true);
      }
      for (const noise of shapes.noise) {
        expect(isQualifiedCardPaymentCredit(noise), noise.descriptionRaw ?? undefined).toBe(false);
        expect(isStructuredCardPayment(noise), noise.descriptionRaw ?? undefined).toBe(false);
      }
    });
  }

  it('leaves transfers, boletos of bills and spending out of bill payments', () => {
    for (const out of notBillPayments) {
      expect(isBillPaymentOutflow(out), out.descriptionRaw ?? undefined).toBe(false);
    }
  });

  it('counts an unpaired card credit only on structured fields', () => {
    expect(isStructuredCardPayment(banks.inter.card[0] ?? {})).toBe(true);
    expect(isStructuredCardPayment(banks.nubank.card[0] ?? {})).toBe(true);
    expect(isStructuredCardPayment(banks.pluggy.card[0] ?? {})).toBe(true);
    // Text alone ("PAGAMENTO ON LINE" under Shopping) pairs, but does not count unpaired.
    expect(isStructuredCardPayment(banks.inter.card[2] ?? {})).toBe(false);
    expect(isStructuredCardPayment({ descriptionRaw: 'Compra', providerCategory: null })).toBe(
      false,
    );
  });

  it('lets a refund veto beat any category, even one a person chose', () => {
    const credit = {
      descriptionRaw: 'Crédito de pagamento de fatura',
      providerCategory: 'Credit card payment',
    };
    // When in doubt, unconfirmed: refund-like text vetoes the payment category.
    expect(isQualifiedCardPaymentCredit(credit)).toBe(false);
    expect(isStructuredCardPayment(credit)).toBe(false);
    expect(isConfirmedCardPayment(credit)).toBe(false);
    const chosen = { categoryKey: 'card_payment', categorySource: 'USER' };
    const refunds: PaymentSignals[] = [
      { descriptionRaw: 'PAGAMENTO', operationType: 'ESTORNO', ...chosen },
      { descriptionRaw: 'ESTORNO COMPRA', providerCategory: 'Credit card payment', ...chosen },
      { descriptionRaw: 'Anuidade', providerCategory: 'Credit card fees', ...chosen },
      { descriptionRaw: 'Cashback', operationType: 'CASHBACK', ...chosen },
    ];
    for (const refund of refunds) {
      expect(isConfirmedCardPayment(refund), refund.descriptionRaw ?? undefined).toBe(false);
      expect(isQualifiedCardPaymentCredit(refund), refund.descriptionRaw ?? undefined).toBe(false);
    }
    expect(isConfirmedCardPayment({ descriptionRaw: 'Crédito', ...chosen })).toBe(true);
    expect(
      isConfirmedCardPayment({
        descriptionRaw: 'Pagamento recebido',
        providerCategory: 'Credit card payment',
      }),
    ).toBe(true);
  });

  it('tells a bare C6 bill payment from a loan installment, quickly on any text', () => {
    expect(
      isQualifiedBillPaymentDebit({
        descriptionRaw: 'C6 BANK',
        providerCategory: 'Loans',
        accountName: 'C6 Bank',
      }),
    ).toBe(true);
    expect(
      isQualifiedBillPaymentDebit({
        descriptionRaw: 'C6 BANK 03/12',
        providerCategory: 'Loans',
        accountName: 'C6 Bank',
      }),
    ).toBe(false);
    const started = Date.now();
    isQualifiedBillPaymentDebit({ descriptionRaw: '9'.repeat(50_000), providerCategory: 'Loans' });
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('never takes a converted limit for a payment', () => {
    const converted = {
      descriptionRaw: 'Limite convertido em saldo na sua conta do Nu',
      providerCategory: 'Non-recurring income',
    };
    expect(isQualifiedCardPaymentCredit(converted)).toBe(false);
    expect(isBillPaymentOutflow(converted)).toBe(false);
  });
});

let seq = 0;
function row(
  accountId: string,
  date: string,
  amountCents: number,
  signals: PaymentSignals,
  extra: Partial<TransferCandidate> = {},
): TransferCandidate {
  seq += 1;
  return {
    id: `r${String(seq).padStart(3, '0')}`,
    accountId,
    accountType: accountId.startsWith('card') ? 'CREDIT_CARD' : 'CHECKING',
    connectionId: accountId.split('-')[1] ?? null,
    // The account's name: in these fixtures, its login's bank ("inter1" and "inter2" are two
    // Inter logins).
    accountName: /^(inter|nu|c6|mp|bb)/.exec(accountId.split('-')[1] ?? '')?.[1] ?? null,
    date,
    amountCents,
    ...signals,
    ...extra,
  };
}

const [interOut, , interAutoDebit] = banks.inter.out;
const [interAuto, interPartial, interOnline] = banks.inter.card;
const pixOut = { descriptionRaw: 'Pix enviado TITULAR', providerCategory: 'Same person transfer' };
const pixIn = { descriptionRaw: 'Pix recebido - TITULAR', providerCategory: 'Transfers' };

describe('matchTransfers: card bill payments on strong evidence only', () => {
  const c6Bank = { descriptionRaw: 'C6 BANK', providerCategory: 'Loans' };

  it('inter: pairs the bill payment with its card credit, not the savings box redemption', () => {
    // The bug: money from a savings box (two legs on Mercado Pago) went by Pix to Inter, which
    // paid the bill; the card side arrived a day later.
    const fatura = row('checking-inter', '2015-12-07', -120_000, interOut ?? {});
    const pixFromMp = row('checking-mp', '2015-12-07', -120_000, pixOut);
    const pixAtInter = row('checking-inter', '2015-12-07', 120_000, pixIn);
    const boxOut = row('checking-mp', '2015-12-07', -120_000, {
      descriptionRaw: 'Dinheiro retirado',
      providerCategory: 'Same person transfer - CASH',
    });
    const boxIn = row('checking-mp', '2015-12-07', 120_000, {
      descriptionRaw: 'Dinheiro retirado Cofrinho reserva',
      providerCategory: 'Same person transfer',
    });
    expect(matchTransfers([fatura, pixFromMp, pixAtInter, boxOut, boxIn])).toEqual([
      [pixFromMp.id, pixAtInter.id],
    ]);
    const card = row('card-inter', '2015-12-08', 120_000, interAuto ?? {});
    // Only the same-login bill payment pays it; the Mercado Pago legs never do.
    expect(matchTransfers([fatura, boxOut, boxIn, card])).toEqual([[fatura.id, card.id]]);
    expect(matchTransfers([boxOut, card])).toEqual([]);
  });

  it('inter: pays on the due date, partially and online', () => {
    const due = row('checking-inter', '2015-11-09', -70_000, interAutoDebit ?? {});
    const dueCard = row('card-inter', '2015-11-09', 70_000, interAuto ?? {});
    const partial = row('checking-inter', '2015-08-07', -1_000, interOut ?? {});
    const partialCard = row('card-inter', '2015-08-07', 1_000, interPartial ?? {});
    const online = row('checking-inter', '2015-08-07', -180_000, interOut ?? {});
    const onlineCard = row('card-inter', '2015-08-07', 180_000, interOnline ?? {});
    expect(matchTransfers([due, dueCard, partial, partialCard, online, onlineCard])).toEqual(
      expect.arrayContaining([
        [due.id, dueCard.id],
        [partial.id, partialCard.id],
        [online.id, onlineCard.id],
      ]),
    );
  });

  it('c6 and nubank: pair the payment from their own bank login', () => {
    const c6Out = row('checking-c6', '2015-11-05', -500_000, c6Bank);
    const c6Card = row('card-c6', '2015-11-05', 500_000, banks.c6.card[1] ?? {});
    const nuOut = row('checking-nu', '2015-11-14', -150_000, banks.nubank.out[0] ?? {});
    const nuCard = row('card-nu', '2015-11-14', 150_000, banks.nubank.card[0] ?? {});
    expect(matchTransfers([c6Out, c6Card, nuOut, nuCard])).toEqual(
      expect.arrayContaining([
        [c6Out.id, c6Card.id],
        [nuOut.id, nuCard.id],
      ]),
    );
  });

  it('never pairs a card credit with money from another bank login, whatever its kind', () => {
    const card = row('card-nu', '2015-12-07', 30_000, banks.nubank.card[0] ?? {});
    const cases = [
      row('checking-bb', '2015-12-07', -30_000, banks.bb.out[0] ?? {}),
      row('checking-a', '2015-12-07', -30_000, {
        descriptionRaw: 'Pix pagamento de fatura',
        providerCategory: 'Credit card payment',
        operationType: 'PIX',
      }),
      row('checking-a', '2015-12-07', -30_000, {
        descriptionRaw: 'Pagamento de Boleto',
        providerCategory: 'Credit card payment',
        operationType: 'BOLETO',
      }),
      row('checking-mp', '2015-12-07', -30_000, pixOut),
    ];
    for (const debit of cases) {
      expect(matchTransfers([debit, card]), debit.descriptionRaw ?? undefined).toEqual([]);
    }
  });

  it('never pairs an untagged debit, spending or a loan installment, even from the same login', () => {
    const card = row('card-c6', '2015-12-07', 10_000, banks.c6.card[0] ?? {});
    const cases = [
      row('checking-c6', '2015-12-07', -10_000, {
        descriptionRaw: 'Pix enviado',
        providerCategory: 'Transfer - PIX',
      }),
      row('checking-c6', '2015-12-07', -10_000, {
        descriptionRaw: 'SUPERMERCADO',
        providerCategory: 'Groceries',
      }),
      row('checking-c6', '2015-12-07', -10_000, {
        descriptionRaw: 'PARCELA EMPRESTIMO 03/12',
        providerCategory: 'Loans',
      }),
    ];
    for (const debit of cases) {
      expect(matchTransfers([debit, card]), debit.descriptionRaw ?? undefined).toEqual([]);
    }
  });

  it('never pairs refunds, debt renegotiation credits or manual rows without a login', () => {
    const out = row('checking-c6', '2014-12-23', -9_000, c6Bank);
    expect(
      matchTransfers([out, row('card-c6', '2014-12-23', 9_000, banks.c6.noise[0] ?? {})]),
    ).toEqual([]);
    const nuOut = row('checking-nu', '2015-05-09', -40_000, banks.nubank.out[0] ?? {});
    const closing = row('card-nu', '2015-05-09', 40_000, banks.nubank.noise[0] ?? {});
    expect(matchTransfers([nuOut, closing])).toEqual([]);
    const manualOut = row('checking-x', '2015-11-10', -150_000, interOut ?? {}, {
      connectionId: null,
    });
    const manualCard = row('card-x', '2015-11-13', 150_000, interAuto ?? {}, {
      connectionId: null,
    });
    expect(matchTransfers([manualOut, manualCard])).toEqual([]);
  });

  it('gives two cards of two logins with the same amount their own payment', () => {
    const out1 = row('checking-inter1', '2015-12-07', -25_000, interOut ?? {});
    const out2 = row('checking-inter2', '2015-12-07', -25_000, interOut ?? {});
    const card2 = row('card-inter2', '2015-12-08', 25_000, interAuto ?? {});
    const card1 = row('card-inter1', '2015-12-08', 25_000, interAuto ?? {});
    expect(matchTransfers([out1, out2, card2, card1])).toEqual(
      expect.arrayContaining([
        [out1.id, card1.id],
        [out2.id, card2.id],
      ]),
    );
  });

  it('pairs every payment when the closest pair would block another', () => {
    const early = row('checking-inter', '2015-12-01', -10_000, interOut ?? {});
    const late = row('checking-inter', '2015-12-05', -10_000, interOut ?? {});
    const first = row('card-inter', '2015-12-05', 10_000, interAuto ?? {});
    const second = row('card-inter', '2015-12-10', 10_000, interAuto ?? {});
    const pairs = matchTransfers([early, late, first, second]);
    expect(pairs).toEqual(
      expect.arrayContaining([
        [early.id, first.id],
        [late.id, second.id],
      ]),
    );
    expect(pairs).toHaveLength(2);
  });

  it('pairs a PENDING/POSTED copy of one card payment once', () => {
    const bill = row('checking-inter', '2015-12-07', -20_000, interOut ?? {});
    const pending = row('card-inter', '2015-12-07', 20_000, interAuto ?? {}, {
      status: 'PENDING',
      providerId: 'pid-1',
    });
    const posted = row('card-inter', '2015-12-08', 20_000, interAuto ?? {}, {
      status: 'POSTED',
      providerId: 'pid-1',
    });
    expect(matchTransfers([bill, pending, posted])).toEqual([[bill.id, posted.id]]);
    // The PENDING copy already paired in an earlier sync: the POSTED copy is that payment.
    expect(
      matchTransfers([bill, posted], {
        pairedIdentities: [{ accountId: 'card-inter', providerId: 'pid-1' }],
      }),
    ).toEqual([]);
  });

  it('takes a credit for a copy only by a shared institution id, and keeps a shown copy', () => {
    const first = row('card-inter', '2015-12-01', 10_000, interAuto ?? {}, {
      status: 'PENDING',
      providerId: 'a',
    });
    const second = row('card-inter', '2015-12-06', 10_000, interAuto ?? {}, {
      status: 'PENDING',
      providerId: 'b',
    });
    const debit = row('checking-inter', '2015-12-06', -10_000, interOut ?? {});
    const paired = (providerId: string) => ({ accountId: 'card-inter', providerId });
    expect(
      matchTransfers([first, second, debit], {
        pairedIdentities: [paired('a'), paired('b')],
      }),
    ).toEqual([]);
    const shown = row('card-inter', '2015-12-06', 10_000, interAuto ?? {}, {
      status: 'PENDING',
      userShown: true,
      providerId: 'c',
    });
    expect(matchTransfers([shown, debit], { pairedIdentities: [paired('c')] })).toEqual([
      [debit.id, shown.id],
    ]);
  });

  it('never takes a distinct payment of the same amount for a copy', () => {
    // Two payments a few days apart, each with its own institution id.
    const first = row('card-inter', '2015-12-04', 10_000, interAuto ?? {}, {
      status: 'POSTED',
      providerId: 'pid-1',
    });
    const second = row('card-inter', '2015-12-08', 10_000, interAuto ?? {}, {
      status: 'PENDING',
      providerId: 'pid-2',
    });
    const debit = row('checking-inter', '2015-12-08', -10_000, interOut ?? {});
    expect(matchTransfers([first, second, debit])).toEqual([[debit.id, second.id]]);
    expect(
      matchTransfers([second, debit], {
        pairedIdentities: [{ accountId: 'card-inter', providerId: 'pid-1' }],
      }),
    ).toEqual([[debit.id, second.id]]);
  });

  it('pays with the settled copy of a debit, never an unrelated one', () => {
    const scheduled = row('checking-inter', '2015-12-06', -10_000, interOut ?? {}, {
      status: 'PENDING',
      providerId: 'pid-debit',
    });
    const settled = row('checking-inter', '2015-12-08', -10_000, interOut ?? {}, {
      status: 'POSTED',
      providerId: 'pid-debit',
    });
    const card = row('card-inter', '2015-12-06', 10_000, interAuto ?? {});
    expect(matchTransfers([scheduled, settled, card])).toEqual([[settled.id, card.id]]);
    // Inter: the bill debit is PENDING for a day and has no settled copy yet.
    expect(matchTransfers([scheduled, card])).toEqual([[scheduled.id, card.id]]);
    const groceries = row(
      'checking-inter',
      '2015-12-05',
      -10_000,
      { descriptionRaw: 'SUPERMERCADO', providerCategory: 'Groceries' },
      { status: 'POSTED' },
    );
    expect(matchTransfers([groceries, scheduled, card])).toEqual([[scheduled.id, card.id]]);
    // Without a shared institution id, two debits are two payments: no copy is assumed.
    const other = { ...settled, providerId: 'pid-other' };
    expect(matchTransfers([scheduled, other, card])).toEqual([[scheduled.id, card.id]]);
  });

  it('an old matching category never turns a refund into a payment', () => {
    const legacy = {
      descriptionRaw: 'ESTORNO COMPRA',
      providerCategory: 'Credit card fees',
      categoryKey: 'card_payment',
      categorySource: 'RULE',
    };
    expect(isQualifiedCardPaymentCredit(legacy)).toBe(false);
    expect(cardCreditKind(legacy)).toBe('NOT_PAYMENT');
    // A refund stays a refund even when a person tags it as a payment.
    expect(isQualifiedCardPaymentCredit({ ...legacy, categorySource: 'USER' })).toBe(false);
    // Read broadly, an old match's tag still keeps a credit from passing for a refund.
    const tagged = {
      descriptionRaw: 'CREDITO',
      categoryKey: 'card_payment',
      categorySource: 'RULE',
    };
    expect(cardCreditKind(tagged)).toBe('PAYMENT');
    expect(isQualifiedCardPaymentCredit(tagged)).toBe(false);
  });

  it('never pairs money dated after today', () => {
    const debit = row('checking-inter', '2015-12-09', -10_000, interOut ?? {}, {
      status: 'PENDING',
    });
    const credit = row('card-inter', '2015-12-09', 10_000, interAuto ?? {});
    expect(matchTransfers([debit, credit], { today: '2015-12-08' })).toEqual([]);
    expect(matchTransfers([debit, credit], { today: '2015-12-09' })).toEqual([
      [debit.id, credit.id],
    ]);
  });

  it('keeps a real transfer of the same amount a transfer', () => {
    const transfer = row('checking-mp', '2015-12-07', -25_000, pixOut);
    const arrives = row('checking-inter2', '2015-12-07', 25_000, pixIn);
    const bill = row('checking-inter2', '2015-12-07', -25_000, interOut ?? {});
    const card = row('card-inter2', '2015-12-07', 25_000, interAuto ?? {});
    expect(matchTransfers([transfer, arrives, bill, card])).toEqual(
      expect.arrayContaining([
        [bill.id, card.id],
        [transfer.id, arrives.id],
      ]),
    );
  });

  it('never pairs a converted limit or other card outflows', () => {
    const converted = row('card-nu', '2015-09-08', -30_000, {
      descriptionRaw: 'Limite convertido em saldo na sua conta do Nu',
      providerCategory: 'Non-recurring income',
    });
    const credited = row('checking-nu', '2015-09-08', 30_000, {
      descriptionRaw: 'Transferência recebida',
      providerCategory: 'Transfers',
    });
    expect(matchTransfers([converted, credited])).toEqual([]);
  });
});

describe('strong evidence: both legs carry a qualified bill payment descriptor', () => {
  it('knows each bank bill payment debit, and nothing that only mentions a fatura', () => {
    // A boleto under "Credit card payment" (BB) does not say which card it paid.
    const { bb, ...own } = banks;
    const names: Record<string, string> = {
      inter: 'Banco Inter',
      c6: 'C6 Bank',
      nubank: 'Nubank',
      pluggy: '',
    };
    for (const [bank, shapes] of Object.entries(own)) {
      for (const out of shapes.out) {
        const signals = { ...out, accountName: names[bank] };
        expect(isQualifiedBillPaymentDebit(signals), out.descriptionRaw ?? undefined).toBe(true);
      }
    }
    expect(
      isQualifiedBillPaymentDebit({
        descriptionRaw: 'C6 BANK',
        providerCategory: 'Loans',
        accountName: 'C6 Bank',
      }),
    ).toBe(true);
    expect(
      isQualifiedBillPaymentDebit({
        operationType: 'PAGAMENTO_FATURA',
        descriptionRaw: 'Pagamento de fatura',
        accountName: 'Nubank',
      }),
    ).toBe(true);
    const weak: PaymentSignals[] = [
      ...bb.out,
      // The operation alone says some bill was paid, not which.
      { operationType: 'PAGAMENTO_FATURA', descriptionRaw: 'X' },
      { descriptionRaw: 'Pagamento de fatura de energia', providerCategory: null },
      { descriptionRaw: 'Pagamento de fatura de energia', providerCategory: 'Transfers' },
      { descriptionRaw: 'Pix pagamento fatura', providerCategory: 'Transfers' },
      { descriptionRaw: 'fatura', providerCategory: null },
      { descriptionRaw: 'C6 BANK EMPRESTIMO', providerCategory: 'Loans' },
      { descriptionRaw: 'C6 BANK', providerCategory: 'Transfers' },
      // A card_payment an old match set is not evidence; a person's choice is.
      { descriptionRaw: 'Pix enviado', categoryKey: 'card_payment', categorySource: 'RULE' },
      ...notBillPayments.filter((out) => out.descriptionRaw !== 'C6 BANK'),
    ];
    for (const out of weak) {
      expect(isQualifiedBillPaymentDebit(out), out.descriptionRaw ?? undefined).toBe(false);
    }
    expect(
      isQualifiedBillPaymentDebit({
        descriptionRaw: 'Pix enviado',
        categoryKey: 'card_payment',
        categorySource: 'USER',
      }),
    ).toBe(true);
  });

  it('knows each bank card payment credit, and leaves ambiguous credits out', () => {
    for (const shapes of Object.values(banks)) {
      for (const credit of shapes.card) {
        expect(isQualifiedCardPaymentCredit(credit), credit.descriptionRaw ?? undefined).toBe(true);
      }
      for (const noise of shapes.noise) {
        expect(isQualifiedCardPaymentCredit(noise), noise.descriptionRaw ?? undefined).toBe(false);
      }
    }
    const weak: PaymentSignals[] = [
      { descriptionRaw: 'AJUSTE', providerCategory: null },
      { descriptionRaw: 'Pagamento', providerCategory: null },
      { descriptionRaw: 'Credito', categoryKey: 'card_payment', categorySource: 'RULE' },
      { descriptionRaw: 'PAGAMENTO ON LINE', operationType: 'ESTORNO' },
    ];
    for (const credit of weak) {
      expect(isQualifiedCardPaymentCredit(credit), credit.descriptionRaw ?? undefined).toBe(false);
    }
  });

  it('checks a pair on both legs: kinds, amounts, window, login, dates and settlement', () => {
    const debit = row('checking-inter', '2015-12-07', -10_000, interOut ?? {});
    const credit = row('card-inter', '2015-12-08', 10_000, interAuto ?? {}, { status: 'PENDING' });
    const today = '2015-12-09';
    expect(isCardPaymentPair(debit, credit, { today })).toBe(true);
    const broken: [TransferCandidate, TransferCandidate][] = [
      [{ ...debit, amountCents: -9_999 }, credit],
      [{ ...debit, connectionId: 'other' }, credit],
      [{ ...debit, date: '2015-12-01' }, credit],
      [{ ...debit, accountType: 'CREDIT_CARD' }, credit],
      [{ ...debit, descriptionRaw: 'SUPERMERCADO', providerCategory: 'Groceries' }, credit],
      [debit, { ...credit, descriptionRaw: 'AJUSTE', providerCategory: null }],
      [debit, { ...credit, date: '2015-12-10' }],
      // Neither leg settled: no proof the money left the account.
      [{ ...debit, status: 'PENDING' }, credit],
    ];
    for (const [out, card] of broken) {
      expect(isCardPaymentPair(out, card, { today })).toBe(false);
    }
  });

  it('never pairs an uncategorised utility boleto with an unknown card adjustment', () => {
    const utility = row('checking-inter', '2015-12-07', -10_000, {
      descriptionRaw: 'Pagamento de fatura de energia',
      providerCategory: null,
    });
    const adjustment = row(
      'card-inter',
      '2015-12-07',
      10_000,
      { descriptionRaw: 'AJUSTE', providerCategory: null },
      { status: 'PENDING' },
    );
    expect(matchTransfers([utility, adjustment])).toEqual([]);
  });

  it('gives the debit to the genuine payment, not a closer unknown credit', () => {
    const debit = row('checking-inter', '2015-12-07', -10_000, interOut ?? {});
    const unknown = row('card-inter', '2015-12-07', 10_000, {
      descriptionRaw: 'CREDITO',
      providerCategory: null,
    });
    const payment = row('card-inter', '2015-12-08', 10_000, interAuto ?? {});
    expect(matchTransfers([debit, unknown, payment])).toEqual([[debit.id, payment.id]]);
  });

  it('never pairs two PENDING legs', () => {
    const debit = row('checking-inter', '2015-12-07', -10_000, interOut ?? {}, {
      status: 'PENDING',
    });
    const credit = row('card-inter', '2015-12-07', 10_000, interAuto ?? {}, { status: 'PENDING' });
    expect(matchTransfers([debit, credit])).toEqual([]);
    expect(matchTransfers([{ ...debit, status: 'POSTED' }, credit])).toEqual([
      [debit.id, credit.id],
    ]);
  });
});

describe('strong evidence: ambiguous destinations and bounded descriptors', () => {
  it('never pairs when the login has more than one card', () => {
    const debit = row('checking-inter', '2015-12-07', -10_000, interOut ?? {});
    const gold = row('card-inter', '2015-12-07', 10_000, interAuto ?? {}, { status: 'PENDING' });
    expect(matchTransfers([debit, gold])).toEqual([[debit.id, gold.id]]);
    expect(matchTransfers([debit, gold], { ambiguousLogins: new Set(['inter']) })).toEqual([]);
    expect(isCardPaymentPair(debit, gold, { ambiguousLogins: new Set(['inter']) })).toBe(false);
  });

  it('never lets a bank description override an explicit operation or category', () => {
    const utility = {
      descriptionRaw: 'Débito automático fatura de energia',
      operationType: 'BOLETO',
      providerCategory: 'Electricity',
    };
    const debits: PaymentSignals[] = [
      utility,
      { descriptionRaw: 'Débito automático fatura de energia', providerCategory: 'Transfers' },
      { descriptionRaw: 'Débito automático fatura de energia', providerCategory: null },
      { ...(interOut ?? {}), operationType: 'PIX' },
      { ...(interOut ?? {}), providerCategory: 'Electricity' },
      {
        descriptionRaw: 'Pagamento efetuado - Pagamento Fatura de energia',
        providerCategory: 'Transfers',
      },
      { descriptionRaw: 'Pgto Fat Cartao C6 energia', providerCategory: 'Transfers' },
    ];
    for (const debit of debits) {
      expect(isQualifiedBillPaymentDebit(debit), JSON.stringify(debit)).toBe(false);
    }
    const credits: PaymentSignals[] = [
      { descriptionRaw: 'Pagamento recebido', operationType: 'PIX' },
      { descriptionRaw: 'PAGAMENTO ON LINE', providerCategory: 'Groceries' },
      { descriptionRaw: 'Inclusao de Pagamento Ciclo Corrente', providerCategory: 'Shopping' },
      { descriptionRaw: 'Inclusao de Pagamento de seguro', providerCategory: 'Transfers' },
    ];
    for (const credit of credits) {
      expect(isQualifiedCardPaymentCredit(credit), JSON.stringify(credit)).toBe(false);
    }
    const out = row('checking-c6', '2015-12-07', -10_000, utility);
    const card = row('card-c6', '2015-12-07', 10_000, banks.c6.card[1] ?? {}, {
      status: 'PENDING',
    });
    expect(matchTransfers([out, card])).toEqual([]);
  });
});

describe('a debit names the card it paid only by its bank descriptor', () => {
  it('never pairs a boleto that names another issuer, whatever its category', () => {
    // An Inter checking boleto paying a Nubank bill, and an unrelated Inter PENDING payment credit.
    const boleto = {
      descriptionRaw: 'Pagamento de boleto da fatura Nubank',
      operationType: 'BOLETO',
      providerCategory: 'Credit card payment',
    };
    expect(isQualifiedBillPaymentDebit(boleto)).toBe(false);
    // "Credit card payment" alone says some card bill was paid, not which.
    expect(isQualifiedBillPaymentDebit({ ...boleto, operationType: null })).toBe(false);
    expect(isQualifiedBillPaymentDebit({ ...boleto, operationType: 'PAGAMENTO_FATURA' })).toBe(
      false,
    );
    const out = row('checking-inter', '2015-12-03', -10_000, boleto);
    const credit = row('card-inter', '2015-12-03', 10_000, interAuto ?? {}, { status: 'PENDING' });
    expect(matchTransfers([out, credit])).toEqual([]);
    // The bank's own descriptor under that category still qualifies.
    expect(
      isQualifiedBillPaymentDebit({
        ...(interOut ?? {}),
        providerCategory: 'Credit card payment',
        accountName: 'Banco Inter',
      }),
    ).toBe(true);
  });
});

describe('a bank descriptor counts only on that bank (round 11)', () => {
  it('never pairs a C6 bill payment text on an Inter login', () => {
    const c6Text = {
      descriptionRaw: 'Pgto Fat Cartao C6',
      providerCategory: 'Credit card payment',
    };
    expect(isQualifiedBillPaymentDebit({ ...c6Text, accountName: 'Banco Inter' })).toBe(false);
    expect(isQualifiedBillPaymentDebit({ ...c6Text, accountName: 'C6 Bank' })).toBe(true);
    // An account name without a bank says nothing about which bank's card it paid.
    expect(isQualifiedBillPaymentDebit({ ...c6Text, accountName: null })).toBe(false);
    expect(isQualifiedBillPaymentDebit({ ...c6Text, accountName: 'Conta' })).toBe(false);
    // MeuPluggy names every institution "MeuPluggy": the account name carries the bank.
    expect(isQualifiedBillPaymentDebit({ ...c6Text, accountName: 'BANCO INTER TITULAR' })).toBe(
      false,
    );
    expect(
      isQualifiedBillPaymentDebit({
        descriptionRaw: 'Pagamento efetuado - Pagamento Fatura - TITULAR',
        providerCategory: 'Transfers',
        accountName: 'BANCO INTER TITULAR',
      }),
    ).toBe(true);
    const out = row('checking-inter', '2015-12-03', -10_000, c6Text);
    const credit = row('card-inter', '2015-12-03', 10_000, interAuto ?? {}, { status: 'PENDING' });
    expect(matchTransfers([out, credit])).toEqual([]);
  });
});

describe('a refund needs explicit evidence (round 12)', () => {
  it('knows a refund, cashback or fee reversal, and nothing else that is not a payment', () => {
    for (const refund of [
      { operationType: 'ESTORNO', descriptionRaw: 'Pagamento estornado' },
      { operationType: 'CASHBACK', descriptionRaw: 'Cashback' },
      {
        descriptionRaw: 'Estorno Tarifa Anuidade Diferenciada',
        providerCategory: 'Credit card fees',
      },
      { descriptionRaw: 'Estorno de Uber - NuPay', providerCategory: 'Transfers' },
    ]) {
      expect(isChargeReduction(refund), refund.descriptionRaw).toBe(true);
    }
    for (const other of [
      {
        operationType: 'OPERACOES_CREDITO_CONTRATADAS_CARTAO',
        descriptionRaw: 'Crédito de contrato',
      },
      { operationType: 'TARIFA', descriptionRaw: 'Estorno tarifa' },
      { descriptionRaw: 'Crédito de atraso', providerCategory: 'Bank fees' },
      { descriptionRaw: 'Encerramento de dívida', providerCategory: 'Transfers' },
      { descriptionRaw: 'Limite convertido em saldo', providerCategory: 'Transfers' },
      { descriptionRaw: 'AJUSTE' },
    ]) {
      expect(isChargeReduction(other), other.descriptionRaw).toBe(false);
    }
  });
});

describe('evidence identity: one real payment is one unit of evidence', () => {
  it('never pairs aliases of one debit twice, nor any alias of a conflicting identity', () => {
    // Two POSTED rows of one checking account with one institution id: one R$100 debit.
    const a = row('checking-inter', '2015-12-07', -10_000, interOut ?? {}, {
      providerId: 'debit-1',
    });
    const b = row('checking-inter', '2015-12-07', -10_000, interOut ?? {}, {
      providerId: 'debit-1',
    });
    const c1 = row('card-inter', '2015-12-07', 10_000, interAuto ?? {}, {
      status: 'PENDING',
      providerId: 'credit-1',
    });
    const c2 = row('card-inter', '2015-12-07', 10_000, interAuto ?? {}, {
      status: 'PENDING',
      providerId: 'credit-2',
    });
    expect(matchTransfers([a, b, c1, c2])).toEqual([]);
    // Two POSTED aliases of one card credit: unresolved too.
    const debit = row('checking-inter', '2015-12-07', -10_000, interOut ?? {});
    const p1 = row('card-inter', '2015-12-07', 10_000, interAuto ?? {}, { providerId: 'credit-3' });
    const p2 = row('card-inter', '2015-12-07', 10_000, interAuto ?? {}, { providerId: 'credit-3' });
    expect(matchTransfers([debit, p1, p2])).toEqual([]);
  });

  it('never pairs an alias of a debit already paired', () => {
    const alias = row('checking-inter', '2015-12-07', -10_000, interOut ?? {}, {
      providerId: 'debit-1',
    });
    const credit = row('card-inter', '2015-12-07', 10_000, interAuto ?? {}, { status: 'PENDING' });
    expect(matchTransfers([alias, credit])).toEqual([[alias.id, credit.id]]);
    expect(
      matchTransfers([alias, credit], {
        pairedIdentities: [{ accountId: 'checking-inter', providerId: 'debit-1' }],
      }),
    ).toEqual([]);
  });

  it('lets an explicit payment operation beat generic credit wording, never refund wording', () => {
    const credit = {
      descriptionRaw: 'Crédito de pagamento de fatura',
      providerCategory: 'Credit card payment',
      operationType: 'PAGAMENTO_FATURA',
    };
    expect(isConfirmedCardPayment(credit)).toBe(true);
    expect(isQualifiedCardPaymentCredit(credit)).toBe(true);
    expect(isConfirmedCardPayment({ ...credit, descriptionRaw: 'Estorno de pagamento' })).toBe(
      false,
    );
    // Without the operation the generic wording still leaves it unconfirmed.
    expect(isConfirmedCardPayment({ ...credit, operationType: null })).toBe(false);
  });
});

describe('a qualified bill payment debit never pairs between bank accounts (round 16)', () => {
  it('never pairs C6’s own bill payment with an unrelated bank credit', () => {
    const c6Out = row('checking-c6', '2015-12-07', -10_000, {
      descriptionRaw: 'C6 BANK',
      providerCategory: 'Loans',
    });
    const redemption = row('savings-mp', '2015-12-07', 10_000, {
      descriptionRaw: 'Dinheiro retirado Cofrinho reserva',
      providerCategory: 'Same person transfer',
    });
    expect(matchTransfers([c6Out, redemption])).toEqual([]);
    // Its card credit, a day later, still pairs with it.
    const card = row('card-c6', '2015-12-08', 10_000, banks.c6.card[0] ?? {}, {
      status: 'PENDING',
    });
    expect(matchTransfers([c6Out, redemption, card])).toEqual([[c6Out.id, card.id]]);
  });
});

describe('a debit the bank marks as a bill payment never pairs between bank accounts (round 17)', () => {
  it('never pairs a PAGAMENTO_FATURA debit with an unrelated bank credit', () => {
    const debit = row('checking-a', '2015-12-07', -10_000, {
      descriptionRaw: 'Movimentação',
      providerCategory: null,
      operationType: 'PAGAMENTO_FATURA',
    });
    const redemption = row('savings-mp', '2015-12-07', 10_000, {
      descriptionRaw: 'Dinheiro retirado Cofrinho reserva',
      providerCategory: 'Same person transfer',
    });
    expect(isBillPaymentOutflow(debit)).toBe(true);
    expect(matchTransfers([debit, redemption])).toEqual([]);
  });
});

describe('a card identity whose copies disagree never pairs (round 17)', () => {
  const debit = () => row('checking-inter', '2015-12-07', -10_000, interOut ?? {});
  const credit = () =>
    row('card-inter', '2015-12-07', 10_000, interOnline ?? {}, { providerId: 'credit-1' });

  it('never pairs a POSTED card credit whose PENDING copy has another amount', () => {
    const copy = row('card-inter', '2015-12-07', 6_000, interOnline ?? {}, {
      status: 'PENDING',
      providerId: 'credit-1',
    });
    expect(matchTransfers([debit(), credit(), copy])).toEqual([]);
  });

  it('never pairs a card credit whose copy is too far from the debit', () => {
    const early = row('card-inter', '2015-12-01', 10_000, interOnline ?? {}, {
      status: 'PENDING',
      providerId: 'credit-1',
    });
    expect(matchTransfers([debit(), credit(), early], { today: '2015-12-09' })).toEqual([]);
  });

  it('never pairs a card credit whose identity is also money out', () => {
    const out = row('card-inter', '2015-12-07', -10_000, interOnline ?? {}, {
      providerId: 'credit-1',
    });
    expect(matchTransfers([debit(), credit(), out])).toEqual([]);
  });

  it('still pairs a card credit whose PENDING copy agrees', () => {
    const d = debit();
    const c = credit();
    const copy = row('card-inter', '2015-12-06', 10_000, interOnline ?? {}, {
      status: 'PENDING',
      providerId: 'credit-1',
    });
    expect(matchTransfers([d, c, copy])).toEqual([[d.id, c.id]]);
  });
});

describe('raw and cleaned descriptions are both evidence (round 28)', () => {
  it('reads refund and credit wording from either text', () => {
    const credit = { descriptionRaw: 'Ajuste', providerCategory: 'Transfer - Internal' };
    expect(isConfirmedCardPayment({ ...credit, descriptionClean: 'Ajuste' })).toBe(true);
    for (const descriptionClean of ['Estorno tarifa', 'Crédito de atraso']) {
      expect(isConfirmedCardPayment({ ...credit, descriptionClean })).toBe(false);
      expect(isQualifiedCardPaymentCredit({ ...credit, descriptionClean })).toBe(false);
      expect(cardCreditKind({ ...credit, descriptionClean })).toBe('NOT_PAYMENT');
    }
    expect(isChargeReduction({ ...credit, descriptionClean: 'Estorno tarifa' })).toBe(true);
    expect(isChargeReduction({ ...credit, descriptionClean: 'Crédito de atraso' })).toBe(false);
  });

  it('never pairs a card credit whose cleaned text is a refund', () => {
    const debit = row('checking-inter', '2015-12-07', -10_000, interOut ?? {});
    const credit = row('card-inter', '2015-12-07', 10_000, interAuto ?? {});
    expect(matchTransfers([debit, credit])).toEqual([[debit.id, credit.id]]);
    expect(matchTransfers([debit, { ...credit, descriptionClean: 'Estorno tarifa' }])).toEqual([]);
  });

  it('takes one text as a correction only when the bank newly says payment', () => {
    const read = {
      text: 'Pagamento recebido',
      previousText: 'Ajuste',
      operationType: null,
      previousOperationType: null,
    };
    const operation = { operationType: 'PAGAMENTO_FATURA' };
    expect(isCardPaymentCorrection(read)).toBe(true);
    expect(isCardPaymentCorrection({ ...read, previousText: null })).toBe(false);
    expect(isCardPaymentCorrection({ ...read, previousText: 'PAGAMENTO RECEBIDO' })).toBe(false);
    expect(isCardPaymentCorrection({ ...read, text: 'Ajuste de saldo' })).toBe(false);
    expect(isCardPaymentCorrection({ ...read, previousText: null, ...operation })).toBe(true);
    expect(
      isCardPaymentCorrection({
        ...read,
        previousText: null,
        ...operation,
        previousOperationType: 'PAGAMENTO',
      }),
    ).toBe(false);
    expect(isCardPaymentCorrection({ ...read, text: 'Estorno tarifa', ...operation })).toBe(false);
  });
});

describe('a refund category a person chose is explicit evidence (round 29)', () => {
  const shopping = { categoryKey: 'shopping', categoryKind: 'EXPENSE' as const };
  const refunds = { categoryKey: 'refunds', categoryKind: 'INCOME' as const };
  const custom = { categoryKey: null, categoryKind: 'EXPENSE' as const };
  const chosen = { categorySource: 'USER' };

  it('takes a neutral credit for a refund on an expense category or Reembolsos', () => {
    for (const category of [shopping, refunds, custom]) {
      const credit = { descriptionRaw: 'LOJA AZUL', ...category, ...chosen };
      expect(isChargeReduction(credit), category.categoryKind).toBe(true);
      // An operation that says nothing about the credit does not contradict the person.
      expect(isChargeReduction({ ...credit, operationType: 'OUTROS' })).toBe(true);
      expect(isConfirmedCardPayment(credit)).toBe(false);
    }
  });

  it('never takes an automatic category, or any other one, for a refund', () => {
    for (const categorySource of ['RULE', 'MEMORY', 'PROVIDER', 'LLM', null]) {
      for (const category of [shopping, refunds]) {
        expect(
          isChargeReduction({ descriptionRaw: 'LOJA AZUL', ...category, categorySource }),
          String(categorySource),
        ).toBe(false);
      }
    }
    for (const category of [
      { categoryKey: 'salary', categoryKind: 'INCOME' as const },
      { categoryKey: 'transfer', categoryKind: 'TRANSFER' as const },
      { categoryKey: 'card_payment', categoryKind: 'TRANSFER' as const },
      { categoryKey: null, categoryKind: null },
    ]) {
      expect(isChargeReduction({ descriptionRaw: 'LOJA AZUL', ...category, ...chosen })).toBe(
        false,
      );
    }
  });

  it('never lets the category override what the bank says the credit is', () => {
    for (const credit of [
      { descriptionRaw: 'LOJA AZUL', operationType: 'PAGAMENTO_FATURA' },
      { descriptionRaw: 'LOJA AZUL', operationType: 'TARIFA' },
      { descriptionRaw: 'LOJA AZUL', operationType: 'OPERACOES_CREDITO_CONTRATADAS_CARTAO' },
      { descriptionRaw: 'LOJA AZUL', providerCategory: 'Credit card payment' },
      { descriptionRaw: 'PAGAMENTO ON LINE', providerCategory: 'Shopping' },
      { descriptionRaw: 'Crédito de atraso', providerCategory: 'Bank fees' },
      { descriptionRaw: 'Ajuste', descriptionClean: 'Crédito de atraso' },
      { descriptionRaw: 'Encerramento de dívida' },
      { descriptionRaw: 'Limite convertido em saldo' },
    ]) {
      for (const category of [shopping, refunds]) {
        expect(
          isChargeReduction({ ...credit, ...category, ...chosen }),
          JSON.stringify(credit),
        ).toBe(false);
      }
    }
  });

  it('never pairs a card credit whose POSTED copy a person categorised as a refund', () => {
    const debit = row('checking-inter', '2015-12-07', -10_000, interOut ?? {});
    const credit = row('card-inter', '2015-12-07', 10_000, interAuto ?? {}, {
      status: 'PENDING',
      providerId: 'credit-1',
    });
    const copy = (categorySource: string) => ({
      id: 'copy',
      accountId: 'card-inter',
      providerId: 'credit-1',
      date: '2015-12-07',
      amountCents: 10_000,
      status: 'POSTED' as const,
      descriptionRaw: 'AJUSTE',
      ...shopping,
      categorySource,
    });
    const match = (categorySource: string) =>
      matchTransfers([debit, credit], { identityObservations: [copy(categorySource)] });
    expect(match('PROVIDER')).toEqual([[debit.id, credit.id]]);
    expect(match('USER')).toEqual([]);
  });
});

describe('on a row a person typed or imported, their refund category beats its text', () => {
  const shopping = { categoryKey: 'shopping', categoryKind: 'EXPENSE' as const };
  const refunds = { categoryKey: 'refunds', categoryKind: 'INCOME' as const };
  const chosen = { categorySource: 'USER' };
  const texts = [
    'Crédito de compra cancelada',
    'Crédito de confiança',
    'Loja Azul Pagamentos',
    'Encerramento de dívida',
  ];

  it('takes the credit for a refund whatever its wording', () => {
    for (const descriptionRaw of texts) {
      for (const category of [shopping, refunds]) {
        const credit = { descriptionRaw, ...category, ...chosen, fromBank: false };
        expect(isChargeReduction(credit), descriptionRaw).toBe(true);
        expect(cardCreditKind(credit), descriptionRaw).toBe('NOT_PAYMENT');
        expect(isConfirmedCardPayment(credit), descriptionRaw).toBe(false);
      }
    }
  });

  it('keeps the wording rule on bank rows, and when the origin is unknown', () => {
    for (const descriptionRaw of texts) {
      for (const fromBank of [true, null, undefined]) {
        const credit = { descriptionRaw, ...shopping, ...chosen, fromBank };
        expect(isChargeReduction(credit), `${descriptionRaw} ${String(fromBank)}`).toBe(false);
      }
    }
  });

  it('still needs a person, and still yields to the structured fields', () => {
    const credit = { descriptionRaw: 'Crédito de compra cancelada', ...shopping, fromBank: false };
    expect(isChargeReduction({ ...credit, categorySource: 'MEMORY' })).toBe(false);
    for (const structured of [
      { operationType: 'PAGAMENTO_FATURA' },
      { operationType: 'TARIFA' },
      { providerCategory: 'Credit card payment' },
      { providerCategory: 'Transfer - Internal' },
    ]) {
      expect(
        isChargeReduction({ ...credit, ...chosen, ...structured }),
        JSON.stringify(structured),
      ).toBe(false);
    }
  });
});

describe('hasCardPaymentWording', () => {
  it('tells text the card checks read from text that says nothing', () => {
    for (const text of [
      'Estorno tarifa',
      'Crédito de atraso',
      'Pagamento recebido',
      'PAGAMENTO ON LINE',
      'Pgto Fat Cartao C6',
      'C6 BANK',
      'Limite convertido',
    ]) {
      expect(hasCardPaymentWording(text), text).toBe(true);
    }
    for (const text of ['Compra a Vista sem Juros', 'MERCADO AZUL', 'Uber']) {
      expect(hasCardPaymentWording(text), text).toBe(false);
    }
  });
});
