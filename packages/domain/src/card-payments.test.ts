import { describe, expect, it } from 'vitest';

import {
  cardCreditKind,
  isBillPaymentOutflow,
  isLoanTaggedBillPayment,
  isStructuredCardPayment,
  matchTransfers,
  type PaymentSignals,
  sameOutflow,
  type TransferCandidate,
} from './index.js';

/**
 * How each bank's bill payments and card credits look through Pluggy (MeuPluggy, Open Finance),
 * taken from real rows with names and amounts replaced. "out" = the outflow from the bank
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
        expect(cardCreditKind(card), card.descriptionRaw ?? undefined).toBe('PAYMENT');
      }
      for (const noise of shapes.noise) {
        expect(cardCreditKind(noise), noise.descriptionRaw ?? undefined).toBe('NOT_PAYMENT');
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

  it('trusts an explicit payment category over refund-like text', () => {
    const credit = {
      descriptionRaw: 'Crédito de pagamento de fatura',
      providerCategory: 'Credit card payment',
    };
    expect(cardCreditKind(credit)).toBe('PAYMENT');
    expect(isStructuredCardPayment(credit)).toBe(true);
    // An explicit non-payment operation still wins.
    expect(cardCreditKind({ ...credit, operationType: 'ESTORNO' })).toBe('NOT_PAYMENT');
  });

  it('tells a bare C6 bill payment from a loan installment, quickly on any text', () => {
    expect(isLoanTaggedBillPayment({ descriptionRaw: 'C6 BANK', providerCategory: 'Loans' })).toBe(
      true,
    );
    expect(
      isLoanTaggedBillPayment({ descriptionRaw: 'C6 BANK 03/12', providerCategory: 'Loans' }),
    ).toBe(false);
    const started = Date.now();
    isLoanTaggedBillPayment({ descriptionRaw: '9'.repeat(50_000), providerCategory: 'Loans' });
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('never takes a converted limit for a payment', () => {
    const converted = {
      descriptionRaw: 'Limite convertido em saldo na sua conta do Nu',
      providerCategory: 'Non-recurring income',
    };
    expect(cardCreditKind(converted)).toBe('NOT_PAYMENT');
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

describe('matchTransfers with card bill payments', () => {
  it('inter: pairs the bill payment with its card credit, not the savings box redemption', () => {
    // The bug: money from a savings box (two legs on Mercado Pago) went by Pix to Inter, which
    // paid the bill; the card side arrived a day later.
    const fatura = row('checking-inter', '2026-12-07', -105_561, interOut ?? {});
    const pixFromMp = row('checking-mp', '2026-12-07', -105_561, pixOut);
    const pixAtInter = row('checking-inter', '2026-12-07', 105_561, pixIn);
    const boxOut = row('checking-mp', '2026-12-07', -105_561, {
      descriptionRaw: 'Dinheiro retirado',
      providerCategory: 'Same person transfer - CASH',
    });
    const boxIn = row('checking-mp', '2026-12-07', 105_561, {
      descriptionRaw: 'Dinheiro retirado Cofrinho da virada',
      providerCategory: 'Same person transfer',
    });
    const beforeCard = matchTransfers([fatura, pixFromMp, pixAtInter, boxOut, boxIn]);
    expect(beforeCard).toEqual([[pixFromMp.id, pixAtInter.id]]);

    const card = row('card-inter', '2026-12-08', 105_561, interAuto ?? {});
    expect(matchTransfers([fatura, boxOut, boxIn, card])).toEqual([[fatura.id, card.id]]);
  });

  it('inter: pays on the due date, partially and online', () => {
    const due = row('checking-inter', '2026-11-09', -64_152, interAutoDebit ?? {});
    const dueCard = row('card-inter', '2026-11-09', 64_152, interAuto ?? {});
    const partial = row('checking-inter', '2026-08-07', -729, interOut ?? {});
    const partialCard = row('card-inter', '2026-08-07', 729, interPartial ?? {});
    const online = row('checking-inter', '2026-08-07', -177_651, interOut ?? {});
    const onlineCard = row('card-inter', '2026-08-07', 177_651, interOnline ?? {});
    expect(matchTransfers([due, dueCard, partial, partialCard, online, onlineCard])).toEqual(
      expect.arrayContaining([
        [due.id, dueCard.id],
        [partial.id, partialCard.id],
        [online.id, onlineCard.id],
      ]),
    );
  });

  it('c6: pairs the payment from its own bank login even when tagged as a loan', () => {
    const out = row('checking-c6', '2026-11-05', -880_024, {
      descriptionRaw: 'C6 BANK',
      providerCategory: 'Loans',
    });
    const card = row('card-c6', '2026-11-05', 880_024, banks.c6.card[1] ?? {});
    expect(matchTransfers([out, card])).toEqual([[out.id, card.id]]);
  });

  it('c6: never pairs a fee refund with an unrelated Pix of the same amount', () => {
    const pixToStore = row('checking-mp', '2025-12-19', -9_800, {
      descriptionRaw: 'Transferência Pix enviada LOJA',
      providerCategory: 'Housing',
    });
    const refund = row('card-c6', '2025-12-23', 9_800, banks.c6.noise[0] ?? {});
    const genericPix = row('checking-mp', '2025-12-22', -9_800, pixOut);
    expect(matchTransfers([pixToStore, refund, genericPix])).toEqual([]);
  });

  it('nubank: pays the bill early, days before the due date', () => {
    const out = row('checking-nu', '2026-11-14', -150_723, banks.nubank.out[0] ?? {});
    const card = row('card-nu', '2026-11-14', 150_723, banks.nubank.card[0] ?? {});
    expect(matchTransfers([out, card])).toEqual([[out.id, card.id]]);
  });

  it('nubank: a debt renegotiation credit never pairs', () => {
    const out = row('checking-nu', '2026-05-09', -40_000, banks.nubank.out[0] ?? {});
    const closing = row('card-nu', '2026-05-09', 40_000, banks.nubank.noise[0] ?? {});
    expect(matchTransfers([out, closing])).toEqual([]);
  });

  it('bb: a boleto from another bank pays a Nubank card', () => {
    const out = row('checking-bb', '2026-12-07', -27_799, banks.bb.out[0] ?? {});
    const card = row('card-nu', '2026-12-07', 27_799, banks.nubank.card[0] ?? {});
    expect(matchTransfers([out, card])).toEqual([[out.id, card.id]]);
  });

  it('gives two cards with the same due date and amount their own payment', () => {
    const outJ = row('checking-interj', '2026-12-07', -22_318, interOut ?? {});
    const outB = row('checking-interb', '2026-12-07', -22_318, interOut ?? {});
    // Listed so that a greedy pass in id order would cross them.
    const cardB = row('card-interb', '2026-12-08', 22_318, interAuto ?? {});
    const cardJ = row('card-interj', '2026-12-08', 22_318, interAuto ?? {});
    // Both are tagged bill payments: each card's own bank login decides.
    expect(matchTransfers([outJ, outB, cardB, cardJ])).toEqual(
      expect.arrayContaining([
        [outJ.id, cardJ.id],
        [outB.id, cardB.id],
      ]),
    );
  });

  it('never takes spending from the card’s own login for a payment', () => {
    const groceries = row('checking-c6', '2026-12-07', -10_000, {
      descriptionRaw: 'SUPERMERCADO',
      providerCategory: 'Groceries',
    });
    const pixToIssuer = row('checking-mp', '2026-12-06', -10_000, pixOut);
    const card = row('card-c6', '2026-12-07', 10_000, banks.c6.card[0] ?? {});
    expect(matchTransfers([groceries, pixToIssuer, card])).toEqual([[pixToIssuer.id, card.id]]);
  });

  it('prefers the card’s own bank login when the payment is untagged', () => {
    const fromOther = row('checking-mp', '2026-11-05', -50_000, pixOut);
    const fromOwn = row('checking-c6', '2026-11-05', -50_000, {
      descriptionRaw: 'Pix enviado',
      providerCategory: 'Transfer - PIX',
    });
    const card = row('card-c6', '2026-11-05', 50_000, banks.c6.card[1] ?? {});
    const pixIn6 = row('checking-inter', '2026-11-05', 50_000, pixIn);
    const pairs = matchTransfers([fromOther, fromOwn, card, pixIn6]);
    expect(pairs).toHaveLength(2);
    expect(pairs).toEqual(
      expect.arrayContaining([
        [fromOwn.id, card.id],
        [fromOther.id, pixIn6.id],
      ]),
    );
  });

  it('never takes a loan installment from the card’s own login over a real transfer', () => {
    const installment = row('checking-c6', '2026-12-07', -10_000, {
      descriptionRaw: 'PARCELA EMPRESTIMO 03/12',
      providerCategory: 'Loans',
    });
    const bare = row('checking-c6', '2026-12-07', -10_000, {
      descriptionRaw: 'C6 BANK',
      providerCategory: 'Loans',
    });
    const pix = row('checking-mp', '2026-12-04', -10_000, pixOut);
    const card = row('card-c6', '2026-12-07', 10_000, banks.c6.card[0] ?? {});
    expect(matchTransfers([installment, bare, pix, card])).toEqual([[pix.id, card.id]]);
    expect(matchTransfers([installment, card])).toEqual([]);
  });

  it('pairs every payment when the closest pair would block another', () => {
    const early = row('checking-inter', '2026-12-01', -10_000, interOut ?? {});
    const late = row('checking-inter', '2026-12-05', -10_000, interOut ?? {});
    const first = row('card-inter', '2026-12-05', 10_000, interAuto ?? {});
    const second = row('card-inter', '2026-12-10', 10_000, interAuto ?? {});
    const pairs = matchTransfers([early, late, first, second]);
    expect(pairs).toHaveLength(2);
    expect(pairs).toEqual(
      expect.arrayContaining([
        [early.id, first.id],
        [late.id, second.id],
      ]),
    );
  });

  it('lets a paired copy stand for one payment only, whichever copy paired', () => {
    const pix = row('checking-mp', '2026-12-02', -20_000, pixOut);
    const pixArrives = row('checking-nu', '2026-12-02', 20_000, pixIn);
    const bill = row('checking-inter', '2026-12-03', -20_000, interOut ?? {});
    // The POSTED copy paired first; the PENDING copy is still returned.
    const pendingCopy = row('card-inter', '2026-12-01', 20_000, interAuto ?? {}, {
      status: 'PENDING',
    });
    expect(
      matchTransfers([pix, pixArrives, pendingCopy], {
        pairedCardCredits: [
          { accountId: 'card-inter', date: '2026-12-02', amountCents: 20_000, status: 'POSTED' },
        ],
      }),
    ).toEqual([[pix.id, pixArrives.id]]);
    // One paired PENDING copy, two POSTED credits: the second is another payment.
    const first = row('card-inter', '2026-12-02', 20_000, interAuto ?? {}, { status: 'POSTED' });
    const second = row('card-inter', '2026-12-03', 20_000, interAuto ?? {}, { status: 'POSTED' });
    expect(
      matchTransfers([bill, first, second], {
        pairedCardCredits: [
          { accountId: 'card-inter', date: '2026-12-01', amountCents: 20_000, status: 'PENDING' },
        ],
      }),
    ).toEqual([[bill.id, second.id]]);
  });

  it('pairs a card credit with the settled copy of a debit, not its PENDING one', () => {
    const scheduled = row('checking-inter', '2026-12-06', -10_000, interOut ?? {}, {
      status: 'PENDING',
    });
    const settled = row('checking-inter', '2026-12-08', -10_000, interOut ?? {}, {
      status: 'POSTED',
    });
    const card = row('card-inter', '2026-12-06', 10_000, interAuto ?? {});
    expect(matchTransfers([scheduled, settled, card])).toEqual([[settled.id, card.id]]);
    // Inter: the bill debit is PENDING for a day and has no settled copy yet.
    expect(matchTransfers([scheduled, card])).toEqual([[scheduled.id, card.id]]);
  });

  it('keeps a transfer whose money arrived on another account out of untagged payments', () => {
    const pix = row('checking-mp', '2026-12-07', -10_000, pixOut);
    const arrived = row('checking-nu', '2026-12-07', 10_000, pixIn);
    const card = row('card-c6', '2026-12-09', 10_000, banks.c6.card[0] ?? {});
    expect(matchTransfers([pix, arrived, card])).toEqual([[pix.id, arrived.id]]);
  });

  it('keeps a card’s own-login pair when another card can pair elsewhere', () => {
    const ownA = row('checking-a', '2026-12-07', -10_000, interOut ?? {});
    const external = row('checking-x', '2026-12-09', -10_000, interOut ?? {});
    const cardA = row('card-a', '2026-12-07', 10_000, interAuto ?? {});
    const cardB = row('card-b', '2026-12-08', 10_000, interAuto ?? {});
    expect(matchTransfers([ownA, external, cardA, cardB])).toEqual(
      expect.arrayContaining([
        [ownA.id, cardA.id],
        [external.id, cardB.id],
      ]),
    );
  });

  it('review H3: never lets a foreign tagged debit push a card off its own-login payment', () => {
    const ownA = row('checking-a', '2026-12-04', -10_000, interOut ?? {});
    const external = row('checking-x', '2026-12-05', -10_000, interOut ?? {});
    const cardB = row('card-b', '2026-12-04', 10_000, interAuto ?? {});
    const cardA = row('card-a', '2026-12-05', 10_000, interAuto ?? {});
    const options = { cardLogins: ['a', 'b'] };
    const sorted = (pairs: [string, string][]) => pairs.map((pair) => pair.join('>')).sort();
    const expected = sorted([
      [ownA.id, cardA.id],
      [external.id, cardB.id],
    ]);
    expect(sorted(matchTransfers([ownA, external, cardB, cardA], options))).toEqual(expected);
    expect(sorted(matchTransfers([cardA, cardB, external, ownA], options))).toEqual(expected);
    // Incremental: card B's credit arrives alone first and must not take card A's own debit.
    expect(matchTransfers([ownA, external, cardB], options)).toEqual([[external.id, cardB.id]]);
    expect(matchTransfers([ownA, cardA], options)).toEqual([[ownA.id, cardA.id]]);
  });

  it('review R2-3: never lets a card take another card’s own debit when it arrives first', () => {
    // A's tagged debit is here, A's credit and B's real payer are not yet.
    const ownA = row('checking-a', '2026-12-04', -10_000, interOut ?? {});
    const cardB = row('card-b', '2026-12-04', 10_000, interAuto ?? {});
    expect(matchTransfers([ownA, cardB], { cardLogins: ['a', 'b'] })).toEqual([]);
    // A boleto from a login that also has a card may pay another bank's card.
    const boleto = row('checking-a', '2026-12-04', -10_000, {
      descriptionRaw: 'Pagamento de Boleto',
      providerCategory: 'Credit card payment',
      operationType: 'BOLETO',
    });
    expect(matchTransfers([boleto, cardB], { cardLogins: ['a', 'b'] })).toEqual([
      [boleto.id, cardB.id],
    ]);
  });

  it('review R4-4: never pairs a cross-bank Pix for good without knowing its destination', () => {
    // A Pix from a login with its own card can pay any card: which one, the row does not say.
    // Pairing is permanent, so it is left to bill reads (recomputed each time) instead of
    // guessing; a boleto pays one specific bill and still pairs.
    const pix = row('checking-a', '2026-12-04', -10_000, {
      descriptionRaw: 'Pix pagamento fatura B',
      providerCategory: 'Credit card payment',
      operationType: 'PIX',
    });
    const unrelatedC = row('card-c', '2026-12-04', 10_000, interAuto ?? {});
    const cardB = row('card-b', '2026-12-05', 10_000, interAuto ?? {});
    const options = { cardLogins: ['a', 'b', 'c'] };
    expect(matchTransfers([pix, unrelatedC], options)).toEqual([]);
    expect(matchTransfers([pix, cardB], options)).toEqual([]);
    // Inter's own automatic debit stays with Inter's card.
    const auto = row('checking-a', '2026-12-04', -10_000, interAutoDebit ?? {});
    expect(matchTransfers([auto, cardB], options)).toEqual([]);
    // A boleto still pays another bank's card.
    const boleto = row('checking-a', '2026-12-04', -10_000, {
      descriptionRaw: 'Pagamento de Boleto',
      providerCategory: 'Credit card payment',
      operationType: 'BOLETO',
    });
    expect(matchTransfers([boleto, cardB], options)).toEqual([[boleto.id, cardB.id]]);
  });

  it('review R3-3: a missing description is not the same text', () => {
    expect(
      sameOutflow(
        { descriptionRaw: '-', providerCategory: null },
        { descriptionRaw: '-', providerCategory: null },
      ),
    ).toBe(false);
  });

  it('review R2-6: an old matching category never turns a refund into a payment', () => {
    const legacy = {
      descriptionRaw: 'ESTORNO COMPRA',
      providerCategory: 'Credit card fees',
      categoryKey: 'card_payment',
      categorySource: 'RULE',
    };
    expect(cardCreditKind(legacy)).toBe('NOT_PAYMENT');
    // A person's own choice still counts.
    expect(cardCreditKind({ ...legacy, categorySource: 'USER' })).toBe('PAYMENT');
  });

  it('review R2-8: an unrelated settled debit is not the copy of a PENDING bill payment', () => {
    const groceries = row(
      'checking-inter',
      '2026-12-06',
      -10_000,
      {
        descriptionRaw: 'SUPERMERCADO',
        providerCategory: 'Groceries',
      },
      { status: 'POSTED' },
    );
    const pendingBill = row('checking-inter', '2026-12-07', -10_000, interOut ?? {}, {
      status: 'PENDING',
    });
    const credit = row('card-inter', '2026-12-07', 10_000, interAuto ?? {});
    expect(matchTransfers([groceries, pendingBill, credit])).toEqual([[pendingBill.id, credit.id]]);
  });

  it('review H4: never pairs money dated after today', () => {
    const debit = row('checking-inter', '2026-12-09', -10_000, interOut ?? {}, {
      status: 'PENDING',
    });
    const credit = row('card-inter', '2026-12-09', 10_000, interAuto ?? {}, { status: 'PENDING' });
    expect(matchTransfers([debit, credit], { today: '2026-12-08' })).toEqual([]);
    expect(matchTransfers([debit, credit], { today: '2026-12-09' })).toEqual([
      [debit.id, credit.id],
    ]);
  });

  it('review M10: reconciles PENDING copies against paired twins one to one in any order', () => {
    const first = row('card-inter', '2026-12-01', 10_000, interAuto ?? {}, { status: 'PENDING' });
    const second = row('card-inter', '2026-12-06', 10_000, interAuto ?? {}, { status: 'PENDING' });
    const debit = row('checking-inter', '2026-12-06', -10_000, interOut ?? {});
    expect(
      matchTransfers([first, second, debit], {
        pairedCardCredits: [
          { accountId: 'card-inter', date: '2026-12-01', amountCents: 10_000, status: 'POSTED' },
          { accountId: 'card-inter', date: '2026-11-26', amountCents: 10_000, status: 'POSTED' },
        ],
      }),
    ).toEqual([]);
    // A copy a person showed again is theirs: never suppressed.
    const shown = row('card-inter', '2026-12-06', 10_000, interAuto ?? {}, {
      status: 'PENDING',
      userShown: true,
    });
    expect(
      matchTransfers([shown, debit], {
        pairedCardCredits: [
          { accountId: 'card-inter', date: '2026-12-05', amountCents: 10_000, status: 'POSTED' },
        ],
      }),
    ).toEqual([[debit.id, shown.id]]);
    // One settled debit claims one PENDING copy: the other PENDING debit still pays.
    const pendingA = row('checking-inter', '2026-12-02', -20_000, interOut ?? {}, {
      status: 'PENDING',
    });
    const pendingB = row('checking-inter', '2026-12-03', -20_000, interOut ?? {}, {
      status: 'PENDING',
    });
    const posted = row('checking-inter', '2026-12-04', -20_000, interOut ?? {}, {
      status: 'POSTED',
    });
    const c1 = row('card-inter', '2026-12-03', 20_000, interAuto ?? {});
    const c2 = row('card-inter', '2026-12-04', 20_000, interAuto ?? {});
    expect(matchTransfers([pendingA, pendingB, posted, c1, c2])).toHaveLength(2);
  });

  it('pairs a PENDING/POSTED copy of one card payment once', () => {
    const bill = row('checking-inter', '2026-12-07', -20_000, interOut ?? {});
    const pix = row('checking-mp', '2026-12-08', -20_000, pixOut);
    const pixArrives = row('checking-nu', '2026-12-08', 20_000, pixIn);
    const pending = row('card-inter', '2026-12-07', 20_000, interAuto ?? {}, { status: 'PENDING' });
    const posted = row('card-inter', '2026-12-08', 20_000, interAuto ?? {}, { status: 'POSTED' });
    expect(matchTransfers([bill, pix, pixArrives, pending, posted])).toEqual([
      [bill.id, posted.id],
      [pix.id, pixArrives.id],
    ]);
    // The PENDING copy already paired in an earlier sync: the POSTED copy is that payment.
    expect(
      matchTransfers([pix, pixArrives, posted], {
        pairedCardCredits: [
          { accountId: 'card-inter', date: '2026-12-07', amountCents: 20_000, status: 'PENDING' },
        ],
      }),
    ).toEqual([[pix.id, pixArrives.id]]);
  });

  it('keeps a real transfer of the same amount a transfer', () => {
    const transfer = row('checking-mp', '2026-12-07', -22_318, pixOut);
    const arrives = row('checking-interb', '2026-12-07', 22_318, pixIn);
    const bill = row('checking-interb', '2026-12-07', -22_318, interOut ?? {});
    const card = row('card-interb', '2026-12-07', 22_318, interAuto ?? {});
    expect(matchTransfers([transfer, arrives, bill, card])).toEqual([
      [bill.id, card.id],
      [transfer.id, arrives.id],
    ]);
  });

  it('never pairs a converted limit or other card outflows', () => {
    const converted = row('card-nu', '2026-09-08', -30_157, {
      descriptionRaw: 'Limite convertido em saldo na sua conta do Nu',
      providerCategory: 'Non-recurring income',
    });
    const credited = row('checking-nu', '2026-09-08', 30_157, {
      descriptionRaw: 'Transferência recebida',
      providerCategory: 'Transfers',
    });
    expect(matchTransfers([converted, credited])).toEqual([]);
  });

  it('pairs a card credit with no signals at all (manual and imported rows)', () => {
    const out = row('checking-x', '2026-11-10', -150_000, {});
    const card = row('card-x', '2026-11-13', 150_000, {});
    expect(matchTransfers([out, card])).toEqual([[out.id, card.id]]);
  });
});
