import { describe, expect, it } from 'vitest';

import { type CardBill, loadCardStates } from './cards.js';
import type { Tx } from './tenant.js';

/**
 * A payment settles a card bill only on strong evidence (docs/architecture.md): the card's own
 * payment credit (paired with its bank login's bill payment, or posted by the bank as a
 * payment), or a payment the bank lists on the bill. Anything weaker leaves the bill
 * UNCONFIRMED after its due date ("pagamento não confirmado"), never a paid or late guess.
 * Shapes follow what each bank sends through Pluggy (anonymised).
 */
function card(id: string, connectionId: string, closingDay: number, dueDay: number) {
  return {
    id,
    workspaceId: 'ws',
    connectionId,
    type: 'CREDIT_CARD',
    name: id,
    closingDay,
    dueDay,
    balanceCents: 0n,
    creditLimitCents: null,
    availableCreditCents: null,
    archivedAt: null,
  };
}

let seq = 0;
const nextId = () => {
  seq += 1;
  return `t${String(seq).padStart(4, '0')}`;
};

interface CardRowInput {
  accountId: string;
  date: string;
  amountCents: number;
  externalId?: string | null;
  providerId?: string | null;
  descriptionRaw?: string;
  providerCategory?: string | null;
  operationType?: string | null;
  status?: 'PENDING' | 'POSTED';
  transferPairId?: string | null;
  categoryKey?: string | null;
  /** TRANSFER by default, as card_payment is. */
  categoryKind?: 'EXPENSE' | 'INCOME' | 'TRANSFER';
  categorySource?: string | null;
  /** PROVIDER by default: a row the bank reported. */
  source?: 'PROVIDER' | 'IMPORT' | 'MANUAL';
  installmentNumber?: number | null;
  totalInstallments?: number | null;
}

function cardRow(input: CardRowInput) {
  const descriptionRaw = input.descriptionRaw ?? 'COMPRA';
  return {
    id: nextId(),
    accountId: input.accountId,
    externalId: input.externalId ?? null,
    providerId: input.providerId ?? null,
    date: new Date(`${input.date}T00:00:00.000Z`),
    amountCents: BigInt(input.amountCents),
    description: descriptionRaw,
    descriptionRaw,
    merchantKey: null,
    categoryId: null,
    transferPairId: input.transferPairId ?? null,
    installmentNumber: input.installmentNumber ?? null,
    totalInstallments: input.totalInstallments ?? null,
    status: input.status ?? 'POSTED',
    providerCategory: input.providerCategory ?? null,
    operationType: input.operationType ?? null,
    categorySource: input.categorySource ?? null,
    source: input.source ?? 'PROVIDER',
    category:
      input.categoryKey || input.categoryKind
        ? { key: input.categoryKey ?? null, kind: input.categoryKind ?? 'TRANSFER' }
        : null,
  };
}

/** Inter's card side of a payment: "PAGTO DEBITO AUTOMATICO" under "Transfer - Internal". */
const interCredit = (date: string, amountCents: number, extra: Partial<CardRowInput> = {}) =>
  cardRow({
    accountId: 'inter',
    date,
    amountCents,
    descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
    providerCategory: 'Transfer - Internal',
    ...extra,
  });

function bill(
  accountId: string,
  dueDate: string,
  totalCents: number,
  minimum: number | null = null,
  payments: { externalId: string; date: string; amountCents: number }[] = [],
) {
  return {
    id: `${accountId}-${dueDate}`,
    accountId,
    dueDate: new Date(`${dueDate}T00:00:00.000Z`),
    totalCents: BigInt(totalCents),
    minimumPaymentCents: minimum === null ? null : BigInt(minimum),
    financeChargesCents: 0n,
    financeCharges: [],
    payments,
  };
}

interface World {
  cards: ReturnType<typeof card>[];
  rows: ReturnType<typeof cardRow>[];
  bills: ReturnType<typeof bill>[];
  /**
   * Bank-side legs of transfer pairs: the debits that paid a card. By default an Inter bill
   * payment from login-inter, POSTED, of the exact opposite amount of the card leg.
   */
  partners?: Partner[];
}

interface Partner {
  transferPairId: string;
  date: Date;
  login?: string;
  amountCents?: number;
  status?: 'PENDING' | 'POSTED';
  ignored?: boolean;
  accountType?: string;
  descriptionRaw?: string;
  providerCategory?: string | null;
  providerId?: string | null;
  /** The debit account's name; Inter by default. */
  accountName?: string;
}

interface FakeWhere {
  id?: { in: string[] };
  transferPairId?: { in: string[] };
}

/** Applies the filters the loader relies on, so a query that drops one fails the tests. */
function fakeTx(world: World): Tx {
  return {
    account: {
      findMany: ({ where }: { where: FakeWhere }) =>
        Promise.resolve(world.cards.filter((each) => !where.id || where.id.in.includes(each.id))),
    },
    transaction: {
      findMany: ({ where }: { where: FakeWhere }) => {
        if (where.transferPairId) {
          const ids = where.transferPairId.in;
          const cardLegs = world.rows
            .filter((row) => row.transferPairId && ids.includes(row.transferPairId))
            .map((row) => ({
              ...row,
              ignored: false,
              isSplit: false,
              parentId: null,
              account: {
                type: 'CREDIT_CARD',
                connectionId: world.cards.find((each) => each.id === row.accountId)?.connectionId,
              },
            }));
          const bankLegs = (world.partners ?? [])
            .filter((leg) => ids.includes(leg.transferPairId))
            .map((leg, index) => {
              const credit = cardLegs.find((row) => row.transferPairId === leg.transferPairId);
              return {
                id: `partner-${leg.transferPairId}-${String(index)}`,
                accountId: 'checking',
                providerId: leg.providerId ?? null,
                transferPairId: leg.transferPairId,
                date: leg.date,
                amountCents: BigInt(leg.amountCents ?? -Number(credit?.amountCents ?? 0n)),
                status: leg.status ?? 'POSTED',
                ignored: leg.ignored ?? false,
                isSplit: false,
                parentId: null,
                descriptionRaw:
                  leg.descriptionRaw ?? 'Pagamento efetuado - Pagamento Fatura - TITULAR',
                providerCategory:
                  leg.providerCategory === undefined ? 'Transfers' : leg.providerCategory,
                operationType: null,
                categorySource: null,
                category: null,
                account: {
                  type: leg.accountType ?? 'CHECKING',
                  connectionId: leg.login ?? 'login-inter',
                  name: leg.accountName ?? 'BANCO INTER TITULAR',
                },
              };
            });
          return Promise.resolve([...cardLegs, ...bankLegs]);
        }
        return Promise.resolve(world.rows);
      },
    },
    creditCardBill: { findMany: () => Promise.resolve(world.bills) },
    // app_ambiguous_card_logins(): logins with more than one card.
    $queryRaw: () => {
      const count = new Map<string, number>();
      for (const each of world.cards) {
        count.set(each.connectionId, (count.get(each.connectionId) ?? 0) + 1);
      }
      return Promise.resolve([...count].filter(([, cards]) => cards > 1).map(([id]) => ({ id })));
    },
  } as unknown as Tx;
}

async function billsOn(world: World, today: string, accountId = 'inter'): Promise<CardBill[]> {
  const { states } = await loadCardStates(fakeTx(world), 'ws', today);
  const state = states.find((candidate) => candidate.accountId === accountId);
  if (!state) throw new Error(`no state for ${accountId}`);
  return state.bills;
}

const billOf = (bills: CardBill[], month: string) => {
  const found = bills.find((candidate) => candidate.month === month);
  if (!found) throw new Error(`no bill ${month}`);
  return found;
};

/** Inter: closes on the 1st, due on the 7th; November paid on the card side, as in the bug. */
function interWorld(): World {
  return {
    cards: [card('inter', 'login-inter', 1, 7)],
    rows: [
      cardRow({ accountId: 'inter', date: '2015-10-20', amountCents: -70_000 }),
      interCredit('2015-11-09', 70_000, { transferPairId: 'pair-nov', status: 'PENDING' }),
      cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -120_000 }),
    ],
    bills: [bill('inter', '2015-11-07', 70_000), bill('inter', '2015-12-07', 120_000, 18_000)],
    partners: [{ transferPairId: 'pair-nov', date: new Date('2015-11-09T00:00:00.000Z') }],
  };
}

describe('the December Inter bills', () => {
  it('are unconfirmed, not late, while only the checking debit shows the payment', async () => {
    const bills = await billsOn(interWorld(), '2015-12-08');
    expect(billOf(bills, '2015-11')).toMatchObject({ status: 'PAID', paidCents: 70_000 });
    expect(billOf(bills, '2015-12')).toMatchObject({ status: 'UNCONFIRMED', paidCents: 0 });
    // Before the due date it is just closed.
    expect(billOf(await billsOn(interWorld(), '2015-12-07'), '2015-12').status).toBe('CLOSED');
  });

  it('are paid once the card credit pairs with the same-login checking debit', async () => {
    const world = interWorld();
    world.rows.push(
      interCredit('2015-12-07', 120_000, { status: 'PENDING', transferPairId: 'pd' }),
    );
    world.partners?.push({ transferPairId: 'pd', date: new Date('2015-12-07T00:00:00.000Z') });
    const bills = await billsOn(world, '2015-12-09');
    expect(billOf(bills, '2015-12')).toMatchObject({ status: 'PAID', paidCents: 120_000 });
    expect(billOf(bills, '2016-01').totalCents).toBe(0);
  });

  it('are paid when the bank lists the payment on its bills', async () => {
    const world = interWorld();
    world.bills.push(
      bill('inter', '2016-01-07', 0, null, [
        { externalId: 'bp-dec', date: '2015-12-07', amountCents: 120_000 },
      ]),
    );
    expect(billOf(await billsOn(world, '2015-12-09'), '2015-12')).toMatchObject({
      status: 'PAID',
      paidCents: 120_000,
    });
  });
});

describe('card credits', () => {
  it('never count when paired with another bank login’s money', async () => {
    // What the old matcher did: the card credit paired with a leg on another bank.
    const world = interWorld();
    world.rows.push(
      interCredit('2015-12-07', 120_000, { status: 'PENDING', transferPairId: 'mp' }),
    );
    world.partners?.push({
      transferPairId: 'mp',
      date: new Date('2015-12-07T00:00:00.000Z'),
      login: 'login-mp',
    });
    expect(billOf(await billsOn(world, '2015-12-08'), '2015-12')).toMatchObject({
      status: 'UNCONFIRMED',
      paidCents: 0,
    });
  });

  it('count when the bank posts them as payments, unpaired', async () => {
    const world = interWorld();
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2015-12-07',
        amountCents: 120_000,
        descriptionRaw: 'Pagamento recebido',
        providerCategory: 'Credit card payment',
      }),
    );
    expect(billOf(await billsOn(world, '2015-12-08'), '2015-12').status).toBe('PAID');
  });

  it('never count while PENDING and unpaired, and never reduce the charges', async () => {
    const world = interWorld();
    world.rows.push(interCredit('2015-12-07', 120_000, { status: 'PENDING' }));
    const bills = await billsOn(world, '2015-12-08');
    expect(billOf(bills, '2015-12')).toMatchObject({ status: 'UNCONFIRMED', paidCents: 0 });
    expect(billOf(bills, '2016-01').totalCents).toBe(0);
  });

  it('stay out of the bill when only their text says payment', async () => {
    const c6: World = {
      cards: [card('c6', 'login-c6', 28, 5)],
      rows: [
        cardRow({ accountId: 'c6', date: '2015-12-01', amountCents: -20_000 }),
        cardRow({
          accountId: 'c6',
          date: '2015-12-02',
          amountCents: 10_000,
          descriptionRaw: 'Inclusao de Pagamento Ciclo Corrente',
          providerCategory: 'Transfers',
        }),
      ],
      bills: [],
    };
    expect(billOf(await billsOn(c6, '2015-12-03', 'c6'), '2015-12')).toMatchObject({
      status: 'OPEN',
      totalCents: 20_000,
      paidCents: 0,
    });
  });

  it('never count when the pair’s debit is still scheduled', async () => {
    const world = interWorld();
    world.rows.push(
      interCredit('2015-12-07', 120_000, { status: 'PENDING', transferPairId: 'pf' }),
    );
    world.partners?.push({ transferPairId: 'pf', date: new Date('2015-12-09T00:00:00.000Z') });
    expect(billOf(await billsOn(world, '2015-12-08'), '2015-12')).toMatchObject({
      status: 'UNCONFIRMED',
      paidCents: 0,
    });
  });

  it('never count when dated after today', async () => {
    const world = interWorld();
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2015-12-09',
        amountCents: 120_000,
        descriptionRaw: 'Pagamento recebido',
        providerCategory: 'Credit card payment',
      }),
    );
    expect(billOf(await billsOn(world, '2015-12-08'), '2015-12').paidCents).toBe(0);
  });

  it('count when a person categorised them as a payment, not when an old match did', async () => {
    const world = interWorld();
    const choice = (categorySource: string) =>
      cardRow({
        accountId: 'inter',
        date: '2015-12-07',
        amountCents: 120_000,
        descriptionRaw: 'CREDITO',
        categoryKey: 'card_payment',
        categorySource,
      });
    world.rows.push(choice('RULE'));
    expect(billOf(await billsOn(world, '2015-12-08'), '2015-12').paidCents).toBe(0);
    world.rows.push(choice('USER'));
    expect(billOf(await billsOn(world, '2015-12-08'), '2015-12').paidCents).toBe(120_000);
  });

  it('never let a refund pay, even with an old pair and category', async () => {
    const world = interWorld();
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2015-12-03',
        amountCents: 120_000,
        descriptionRaw: 'ESTORNO COMPRA',
        providerCategory: 'Credit card fees',
        transferPairId: 'old-pair',
        categoryKey: 'card_payment',
        categorySource: 'RULE',
      }),
    );
    expect(billOf(await billsOn(world, '2015-12-08'), '2015-12')).toMatchObject({
      status: 'UNCONFIRMED',
      paidCents: 0,
    });
  });

  it('are dated by the debit that paid them, on both sides of a closing', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-10-15', amountCents: -10_000 }),
        cardRow({ accountId: 'inter', date: '2015-11-15', amountCents: -10_000 }),
        // Dated Nov 30, but the money left the bank on Dec 2: December's bill.
        interCredit('2015-11-30', 10_000, { transferPairId: 'late' }),
      ],
      bills: [bill('inter', '2015-11-07', 10_000), bill('inter', '2015-12-07', 10_000)],
      partners: [{ transferPairId: 'late', date: new Date('2015-12-02T00:00:00.000Z') }],
    };
    const bills = await billsOn(world, '2015-12-09');
    expect(billOf(bills, '2015-11')).toMatchObject({ status: 'UNCONFIRMED', paidCents: 0 });
    expect(billOf(bills, '2015-12')).toMatchObject({ status: 'PAID', paidCents: 10_000 });
  });

  it('count a PENDING/POSTED copy of one payment once, by the institution id', async () => {
    const world = interWorld();
    world.rows.push(
      interCredit('2015-12-07', 120_000, {
        status: 'PENDING',
        transferPairId: 'pd',
        providerId: 'inst-1',
      }),
      cardRow({
        accountId: 'inter',
        date: '2015-12-08',
        amountCents: 120_000,
        descriptionRaw: 'Pagamento recebido',
        providerCategory: 'Credit card payment',
        providerId: 'inst-1',
      }),
    );
    world.partners?.push({ transferPairId: 'pd', date: new Date('2015-12-07T00:00:00.000Z') });
    const bills = await billsOn(world, '2015-12-09');
    expect(billOf(bills, '2015-12').paidCents).toBe(120_000);
    expect(billOf(bills, '2016-01').paidCents).toBe(0);
  });
});

describe('stored pairs count only when both legs are strong evidence', () => {
  const pending = (pair: string) =>
    interCredit('2015-12-07', 120_000, { status: 'PENDING', transferPairId: pair });
  const at = (day: string) => new Date(`${day}T00:00:00.000Z`);
  const cases: [string, Partner][] = [
    ['an ignored debit', { transferPairId: 'x', date: at('2015-12-07'), ignored: true }],
    [
      'a grocery debit',
      {
        transferPairId: 'x',
        date: at('2015-12-07'),
        descriptionRaw: 'SUPERMERCADO',
        providerCategory: 'Groceries',
      },
    ],
    [
      'a debit of another amount',
      { transferPairId: 'x', date: at('2015-12-07'), amountCents: -100_000 },
    ],
    [
      'a PENDING debit with a PENDING credit',
      { transferPairId: 'x', date: at('2015-12-07'), status: 'PENDING' },
    ],
    [
      'a debit on another card',
      { transferPairId: 'x', date: at('2015-12-07'), accountType: 'CREDIT_CARD' },
    ],
    ['a debit long before the credit', { transferPairId: 'x', date: at('2015-11-20') }],
  ];
  for (const [name, partner] of cases) {
    it(`never pay with ${name}`, async () => {
      const world = interWorld();
      world.rows.push(pending('x'));
      world.partners?.push(partner);
      expect(billOf(await billsOn(world, '2015-12-08'), '2015-12')).toMatchObject({
        status: 'UNCONFIRMED',
        paidCents: 0,
      });
    });
  }

  it('never pay with an unknown credit, whatever debit it paired with', async () => {
    const world = interWorld();
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2015-12-07',
        amountCents: 120_000,
        status: 'PENDING',
        descriptionRaw: 'AJUSTE',
        transferPairId: 'x',
      }),
    );
    world.partners?.push({ transferPairId: 'x', date: at('2015-12-07') });
    expect(billOf(await billsOn(world, '2015-12-08'), '2015-12').paidCents).toBe(0);
  });

  it('never pay with a pair of more than two legs', async () => {
    const world = interWorld();
    world.rows.push(pending('x'));
    world.partners?.push(
      { transferPairId: 'x', date: at('2015-12-07') },
      { transferPairId: 'x', date: at('2015-12-07') },
    );
    expect(billOf(await billsOn(world, '2015-12-08'), '2015-12').paidCents).toBe(0);
  });
});

describe('refunds and ambiguous logins', () => {
  it('never pay with a refund a person tagged as a payment', async () => {
    const world = interWorld();
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2015-12-07',
        amountCents: 120_000,
        descriptionRaw: 'PAGAMENTO',
        operationType: 'ESTORNO',
        categoryKey: 'card_payment',
        categorySource: 'USER',
      }),
    );
    expect(billOf(await billsOn(world, '2015-12-08'), '2015-12')).toMatchObject({
      status: 'UNCONFIRMED',
      paidCents: 0,
    });
  });

  it('never count a pair on a login with more than one card', async () => {
    const world = interWorld();
    world.cards.push(card('inter-gold', 'login-inter', 1, 7));
    world.rows.push(
      interCredit('2015-12-07', 120_000, { status: 'PENDING', transferPairId: 'pd' }),
    );
    world.partners?.push({ transferPairId: 'pd', date: new Date('2015-12-07T00:00:00.000Z') });
    const bills = await billsOn(world, '2015-12-08');
    expect(billOf(bills, '2015-12')).toMatchObject({ status: 'UNCONFIRMED', paidCents: 0 });
    // November's pair on that login no longer counts either.
    expect(billOf(bills, '2015-11')).toMatchObject({ status: 'UNCONFIRMED', paidCents: 0 });
  });
});

describe('one payment is one unit of evidence across bills', () => {
  it('never let a listing near the card row of a paired payment pay another bill', async () => {
    // One R$100 payment: the debit leaves on Nov 29, the card shows it on Dec 4 (paired, five
    // days later), and the bank lists it on Dec 5 under another id.
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-10-20', amountCents: -10_000 }),
        cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -10_000 }),
        interCredit('2015-12-04', 10_000, { transferPairId: 'p', externalId: 'card-row' }),
      ],
      bills: [
        bill('inter', '2015-11-07', 10_000),
        bill('inter', '2015-12-07', 10_000, null, [
          { externalId: 'bill-entry', date: '2015-12-05', amountCents: 10_000 },
        ]),
      ],
      partners: [{ transferPairId: 'p', date: new Date('2015-11-29T00:00:00.000Z') }],
    };
    const bills = await billsOn(world, '2015-12-12');
    expect(billOf(bills, '2015-11').paidCents + billOf(bills, '2015-12').paidCents).toBe(10_000);
    expect(billOf(bills, '2015-12').status).not.toBe('PAID');
  });

  it('never count rows of one institution id that disagree on the amount', async () => {
    const posted = (amountCents: number) =>
      cardRow({
        accountId: 'inter',
        date: '2015-12-07',
        amountCents,
        providerId: 'inst-1',
        descriptionRaw: 'Pagamento recebido',
        providerCategory: 'Credit card payment',
      });
    for (const order of [
      [6_000, 10_000],
      [10_000, 6_000],
    ]) {
      const world: World = {
        cards: [card('inter', 'login-inter', 1, 7)],
        rows: [
          cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -10_000 }),
          ...order.map(posted),
        ],
        bills: [bill('inter', '2015-12-07', 10_000)],
      };
      expect(billOf(await billsOn(world, '2015-12-12'), '2015-12'), String(order)).toMatchObject({
        status: 'UNCONFIRMED',
        paidCents: 0,
      });
    }
  });
});

describe('one identity, every observation (round 10)', () => {
  /** R$100 of charges billed in November and in December on Inter (closes 1st, due 7th). */
  const charges = () => [
    cardRow({ accountId: 'inter', date: '2015-10-20', amountCents: -10_000 }),
    cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -10_000 }),
  ];

  it('never let an unpaired alias move a paired payment to the bill before its debit', async () => {
    // A R$100 debit leaves on Dec 2 and pairs with a PENDING card credit that day. The bank also
    // shows a POSTED copy of that credit (same institution id) dated Nov 30.
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        ...charges(),
        interCredit('2015-11-30', 10_000, { providerId: 'inst-1', externalId: 'posted' }),
        interCredit('2015-12-02', 10_000, {
          status: 'PENDING',
          providerId: 'inst-1',
          externalId: 'pending',
          transferPairId: 'p',
        }),
      ],
      bills: [bill('inter', '2015-11-07', 10_000), bill('inter', '2015-12-07', 10_000)],
      partners: [{ transferPairId: 'p', date: new Date('2015-12-02T00:00:00.000Z') }],
    };
    const bills = await billsOn(world, '2015-12-12');
    expect(billOf(bills, '2015-11').paidCents).toBe(0);
    expect(billOf(bills, '2015-12')).toMatchObject({ status: 'PAID', paidCents: 10_000 });
  });

  it('never let a listing of an unpaired PENDING copy count a counted payment again', async () => {
    // One R$100 payment: POSTED on Nov 30, a PENDING copy (same institution id, unpaired) on
    // Dec 3, and the bank lists the PENDING copy's id on Dec 6.
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        ...charges(),
        interCredit('2015-11-30', 10_000, { providerId: 'inst-1', externalId: 'posted' }),
        interCredit('2015-12-03', 10_000, {
          status: 'PENDING',
          providerId: 'inst-1',
          externalId: 'pending',
        }),
      ],
      bills: [
        bill('inter', '2015-11-07', 10_000),
        bill('inter', '2015-12-07', 10_000, null, [
          { externalId: 'pending', date: '2015-12-06', amountCents: 10_000 },
        ]),
      ],
    };
    const bills = await billsOn(world, '2015-12-12');
    expect(billOf(bills, '2015-11').paidCents + billOf(bills, '2015-12').paidCents).toBe(10_000);
    expect(billOf(bills, '2015-12').status).not.toBe('PAID');
  });

  it('never count an identity as a payment and a refund at once', async () => {
    const observation = (operationType: string, descriptionRaw: string) =>
      cardRow({
        accountId: 'inter',
        date: '2015-12-03',
        amountCents: 10_000,
        providerId: 'inst-1',
        descriptionRaw,
        operationType,
      });
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        ...charges(),
        observation('PAGAMENTO_FATURA', 'Pagamento'),
        observation('ESTORNO', 'Estorno'),
      ],
      bills: [bill('inter', '2015-12-07', 10_000)],
    };
    const bills = await billsOn(world, '2015-12-12');
    expect(billOf(bills, '2015-12')).toMatchObject({ status: 'UNCONFIRMED', paidCents: 0 });
    // Nor a refund on the open bill.
    const without = await billsOn({ ...world, rows: charges() }, '2015-12-12');
    expect(billOf(bills, '2016-01').totalCents).toBe(billOf(without, '2016-01').totalCents);
    // A refund whose identity also looks like an unverified payment lowers nothing either.
    const unverified = cardRow({
      accountId: 'inter',
      date: '2015-12-03',
      amountCents: 10_000,
      providerId: 'inst-1',
      descriptionRaw: 'Pagamento',
      categoryKey: 'card_payment',
      categorySource: 'RULE',
    });
    const contested = await billsOn(
      { ...world, rows: [...charges(), unverified, observation('ESTORNO', 'Estorno')] },
      '2015-12-12',
    );
    expect(billOf(contested, '2016-01').totalCents).toBe(billOf(without, '2016-01').totalCents);
  });
});

describe('only clear evidence moves a bill (round 11)', () => {
  it('apply one refund once, whatever its copies', async () => {
    // R$100 of purchases; one R$50 refund seen twice under one institution id.
    const refund = () =>
      cardRow({
        accountId: 'inter',
        date: '2015-11-15',
        amountCents: 5_000,
        providerId: 'refund-1',
        descriptionRaw: 'Estorno',
        operationType: 'ESTORNO',
      });
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-11-10', amountCents: -10_000 }),
        refund(),
        refund(),
      ],
      bills: [],
    };
    const december = billOf(await billsOn(world, '2015-12-12'), '2015-12');
    expect(december.totalCents).toBe(5_000);
    expect(december.status).not.toBe('PAID');
  });

  it('never take an unclassified credit for a refund', async () => {
    // November owes R$100; an "AJUSTE" credit on Nov 13 says nothing about what it is.
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-10-20', amountCents: -10_000 }),
        cardRow({
          accountId: 'inter',
          date: '2015-11-13',
          amountCents: 10_000,
          descriptionRaw: 'AJUSTE',
        }),
        cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -10_000 }),
      ],
      bills: [bill('inter', '2015-11-07', 10_000)],
    };
    const bills = await billsOn(world, '2015-12-12');
    expect(billOf(bills, '2015-11')).toMatchObject({ status: 'UNCONFIRMED', paidCents: 0 });
    expect(billOf(bills, '2015-12')).toMatchObject({ totalCents: 10_000, status: 'UNCONFIRMED' });
  });

  it('never date a payment by a PENDING debit', async () => {
    // R$200 due Dec 7, minimum R$50; the R$50 debit is still PENDING on Dec 7 and the card
    // posts the payment on Dec 9.
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -20_000 }),
        interCredit('2015-12-09', 5_000, { transferPairId: 'p' }),
      ],
      bills: [bill('inter', '2015-12-07', 20_000, 5_000)],
      partners: [
        { transferPairId: 'p', date: new Date('2015-12-07T00:00:00.000Z'), status: 'PENDING' },
      ],
    };
    const december = billOf(await billsOn(world, '2015-12-12'), '2015-12');
    expect(december).toMatchObject({ paidCents: 5_000, paidOnTimeCents: 0, status: 'UNCONFIRMED' });
  });

  it('never count an identity seen both as money in and money out', async () => {
    const charges = [cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -10_000 })];
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        ...charges,
        interCredit('2015-12-03', 10_000, { providerId: 'inst-1' }),
        cardRow({
          accountId: 'inter',
          date: '2015-12-03',
          amountCents: -10_000,
          providerId: 'inst-1',
        }),
      ],
      bills: [bill('inter', '2015-12-07', 10_000)],
    };
    const bills = await billsOn(world, '2015-12-12');
    expect(billOf(bills, '2015-12')).toMatchObject({ status: 'UNCONFIRMED', paidCents: 0 });
    const without = await billsOn({ ...world, rows: charges }, '2015-12-12');
    expect(billOf(bills, '2016-01').totalCents).toBe(billOf(without, '2016-01').totalCents);
  });
});

describe('uncertain evidence never proves a bill (round 12)', () => {
  it('never call a derived bill paid while one of its charges is contested', async () => {
    // Two R$100 purchases; one also shows up as money in under its institution id. A separate
    // R$100 payment is valid.
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-11-10', amountCents: -10_000 }),
        cardRow({ accountId: 'inter', date: '2015-11-12', amountCents: -10_000, providerId: 'c1' }),
        cardRow({ accountId: 'inter', date: '2015-11-12', amountCents: 10_000, providerId: 'c1' }),
        interCredit('2015-12-03', 10_000),
      ],
      bills: [],
    };
    expect(billOf(await billsOn(world, '2015-12-12'), '2015-12').status).toBe('UNCONFIRMED');
  });

  it('never let a listing settle a payment whose identity is contested', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -10_000 }),
        interCredit('2015-12-03', 10_000, {
          status: 'PENDING',
          providerId: 'x',
          externalId: 'pend',
        }),
        cardRow({ accountId: 'inter', date: '2015-12-03', amountCents: -10_000, providerId: 'x' }),
      ],
      bills: [
        bill('inter', '2015-12-07', 10_000, null, [
          { externalId: 'pend', date: '2015-12-04', amountCents: 10_000 },
        ]),
      ],
    };
    expect(billOf(await billsOn(world, '2015-12-12'), '2015-12')).toMatchObject({
      status: 'UNCONFIRMED',
      paidCents: 0,
    });
  });

  it('never take contracted credit or a late-fee credit for a refund', async () => {
    for (const credit of [
      {
        operationType: 'OPERACOES_CREDITO_CONTRATADAS_CARTAO',
        descriptionRaw: 'Crédito de contrato',
      },
      { operationType: null, descriptionRaw: 'Crédito de atraso', providerCategory: 'Bank fees' },
    ]) {
      const world: World = {
        cards: [card('inter', 'login-inter', 1, 7)],
        rows: [
          cardRow({ accountId: 'inter', date: '2015-11-10', amountCents: -10_000 }),
          cardRow({ accountId: 'inter', date: '2015-11-15', amountCents: 10_000, ...credit }),
        ],
        bills: [],
      };
      expect(
        billOf(await billsOn(world, '2015-12-12'), '2015-12'),
        credit.descriptionRaw,
      ).toMatchObject({
        totalCents: 10_000,
        status: 'UNCONFIRMED',
      });
    }
  });

  it('never apply a refund whose copies straddle a closing', async () => {
    const refund = (date: string) =>
      cardRow({
        accountId: 'inter',
        date,
        amountCents: 5_000,
        providerId: 'r1',
        descriptionRaw: 'Estorno',
        operationType: 'ESTORNO',
      });
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-10-10', amountCents: -5_000 }),
        cardRow({ accountId: 'inter', date: '2015-11-10', amountCents: -5_000 }),
        refund('2015-10-31'),
        refund('2015-11-02'),
      ],
      bills: [],
    };
    const bills = await billsOn(world, '2015-12-12');
    expect(billOf(bills, '2015-11')).toMatchObject({ totalCents: 5_000, status: 'UNCONFIRMED' });
    expect(billOf(bills, '2015-12')).toMatchObject({ totalCents: 5_000, status: 'UNCONFIRMED' });
  });
});

describe('an unknown total passes nothing on (round 13)', () => {
  const contested = (date: string) => [
    cardRow({ accountId: 'inter', date, amountCents: -10_000, providerId: 'c1' }),
    cardRow({ accountId: 'inter', date, amountCents: 10_000, providerId: 'c1' }),
  ];

  it('never carry a payment past a bill whose charges are contested', async () => {
    // December: one R$100 purchase and one contested R$100 purchase; a real R$200 payment on
    // Dec 6 may all belong to December.
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-11-10', amountCents: -10_000 }),
        ...contested('2015-11-12'),
        interCredit('2015-12-06', 20_000),
        cardRow({ accountId: 'inter', date: '2015-12-08', amountCents: -10_000 }),
      ],
      bills: [],
    };
    const bills = await billsOn(world, '2016-01-12');
    expect(billOf(bills, '2015-12')).toMatchObject({ paidCents: 20_000, status: 'UNCONFIRMED' });
    expect(billOf(bills, '2016-01')).toMatchObject({ paidCents: 0, status: 'UNCONFIRMED' });
  });

  it('keep a bill whose only charge is contested', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: contested('2015-11-10'),
      bills: [],
    };
    expect(billOf(await billsOn(world, '2015-12-12'), '2015-12').status).toBe('UNCONFIRMED');
  });
});

describe('a contested late installment (round 14)', () => {
  it('never let a contested late installment leave its own bill proven paid', async () => {
    // "LOJA PARC 02/03" posts on Dec 2, after the Dec 1 closing, and belongs to December's bill
    // (its first installment posted on Oct 20). December also has a R$100 purchase and a valid
    // R$100 payment.
    const rows = (contested: boolean) => [
      cardRow({
        accountId: 'inter',
        date: '2015-10-20',
        amountCents: -10_000,
        descriptionRaw: 'LOJA PARC 01/03',
      }),
      cardRow({ accountId: 'inter', date: '2015-11-10', amountCents: -10_000 }),
      cardRow({
        accountId: 'inter',
        date: '2015-12-02',
        amountCents: -10_000,
        descriptionRaw: 'LOJA PARC 02/03',
        providerId: 'i2',
      }),
      ...(contested
        ? [
            cardRow({
              accountId: 'inter',
              date: '2015-12-02',
              amountCents: 10_000,
              providerId: 'i2',
            }),
          ]
        : []),
      interCredit('2015-12-05', 10_000),
    ];
    const world = (contested: boolean): World => ({
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: rows(contested),
      bills: [],
    });
    // Control: the late installment is December's.
    expect(billOf(await billsOn(world(false), '2015-12-12'), '2015-12')).toMatchObject({
      totalCents: 20_000,
      status: 'UNCONFIRMED',
    });
    expect(billOf(await billsOn(world(true), '2015-12-12'), '2015-12').status).toBe('UNCONFIRMED');
  });
});

describe('one debit is one payment', () => {
  it('never count two pairs whose debits are one payment', async () => {
    const world = interWorld();
    world.rows.push(
      interCredit('2015-12-07', 52_000, {
        status: 'PENDING',
        transferPairId: 'p1',
        providerId: 'credit-1',
      }),
      interCredit('2015-12-07', 52_000, {
        status: 'PENDING',
        transferPairId: 'p2',
        providerId: 'credit-2',
      }),
    );
    // Both debits are rows of one checking debit (same institution id).
    world.partners?.push(
      { transferPairId: 'p1', date: new Date('2015-12-07T00:00:00.000Z'), providerId: 'debit-1' },
      { transferPairId: 'p2', date: new Date('2015-12-07T00:00:00.000Z'), providerId: 'debit-1' },
    );
    expect(billOf(await billsOn(world, '2015-12-08'), '2015-12').paidCents).toBe(0);
  });
});

describe('unverified PENDING credits', () => {
  it('never erase a derived bill', async () => {
    const world: World = {
      cards: [card('x', 'login-x', 1, 7)],
      rows: [
        cardRow({ accountId: 'x', date: '2015-11-10', amountCents: -10_000 }),
        cardRow({
          accountId: 'x',
          date: '2015-11-20',
          amountCents: 10_000,
          status: 'PENDING',
          descriptionRaw: 'CREDITO',
        }),
      ],
      bills: [],
    };
    expect(billOf(await billsOn(world, '2015-12-09', 'x'), '2015-12')).toMatchObject({
      totalCents: 10_000,
      paidCents: 0,
      status: 'UNCONFIRMED',
    });
  });

  it('a POSTED refund still reduces the charges', async () => {
    const world: World = {
      cards: [card('x', 'login-x', 1, 7)],
      rows: [
        cardRow({ accountId: 'x', date: '2015-11-10', amountCents: -10_000 }),
        cardRow({
          accountId: 'x',
          date: '2015-11-20',
          amountCents: 4_000,
          descriptionRaw: 'ESTORNO',
        }),
      ],
      bills: [],
    };
    expect(billOf(await billsOn(world, '2015-12-09', 'x'), '2015-12').totalCents).toBe(6_000);
  });
});

describe('payments the bank lists on its bills', () => {
  it('count when the card row with their id was not counted', async () => {
    const world = interWorld();
    world.rows.push(
      cardRow({
        accountId: 'inter',
        externalId: 'reported-1',
        date: '2015-12-07',
        amountCents: 120_000,
        status: 'PENDING',
        descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
        providerCategory: 'Transfer - Internal',
      }),
    );
    world.bills.push(
      bill('inter', '2016-01-07', 0, null, [
        { externalId: 'reported-1', date: '2015-12-07', amountCents: 120_000 },
      ]),
    );
    expect(billOf(await billsOn(world, '2015-12-09'), '2015-12')).toMatchObject({
      status: 'PAID',
      paidCents: 120_000,
    });
  });

  it('credit only what is guaranteed when a listing may be a counted payment', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -20_000 }),
        cardRow({
          accountId: 'inter',
          date: '2015-12-04',
          amountCents: 10_000,
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        }),
      ],
      bills: [
        bill('inter', '2015-12-07', 20_000, null, [
          { externalId: 'other', date: '2015-12-06', amountCents: 10_000 },
        ]),
      ],
    };
    // Nothing ties the listing to the card credit or sets them apart: one may be the other.
    expect(billOf(await billsOn(world, '2015-12-09'), '2015-12')).toMatchObject({
      status: 'UNCONFIRMED',
      paidCents: 10_000,
    });
    // Even a larger listing: which part is the card credit is unknown, so it adds nothing.
    world.bills = [
      bill('inter', '2015-12-07', 20_000, null, [
        { externalId: 'other', date: '2015-12-06', amountCents: 20_000 },
      ]),
    ];
    expect(billOf(await billsOn(world, '2015-12-09'), '2015-12')).toMatchObject({
      status: 'UNCONFIRMED',
      paidCents: 10_000,
    });
  });

  it('never invent an on-time payment from contested listings', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -20_000 }),
        cardRow({
          accountId: 'inter',
          date: '2015-12-07',
          amountCents: 6_000,
          externalId: 'card-60',
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        }),
      ],
      bills: [
        bill('inter', '2015-12-07', 20_000, 8_000, [
          { externalId: 'listed-60', date: '2015-12-07', amountCents: 6_000 },
          { externalId: 'listed-40', date: '2015-12-09', amountCents: 4_000 },
        ]),
      ],
    };
    const december = billOf(await billsOn(world, '2015-12-12'), '2015-12');
    expect(december).toMatchObject({ status: 'UNCONFIRMED', paidCents: 6_000 });
    expect(december.paidOnTimeCents).toBeLessThanOrEqual(6_000);
  });

  it('never let one payment pay two bills across a closing', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-10-20', amountCents: -10_000 }),
        cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -10_000 }),
        // One R$100 payment: the card shows it on Nov 30, the bank lists it on Dec 2.
        cardRow({
          accountId: 'inter',
          date: '2015-11-30',
          amountCents: 10_000,
          externalId: 'card-row',
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        }),
      ],
      bills: [
        bill('inter', '2015-11-07', 10_000),
        bill('inter', '2015-12-07', 10_000, null, [
          { externalId: 'bill-entry', date: '2015-12-02', amountCents: 10_000 },
        ]),
      ],
    };
    const bills = await billsOn(world, '2015-12-12');
    const paid = billOf(bills, '2015-11').paidCents + billOf(bills, '2015-12').paidCents;
    expect(paid).toBe(10_000);
    expect(billOf(bills, '2015-12').status).not.toBe('PAID');
  });

  it('never count a listed payment twice through another alias of its card row', async () => {
    const world = interWorld();
    world.rows.push(
      interCredit('2015-12-07', 120_000, {
        status: 'PENDING',
        transferPairId: 'pd',
        externalId: 'pending-copy',
        providerId: 'inst-1',
      }),
      cardRow({
        accountId: 'inter',
        date: '2015-12-08',
        amountCents: 120_000,
        externalId: 'posted-copy',
        providerId: 'inst-1',
        descriptionRaw: 'Pagamento recebido',
        providerCategory: 'Credit card payment',
      }),
    );
    world.partners?.push({ transferPairId: 'pd', date: new Date('2015-12-07T00:00:00.000Z') });
    world.bills.push(
      bill('inter', '2016-01-07', 0, null, [
        { externalId: 'posted-copy', date: '2015-12-08', amountCents: 120_000 },
      ]),
    );
    const bills = await billsOn(world, '2015-12-09');
    expect(billOf(bills, '2015-12').paidCents).toBe(120_000);
    expect(billOf(bills, '2016-01').paidCents).toBe(0);
  });

  it('never count a listing and its card row with other ids as two payments', async () => {
    const world = interWorld();
    world.rows.push(
      cardRow({
        accountId: 'inter',
        date: '2015-12-07',
        amountCents: 120_000,
        externalId: 'card-row',
        descriptionRaw: 'Pagamento recebido',
        providerCategory: 'Credit card payment',
      }),
    );
    world.bills.push(
      bill('inter', '2016-01-07', 0, null, [
        { externalId: 'bill-entry', date: '2015-12-07', amountCents: 120_000 },
      ]),
    );
    const bills = await billsOn(world, '2015-12-09');
    expect(billOf(bills, '2015-12').paidCents).toBe(120_000);
    expect(billOf(bills, '2016-01').paidCents).toBe(0);
  });

  it('two payments of one amount a few days apart both count', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -20_000 }),
        interCredit('2015-12-04', 10_000, { status: 'PENDING', transferPairId: 'p1' }),
        cardRow({
          accountId: 'inter',
          date: '2015-12-06',
          amountCents: 10_000,
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        }),
      ],
      bills: [bill('inter', '2015-12-07', 20_000)],
      partners: [{ transferPairId: 'p1', date: new Date('2015-12-04T00:00:00.000Z') }],
    };
    expect(billOf(await billsOn(world, '2015-12-09'), '2015-12')).toMatchObject({
      status: 'PAID',
      paidCents: 20_000,
    });
  });

  it('are not counted twice when the card shows the same payment', async () => {
    const world = interWorld();
    world.rows.push(
      cardRow({
        accountId: 'inter',
        externalId: 'bp-dec',
        date: '2015-12-07',
        amountCents: 120_000,
        descriptionRaw: 'Pagamento recebido',
        providerCategory: 'Credit card payment',
      }),
    );
    world.bills.push(
      bill('inter', '2016-01-07', 0, null, [
        // The same payment: by its id, and by its amount a day apart.
        { externalId: 'bp-dec', date: '2015-12-07', amountCents: 120_000 },
      ]),
    );
    const bills = await billsOn(world, '2015-12-09');
    expect(billOf(bills, '2015-12').paidCents).toBe(120_000);
    expect(billOf(bills, '2016-01').paidCents).toBe(0);
  });

  it('count on the date the bank gives, for the minimum too', async () => {
    const world = interWorld();
    world.bills = [
      bill('inter', '2015-11-07', 70_000),
      bill('inter', '2015-12-07', 120_000, 18_000, [
        { externalId: 'min', date: '2015-12-09', amountCents: 18_000 },
      ]),
    ];
    expect(billOf(await billsOn(world, '2015-12-14'), '2015-12')).toMatchObject({
      status: 'UNCONFIRMED',
      paidCents: 18_000,
    });
    world.bills[1] = bill('inter', '2015-12-07', 120_000, 18_000, [
      { externalId: 'min', date: '2015-12-07', amountCents: 18_000 },
    ]);
    expect(billOf(await billsOn(world, '2015-12-14'), '2015-12').status).toBe('CLOSED');
  });

  it('never count after today, outside the shown bills, or on a card without bill days', async () => {
    const world = interWorld();
    world.bills.push(
      bill('inter', '2016-01-07', 0, null, [
        { externalId: 'later', date: '2015-12-10', amountCents: 120_000 },
        { externalId: 'ancient', date: '2013-01-07', amountCents: 120_000 },
      ]),
    );
    expect(billOf(await billsOn(world, '2015-12-09'), '2015-12').paidCents).toBe(0);
    const noDays: World = {
      cards: [card('x', 'login-x', 0, 0)],
      rows: [],
      bills: [
        bill('x', '2015-12-07', 10_000, null, [
          { externalId: 'p', date: '2015-12-07', amountCents: 10_000 },
        ]),
      ],
    };
    expect(await billsOn(noDays, '2015-12-09', 'x')).toEqual([]);
  });
});

describe('bill status', () => {
  it('is CLOSED after the minimum paid on time, UNCONFIRMED when paid late', async () => {
    const world = interWorld();
    world.rows.push(interCredit('2015-12-07', 18_000, { transferPairId: 'm' }));
    world.partners?.push({ transferPairId: 'm', date: new Date('2015-12-07T00:00:00.000Z') });
    expect(billOf(await billsOn(world, '2015-12-10'), '2015-12')).toMatchObject({
      status: 'CLOSED',
      paidCents: 18_000,
    });
    world.partners = [
      { transferPairId: 'pair-nov', date: new Date('2015-11-09T00:00:00.000Z') },
      { transferPairId: 'm', date: new Date('2015-12-08T00:00:00.000Z') },
    ];
    expect(billOf(await billsOn(world, '2015-12-10'), '2015-12').status).toBe('UNCONFIRMED');
  });

  it('carries a payment made before the bill closed', async () => {
    const world = interWorld();
    // December's bill paid on Nov 28, before it closed; November was already paid.
    world.rows.push(interCredit('2015-11-28', 120_000, { transferPairId: 'early' }));
    world.partners?.push({ transferPairId: 'early', date: new Date('2015-11-28T00:00:00.000Z') });
    const bills = await billsOn(world, '2015-12-08');
    expect(billOf(bills, '2015-11')).toMatchObject({ status: 'PAID', paidCents: 70_000 });
    expect(billOf(bills, '2015-12')).toMatchObject({ status: 'PAID', paidCents: 120_000 });
  });

  it('is the same whether one card or all are loaded', async () => {
    const world = interWorld();
    world.cards.push(card('other', 'login-other', 1, 7));
    const one = await loadCardStates(fakeTx(world), 'ws', '2015-12-08', ['inter']);
    expect(one.accounts.map((account) => account.id)).toEqual(['inter']);
    expect(billOf(one.states[0]?.bills ?? [], '2015-12')).toMatchObject(
      billOf(await billsOn(world, '2015-12-08'), '2015-12'),
    );
  });

  it('counts a converted limit’s installments as expenses, never as a payment', async () => {
    const world: World = {
      cards: [card('nu', 'login-nu', 13, 20)],
      rows: [
        cardRow({
          accountId: 'nu',
          date: '2015-11-01',
          amountCents: -30_000,
          descriptionRaw: 'Limite convertido em saldo na sua conta do Nu',
          providerCategory: 'Non-recurring income',
          installmentNumber: 3,
          totalInstallments: 12,
        }),
        cardRow({
          accountId: 'nu',
          date: '2015-11-21',
          amountCents: 30_000,
          descriptionRaw: 'Pagamento recebido',
          providerCategory: 'Credit card payment',
        }),
      ],
      bills: [],
    };
    expect(billOf(await billsOn(world, '2015-11-25', 'nu'), '2015-11')).toMatchObject({
      totalCents: 30_000,
      paidCents: 30_000,
      status: 'PAID',
    });
  });
});

describe('a listing settles nothing its identity contradicts (round 16)', () => {
  /** R$100 of charges billed in December on Inter (closes 1st, due 7th). */
  const charges = () => [cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -10_000 })];

  it('never let a listing settle an unpaired identity whose copies disagree', async () => {
    // Two PENDING card credits share an institution id but not the amount; the bank lists one.
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        ...charges(),
        interCredit('2015-12-03', 10_000, {
          status: 'PENDING',
          providerId: 'inst-1',
          externalId: 'ext-100',
        }),
        interCredit('2015-12-03', 6_000, {
          status: 'PENDING',
          providerId: 'inst-1',
          externalId: 'ext-60',
        }),
      ],
      bills: [
        bill('inter', '2015-12-07', 10_000, null, [
          { externalId: 'ext-100', date: '2015-12-03', amountCents: 10_000 },
        ]),
      ],
    };
    const december = billOf(await billsOn(world, '2015-12-12'), '2015-12');
    expect(december.paidCents).toBe(0);
    expect(december.status).toBe('UNCONFIRMED');
  });

  it('still count a listing of an unpaired PENDING credit that agrees with it', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        ...charges(),
        interCredit('2015-12-03', 10_000, {
          status: 'PENDING',
          providerId: 'inst-1',
          externalId: 'ext-100',
        }),
      ],
      bills: [
        bill('inter', '2015-12-07', 10_000, null, [
          { externalId: 'ext-100', date: '2015-12-03', amountCents: 10_000 },
        ]),
      ],
    };
    expect(billOf(await billsOn(world, '2015-12-12'), '2015-12')).toMatchObject({
      status: 'PAID',
      paidCents: 10_000,
    });
  });

  it('never count a listing id the bank reports with two amounts', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: charges(),
      bills: [
        bill('inter', '2015-12-07', 10_000, null, [
          { externalId: 'pay-1', date: '2015-12-03', amountCents: 6_000 },
          { externalId: 'pay-1', date: '2015-12-03', amountCents: 10_000 },
        ]),
      ],
    };
    const december = billOf(await billsOn(world, '2015-12-12'), '2015-12');
    expect(december.paidCents).toBe(0);
    expect(december.status).toBe('UNCONFIRMED');
  });

  it('count a listing the bank repeats unchanged on two bills once', async () => {
    const listing = { externalId: 'pay-1', date: '2015-12-03', amountCents: 10_000 };
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: charges(),
      bills: [
        bill('inter', '2015-12-07', 10_000, null, [listing]),
        bill('inter', '2016-01-07', 0, null, [listing]),
      ],
    };
    expect(billOf(await billsOn(world, '2015-12-12'), '2015-12')).toMatchObject({
      status: 'PAID',
      paidCents: 10_000,
    });
  });
});

describe('a listing settles nothing its exact card row contradicts (round 17)', () => {
  const charges = () => [cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -10_000 })];
  const listed = (amountCents: number) => [
    bill('inter', '2015-12-07', 10_000, null, [
      { externalId: 'ext-1', date: '2015-12-07', amountCents },
    ]),
  ];

  it('never let a listing pay more than the card row with its id', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        ...charges(),
        interCredit('2015-12-07', 6_000, { status: 'PENDING', externalId: 'ext-1' }),
      ],
      bills: listed(10_000),
    };
    const december = billOf(await billsOn(world, '2015-12-12'), '2015-12');
    expect(december.paidCents).toBe(0);
    expect(december.status).toBe('UNCONFIRMED');
  });

  it('never let a listing pay with the id of a refund', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        ...charges(),
        cardRow({
          accountId: 'inter',
          date: '2015-12-07',
          amountCents: 10_000,
          externalId: 'ext-1',
          descriptionRaw: 'ESTORNO COMPRA',
          operationType: 'ESTORNO',
        }),
      ],
      bills: listed(10_000),
    };
    const december = billOf(await billsOn(world, '2015-12-12'), '2015-12');
    expect(december.paidCents).toBe(0);
    expect(december.status).not.toBe('PAID');
  });
});

describe('listings of one card identity are one payment (round 18)', () => {
  const world = (listingDates: [string, string]): World => ({
    cards: [card('inter', 'login-inter', 1, 7)],
    rows: [
      cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -20_000 }),
      interCredit('2015-12-07', 10_000, {
        status: 'PENDING',
        providerId: 'inst-1',
        externalId: 'ext-a',
      }),
      interCredit('2015-12-07', 10_000, {
        status: 'PENDING',
        providerId: 'inst-1',
        externalId: 'ext-b',
      }),
    ],
    bills: [
      bill('inter', '2015-12-07', 20_000, null, [
        { externalId: 'ext-a', date: listingDates[0], amountCents: 10_000 },
        { externalId: 'ext-b', date: listingDates[1], amountCents: 10_000 },
      ]),
    ],
  });

  it('count two listings of the copies of one payment once', async () => {
    const december = billOf(
      await billsOn(world(['2015-12-07', '2015-12-07']), '2015-12-12'),
      '2015-12',
    );
    expect(december.paidCents).toBe(10_000);
    expect(december.status).not.toBe('PAID');
  });

  it('count nothing when the listings of one payment disagree on the date', async () => {
    const december = billOf(
      await billsOn(world(['2015-12-07', '2015-12-08']), '2015-12-12'),
      '2015-12',
    );
    expect(december.paidCents).toBe(0);
  });
});

describe('a listing id the bank contradicts taints its whole card identity (round 19)', () => {
  it('never let another alias settle a payment whose listing the bank contradicts', async () => {
    // One R$100 payment, two PENDING copies (ids A and B). The bank lists A for R$60 and for
    // R$100, and B for R$100: the three entries claim one payment with two amounts.
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-11-20', amountCents: -10_000 }),
        interCredit('2015-12-07', 10_000, {
          status: 'PENDING',
          providerId: 'inst-1',
          externalId: 'ext-a',
        }),
        interCredit('2015-12-07', 10_000, {
          status: 'PENDING',
          providerId: 'inst-1',
          externalId: 'ext-b',
        }),
      ],
      bills: [
        bill('inter', '2015-12-07', 10_000, null, [
          { externalId: 'ext-a', date: '2015-12-07', amountCents: 6_000 },
          { externalId: 'ext-a', date: '2015-12-07', amountCents: 10_000 },
          { externalId: 'ext-b', date: '2015-12-07', amountCents: 10_000 },
        ]),
      ],
    };
    const december = billOf(await billsOn(world, '2015-12-12'), '2015-12');
    expect(december.paidCents).toBe(0);
    expect(december.status).toBe('UNCONFIRMED');
  });
});

describe('a refund a person categorised lowers the bill (round 29)', () => {
  const expense = { categoryKey: 'shopping', categoryKind: 'EXPENSE' as const };
  const reembolsos = { categoryKey: 'refunds', categoryKind: 'INCOME' as const };
  /** R$300 bought, a neutral R$100 credit, and the R$200 the card asks for paid on the due date. */
  const december = async (credit: Partial<CardRowInput>) =>
    billOf(
      await billsOn(
        {
          cards: [card('inter', 'login-inter', 1, 7)],
          rows: [
            cardRow({ accountId: 'inter', date: '2015-11-18', amountCents: -30_000 }),
            cardRow({
              accountId: 'inter',
              date: '2015-11-20',
              amountCents: 10_000,
              descriptionRaw: 'Loja Azul',
              ...credit,
            }),
            interCredit('2015-12-07', 20_000),
          ],
          bills: [],
        },
        '2015-12-22',
      ),
      '2015-12',
    );

  it('on an expense category (a custom one too) or Reembolsos', async () => {
    for (const category of [expense, reembolsos, { categoryKind: 'EXPENSE' as const }]) {
      expect(await december({ ...category, categorySource: 'USER' })).toMatchObject({
        totalCents: 20_000,
        paidCents: 20_000,
        status: 'PAID',
      });
    }
  });

  it('never on an automatic category, while PENDING, or against the bank', async () => {
    const unchanged = { totalCents: 30_000, paidCents: 20_000, status: 'UNCONFIRMED' };
    for (const credit of [
      { ...expense, categorySource: 'PROVIDER' },
      { ...reembolsos, categorySource: 'MEMORY' },
      { ...expense, categorySource: 'USER', status: 'PENDING' as const },
      { ...expense, categorySource: 'USER', operationType: 'TARIFA' },
      { ...expense, categorySource: 'USER', descriptionRaw: 'Crédito de atraso' },
      { ...expense, categorySource: 'USER', descriptionRaw: 'PAGAMENTO ON LINE' },
    ]) {
      expect(await december(credit), JSON.stringify(credit)).toMatchObject(unchanged);
    }
  });

  it('on a typed or imported row, whatever its wording', async () => {
    for (const source of ['MANUAL', 'IMPORT'] as const) {
      for (const descriptionRaw of ['Crédito de atraso', 'Loja Azul Pagamentos']) {
        const credit = { ...expense, categorySource: 'USER', source, descriptionRaw };
        expect(await december(credit), JSON.stringify(credit)).toMatchObject({
          totalCents: 20_000,
          paidCents: 20_000,
          status: 'PAID',
        });
      }
    }
    // The structured fields still win, and an automatic category is still no evidence.
    for (const credit of [
      { ...expense, categorySource: 'USER', source: 'MANUAL' as const, operationType: 'TARIFA' },
      { ...expense, categorySource: 'MEMORY', source: 'MANUAL' as const },
    ]) {
      expect(await december(credit), JSON.stringify(credit)).toMatchObject({
        totalCents: 30_000,
        status: 'UNCONFIRMED',
      });
    }
  });

  it('never pays with an identity whose other copy a person categorised as a refund', async () => {
    const world: World = {
      cards: [card('inter', 'login-inter', 1, 7)],
      rows: [
        cardRow({ accountId: 'inter', date: '2015-11-18', amountCents: -10_000 }),
        interCredit('2015-12-07', 10_000, { providerId: 'inst-1' }),
        cardRow({
          accountId: 'inter',
          date: '2015-12-07',
          amountCents: 10_000,
          providerId: 'inst-1',
          descriptionRaw: 'AJUSTE',
          ...expense,
          categorySource: 'USER',
        }),
      ],
      bills: [],
    };
    expect(billOf(await billsOn(world, '2015-12-22'), '2015-12')).toMatchObject({
      paidCents: 0,
      status: 'UNCONFIRMED',
    });
  });
});
