import {
  accountSchema,
  BILL_STATUS_HEADER,
  BILL_STATUS_VERSION,
  cardDetailSchema,
  cardsOverviewSchema,
  categorySchema,
  transactionSchema,
} from '@facilitu/contracts';
import { applyTransferMatching, withTenant } from '@facilitu/db';
import { addDays, addMonths, billOfMonth, openBill, todayIn } from '@facilitu/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createTestApp, hasServices, type TestApp, TestClient } from '../testing/test-app.js';

const days = { closingDay: 3, dueDay: 10 };

describe.skipIf(!hasServices)('cards api (PostgreSQL + Redis)', () => {
  let t: TestApp;
  let ana: TestClient;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await t.reset();
    ana = new TestClient(t.baseUrl);
    await ana.signup({
      name: 'Ana',
      email: 'ana@example.com',
      password: 'senha-forte-123',
      workspaceName: 'Casa',
    });
  });

  async function card() {
    const response = await ana.post('/api/accounts', {
      type: 'CREDIT_CARD',
      name: 'Nubank',
      ...days,
    });
    return accountSchema.parse(response.body);
  }

  async function spend(accountId: string, date: string, amountCents: number, description: string) {
    const response = await ana.post('/api/transactions', {
      accountId,
      date,
      amountCents,
      description,
    });
    expect(response.status).toBe(201);
  }

  it('derives the open and last bills, installments and the best purchase day', async () => {
    const nubank = await card();
    const today = todayIn();
    const open = openBill(today, days);
    const last = billOfMonth(addMonths(open.month, -1), days);
    await spend(nubank.id, last.startDate, -10_000, 'Mercado');
    await spend(nubank.id, last.startDate, -5_000, 'Magalu PARC 01/03');
    await spend(nubank.id, open.startDate, -2_500, 'Padaria');

    const overview = cardsOverviewSchema.parse((await ana.get('/api/cards')).body);
    expect(overview.cards).toHaveLength(1);
    const [summary] = overview.cards;
    expect(summary?.configured).toBe(true);
    expect(summary?.bestPurchaseDay).toBe(3);
    expect(summary?.lastBill).toMatchObject({ month: last.month, totalCents: 15_000 });
    // Installment 2 of 3 has not posted yet, so the open bill expects it.
    expect(summary?.openBill).toMatchObject({ month: open.month, totalCents: 7_500 });
    expect(summary?.committedCents).toBe(10_000);
    expect(overview.commitments[0]).toEqual({ month: addMonths(open.month, 1), totalCents: 5_000 });

    const detail = cardDetailSchema.parse((await ana.get(`/api/cards/${nubank.id}`)).body);
    expect(detail.bills.filter((bill) => bill.status === 'FUTURE')).toHaveLength(6);
    // Bills start at the card's first movement, not twelve empty months earlier.
    expect(detail.bills[0]?.month).toBe(last.month);
    expect(detail.installments).toEqual([
      expect.objectContaining({
        description: 'Magalu',
        paidInstallments: 1,
        remainingCents: 10_000,
      }),
    ]);
  });

  it('shows an unconfirmed payment only to clients that know the status', async () => {
    const nubank = await card();
    const open = openBill(todayIn(), days);
    const old = billOfMonth(addMonths(open.month, -3), days);
    await spend(nubank.id, old.startDate, -10_000, 'Mercado');
    // What installed mobile builds still parse: they reject a status they do not know.
    const legacyBill = z.object({
      status: z.enum(['OPEN', 'CLOSED', 'PAID', 'OVERDUE', 'FUTURE']),
    });
    const legacyDetail = z.object({ bills: z.array(legacyBill) }).loose();
    const legacyOverview = z
      .object({ cards: z.array(z.object({ lastBill: legacyBill.loose().nullable() }).loose()) })
      .loose();

    const path = `/api/cards/${nubank.id}`;
    const current = cardDetailSchema.parse(
      (await ana.request('GET', path, undefined, { [BILL_STATUS_HEADER]: BILL_STATUS_VERSION }))
        .body,
    );
    expect(current.bills.find((bill) => bill.month === old.month)?.status).toBe('UNCONFIRMED');

    const legacy = (await ana.get(path)).body;
    expect(legacyDetail.safeParse(legacy).success).toBe(true);
    expect(
      cardDetailSchema.parse(legacy).bills.find((bill) => bill.month === old.month),
    ).toMatchObject({ status: 'CLOSED', totalCents: 10_000, paidCents: 0 });
    expect(legacyOverview.safeParse((await ana.get('/api/cards')).body).success).toBe(true);
  });

  it('lowers the bill by a credit the member categorised as a refund', async () => {
    const categories = categorySchema.array().parse((await ana.get('/api/categories')).body);
    const idOf = (key: string) => categories.find((category) => category.key === key)?.id;
    const closed = billOfMonth(addMonths(openBill(todayIn(), days).month, -2), days);
    for (const key of ['shopping', 'refunds']) {
      const { id: accountId } = await card();
      const add = async (date: string, amountCents: number, description: string, as?: string) => {
        const categoryId = as ? idOf(as) : undefined;
        const response = await ana.post('/api/transactions', {
          accountId,
          date,
          amountCents,
          description,
          ...(categoryId ? { categoryId } : {}),
        });
        expect(response.status).toBe(201);
        return transactionSchema.parse(response.body);
      };
      const bill = async () =>
        cardDetailSchema
          .parse(
            (
              await ana.request('GET', `/api/cards/${accountId}`, undefined, {
                [BILL_STATUS_HEADER]: BILL_STATUS_VERSION,
              })
            ).body,
          )
          .bills.find((each) => each.month === closed.month);
      await add(closed.startDate, -30_000, 'Loja Azul', 'shopping');
      const credit = await add(addDays(closed.startDate, 2), 10_000, 'Loja Azul');
      await add(closed.dueDate, 20_000, 'Pagamento', 'card_payment');
      expect(await bill()).toMatchObject({ totalCents: 30_000, status: 'UNCONFIRMED' });

      const edited = await ana.patch(`/api/transactions/${credit.id}`, {
        categoryId: idOf(key),
        rememberMerchant: false,
      });
      expect(edited.status).toBe(200);
      expect(await bill(), key).toMatchObject({
        totalCents: 20_000,
        paidCents: 20_000,
        status: 'PAID',
      });
    }
  });

  it('lowers the bill once the member confirms the automatic category of a refund', async () => {
    const categories = categorySchema.array().parse((await ana.get('/api/categories')).body);
    const shopping = categories.find((category) => category.key === 'shopping')?.id;
    const { id: accountId } = await card();
    const closed = billOfMonth(addMonths(openBill(todayIn(), days).month, -2), days);
    await spend(accountId, closed.startDate, -30_000, 'Loja Azul');
    const cardPayment = categories.find((category) => category.key === 'card_payment')?.id;
    const paid = await ana.post('/api/transactions', {
      accountId,
      date: closed.dueDate,
      amountCents: 20_000,
      description: 'Pagamento',
      categoryId: cardPayment,
    });
    expect(paid.status).toBe(201);
    const created = await ana.post('/api/transactions', {
      accountId,
      date: addDays(closed.startDate, 2),
      amountCents: 10_000,
      description: 'Loja Azul',
      categoryId: shopping,
    });
    const credit = transactionSchema.parse(created.body);
    // As merchant memory would have set it: not the member's choice.
    const { workspaceId } = await t.prisma.account.findUniqueOrThrow({ where: { id: accountId } });
    await withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
      tx.transaction.update({ where: { id: credit.id }, data: { categorySource: 'MEMORY' } }),
    );
    const bill = async () =>
      cardDetailSchema
        .parse(
          (
            await ana.request('GET', `/api/cards/${accountId}`, undefined, {
              [BILL_STATUS_HEADER]: BILL_STATUS_VERSION,
            })
          ).body,
        )
        .bills.find((each) => each.month === closed.month);
    expect(await bill()).toMatchObject({ totalCents: 30_000, status: 'UNCONFIRMED' });

    // The forms send the category back on every save: that alone confirms nothing.
    await ana.patch(`/api/transactions/${credit.id}`, { categoryId: shopping, notes: 'x' });
    expect(await bill()).toMatchObject({ totalCents: 30_000, status: 'UNCONFIRMED' });

    const confirmed = await ana.patch(`/api/transactions/${credit.id}`, {
      categoryId: shopping,
      confirmCategory: true,
    });
    expect(transactionSchema.parse(confirmed.body)).toMatchObject({
      categoryId: shopping,
      categorySource: 'USER',
    });
    expect(await bill()).toMatchObject({ totalCents: 20_000, paidCents: 20_000, status: 'PAID' });

    // A rule that replaces the category while the confirmation is in flight wins: the member
    // confirmed the category they saw, so the confirmation fails and they can retry.
    const racing = await ana.post('/api/transactions', {
      accountId,
      date: addDays(closed.startDate, 3),
      amountCents: 5_000,
      description: 'Loja Verde',
      categoryId: shopping,
    });
    const raced = transactionSchema.parse(racing.body);
    await withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
      tx.transaction.update({ where: { id: raced.id }, data: { categorySource: 'MEMORY' } }),
    );
    let confirmation: Promise<{ status: number; body: unknown }> | undefined;
    await withTenant(t.prisma, { workspaceId, userId: null }, async (tx) => {
      // Holds the row, so the confirmation reads it and then waits to write it.
      await tx.$queryRaw`SELECT id FROM "Transaction" WHERE id = ${raced.id}::uuid FOR UPDATE`;
      confirmation = ana.patch(`/api/transactions/${raced.id}`, {
        categoryId: shopping,
        confirmCategory: true,
      });
      // Until the confirmation has read the row and waits on it.
      for (let tries = 0; tries < 100; tries += 1) {
        const [waiting] = await t.prisma.$queryRaw<{ count: bigint }[]>`
          SELECT count(*) AS count FROM pg_locks WHERE NOT granted`;
        if ((waiting?.count ?? 0n) > 0n) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      await tx.transaction.update({
        where: { id: raced.id },
        data: { categoryId: cardPayment ?? null, categorySource: 'RULE' },
      });
    });
    const lost = await confirmation;
    expect(lost).toMatchObject({ status: 409, body: { code: 'CONFLICT' } });
    const after = await withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
      tx.transaction.findUniqueOrThrow({ where: { id: raced.id } }),
    );
    expect(after).toMatchObject({ categoryId: cardPayment, categorySource: 'RULE' });

    // A category that breaks the type rule (from before it) cannot be confirmed.
    const salary = categories.find((category) => category.key === 'salary')?.id ?? '';
    const purchase = await ana.post('/api/transactions', {
      accountId,
      date: closed.startDate,
      amountCents: -5_000,
      description: 'Mercado',
    });
    const spent = transactionSchema.parse(purchase.body);
    await withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
      tx.transaction.update({
        where: { id: spent.id },
        data: { categoryId: salary, categorySource: 'RULE' },
      }),
    );
    const misfit = await ana.patch(`/api/transactions/${spent.id}`, {
      categoryId: salary,
      confirmCategory: true,
    });
    expect(misfit.body).toMatchObject({ code: 'CATEGORY_KIND_MISMATCH' });
  });

  it('lowers the bill by a typed refund whatever its wording', async () => {
    const categories = categorySchema.array().parse((await ana.get('/api/categories')).body);
    const refunds = categories.find((category) => category.key === 'refunds')?.id;
    const closed = billOfMonth(addMonths(openBill(todayIn(), days).month, -2), days);
    for (const description of ['Crédito de compra cancelada', 'Loja Azul Pagamentos']) {
      const { id: accountId } = await card();
      await spend(accountId, closed.startDate, -30_000, 'Loja Azul');
      const created = await ana.post('/api/transactions', {
        accountId,
        date: addDays(closed.startDate, 2),
        amountCents: 10_000,
        description,
        categoryId: refunds,
      });
      expect(created.status).toBe(201);
      const detail = cardDetailSchema.parse(
        (
          await ana.request('GET', `/api/cards/${accountId}`, undefined, {
            [BILL_STATUS_HEADER]: BILL_STATUS_VERSION,
          })
        ).body,
      );
      expect(
        detail.bills.find((bill) => bill.month === closed.month),
        description,
      ).toMatchObject({ totalCents: 20_000 });
    }
  });

  it('keeps a refund known by its operation on the bill when it is split', async () => {
    const { id: accountId } = await card();
    const closed = billOfMonth(addMonths(openBill(todayIn(), days).month, -2), days);
    await spend(accountId, closed.startDate, -30_000, 'Loja Azul');
    const { workspaceId } = await t.prisma.account.findUniqueOrThrow({ where: { id: accountId } });
    const refund = await withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
      tx.transaction.create({
        data: {
          workspaceId,
          accountId,
          source: 'PROVIDER',
          externalId: 'refund-1',
          date: new Date(`${addDays(closed.startDate, 2)}T00:00:00Z`),
          amountCents: 10_000n,
          descriptionRaw: 'LOJA AZUL',
          description: 'Loja Azul',
          operationType: 'ESTORNO',
          providerCategory: 'Shopping',
        },
      }),
    );
    const total = async () =>
      cardDetailSchema
        .parse((await ana.get(`/api/cards/${accountId}`)).body)
        .bills.find((bill) => bill.month === closed.month)?.totalCents;
    expect(await total()).toBe(20_000);

    const split = await ana.post(`/api/transactions/${refund.id}/split`, {
      parts: [{ amountCents: 6_000 }, { amountCents: 4_000 }],
    });
    expect(split.status).toBe(200);
    const parts = transactionSchema.array().parse(split.body);
    const stored = await withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
      tx.transaction.findMany({ where: { id: { in: parts.map((part) => part.id) } } }),
    );
    for (const part of stored) {
      expect(part).toMatchObject({ operationType: 'ESTORNO', providerCategory: 'Shopping' });
      // Parts never share the original's institution id: they would contest each other.
      expect(part.providerId).toBeNull();
    }
    expect(await total()).toBe(20_000);
  });

  it('counts a refund the bank reports twice once, after one copy is split', async () => {
    const { id: accountId } = await card();
    const closed = billOfMonth(addMonths(openBill(todayIn(), days).month, -2), days);
    await spend(accountId, closed.startDate, -30_000, 'Loja Azul');
    const { workspaceId } = await t.prisma.account.findUniqueOrThrow({ where: { id: accountId } });
    const copy = (externalId: string) =>
      withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
        tx.transaction.create({
          data: {
            workspaceId,
            accountId,
            source: 'PROVIDER',
            externalId,
            providerId: 'refund-identity',
            date: new Date(`${addDays(closed.startDate, 2)}T00:00:00Z`),
            amountCents: 10_000n,
            descriptionRaw: 'LOJA AZUL',
            description: 'Loja Azul',
            operationType: 'ESTORNO',
          },
        }),
      );
    const first = await copy('refund-copy-1');
    await copy('refund-copy-2');
    const total = async () =>
      cardDetailSchema
        .parse((await ana.get(`/api/cards/${accountId}`)).body)
        .bills.find((bill) => bill.month === closed.month)?.totalCents;
    expect(await total()).toBe(20_000);

    const split = await ana.post(`/api/transactions/${first.id}/split`, {
      parts: [{ amountCents: 6_000 }, { amountCents: 4_000 }],
    });
    expect(split.status).toBe(200);
    expect(await total()).toBe(20_000);
    // Both copies split: still one refund.
    const [, second] = await withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
      tx.transaction.findMany({
        where: { workspaceId, providerId: 'refund-identity' },
        orderBy: { externalId: 'asc' },
      }),
    );
    const again = await ana.post(`/api/transactions/${second?.id ?? ''}/split`, {
      parts: [{ amountCents: 3_000 }, { amountCents: 7_000 }],
    });
    expect(again.status).toBe(200);
    expect(await total()).toBe(20_000);
  });

  it('counts a payment the bank reports twice once, after one copy is split', async () => {
    const { id: accountId } = await card();
    const closed = billOfMonth(addMonths(openBill(todayIn(), days).month, -2), days);
    await spend(accountId, closed.startDate, -20_000, 'Loja Azul');
    const { workspaceId } = await t.prisma.account.findUniqueOrThrow({ where: { id: accountId } });
    const copy = (externalId: string) =>
      withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
        tx.transaction.create({
          data: {
            workspaceId,
            accountId,
            source: 'PROVIDER',
            externalId,
            providerId: 'payment-identity',
            date: new Date(`${closed.dueDate}T00:00:00Z`),
            amountCents: 20_000n,
            descriptionRaw: 'PAGAMENTO',
            description: 'Pagamento',
            operationType: 'PAGAMENTO_FATURA',
          },
        }),
      );
    const first = await copy('payment-copy-1');
    await copy('payment-copy-2');
    const closedBill = async () =>
      cardDetailSchema
        .parse((await ana.get(`/api/cards/${accountId}`)).body)
        .bills.find((bill) => bill.month === closed.month);
    expect(await closedBill()).toMatchObject({ totalCents: 20_000, paidCents: 20_000 });

    const split = await ana.post(`/api/transactions/${first.id}/split`, {
      parts: [{ amountCents: 12_000 }, { amountCents: 8_000 }],
    });
    expect(split.status).toBe(200);
    expect(await closedBill()).toMatchObject({ totalCents: 20_000, paidCents: 20_000 });
  });

  describe('a split bank credit keeps its identity', () => {
    const closedBill = () => billOfMonth(addMonths(openBill(todayIn(), days).month, -2), days);
    async function setup() {
      const { id: accountId } = await card();
      const closed = closedBill();
      await spend(accountId, closed.startDate, -30_000, 'Loja Azul');
      const { workspaceId } = await t.prisma.account.findUniqueOrThrow({
        where: { id: accountId },
      });
      const bankRow = (externalId: string, amountCents: number, extra: object = {}) =>
        withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
          tx.transaction.create({
            data: {
              workspaceId,
              accountId,
              source: 'PROVIDER',
              externalId,
              date: new Date(`${addDays(closed.startDate, 2)}T00:00:00Z`),
              amountCents: BigInt(amountCents),
              descriptionRaw: 'LOJA AZUL',
              description: 'Loja Azul',
              ...extra,
            },
          }),
        );
      const detail = async () =>
        cardDetailSchema.parse((await ana.get(`/api/cards/${accountId}`)).body);
      const bill = async () => (await detail()).bills.find((each) => each.month === closed.month);
      const split = async (id: string, parts: object[]) => {
        const response = await ana.post(`/api/transactions/${id}/split`, { parts });
        expect(response.status).toBe(200);
        return transactionSchema.array().parse(response.body);
      };
      return { accountId, workspaceId, closed, bankRow, detail, bill, split };
    }
    const refund = { providerId: 'refund-identity', operationType: 'ESTORNO' };

    it('refunds only the parts nobody ignored when another copy exists', async () => {
      const { bankRow, bill, split } = await setup();
      const first = await bankRow('copy-1', 10_000, refund);
      await bankRow('copy-2', 10_000, refund);
      const parts = await split(first.id, [{ amountCents: 6_000 }, { amountCents: 4_000 }]);
      const ignored = parts.find((part) => part.amountCents === 4_000);
      await ana.patch(`/api/transactions/${ignored?.id ?? ''}`, { ignored: true });
      expect(await bill()).toMatchObject({ totalCents: 24_000 });
    });

    it('keeps the categories of a split copy when the other copy sorts first', async () => {
      const { bankRow, bill, split } = await setup();
      const categories = categorySchema.array().parse((await ana.get('/api/categories')).body);
      const idOf = (key: string) => categories.find((category) => category.key === key)?.id;
      // Created first, so the unsplit copy sorts before the parts.
      await bankRow('copy-1', 10_000, refund);
      const second = await bankRow('copy-2', 10_000, refund);
      await split(second.id, [
        { amountCents: 6_000, categoryId: idOf('shopping') },
        { amountCents: 4_000, categoryId: idOf('transport') },
      ]);
      const closed = await bill();
      expect(closed).toMatchObject({ totalCents: 20_000 });
      const byCategory = new Map(
        (closed?.byCategory ?? []).map((entry) => [entry.categoryId, entry.totalCents]),
      );
      expect(byCategory.get(idOf('transport') ?? '')).toBe(-4_000);
      expect(byCategory.get(idOf('shopping') ?? '')).toBe(-6_000);
    });

    it('never counts a bank listing of a split refund as a payment', async () => {
      const { accountId, workspaceId, closed, bankRow, detail, split } = await setup();
      const only = await bankRow('copy-1', 10_000, refund);
      await withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
        tx.creditCardBill.create({
          data: {
            workspaceId,
            accountId,
            externalId: 'bill-1',
            dueDate: new Date(`${addMonths(closed.month, 1)}-10T00:00:00Z`),
            totalCents: 0n,
            payments: [
              {
                externalId: 'refund-identity',
                // In the closed bill's payment window, as a payment of it would be.
                date: closed.dueDate,
                amountCents: 10_000,
              },
            ],
          },
        }),
      );
      const paid = async () =>
        (await detail()).bills.reduce((sum, each) => sum + each.paidCents, 0);
      const before = await paid();
      await split(only.id, [{ amountCents: 6_000 }, { amountCents: 4_000 }]);
      expect(await paid()).toBe(before);
    });

    it('keeps a credit whose id is also money out on the card contested', async () => {
      const { bankRow, bill, split } = await setup();
      await bankRow('debit-1', -5_000, { providerId: 'two-way' });
      const credit = await bankRow('credit-1', 8_000, {
        providerId: 'two-way',
        operationType: 'ESTORNO',
      });
      const before = await bill();
      await split(credit.id, [{ amountCents: 5_000 }, { amountCents: 3_000 }]);
      expect(await bill()).toMatchObject({ totalCents: before?.totalCents });
    });

    const categoryIds = async () => {
      const categories = categorySchema.array().parse((await ana.get('/api/categories')).body);
      return (key: string) => categories.find((category) => category.key === key)?.id;
    };
    const onDue = (closed: { dueDate: string }) => ({
      date: new Date(`${closed.dueDate}T00:00:00Z`),
    });

    it('pays the part a person made a bill payment, as before the split', async () => {
      const { closed, bankRow, bill, split } = await setup();
      const idOf = await categoryIds();
      const credit = await bankRow('credit-1', 20_000, onDue(closed));
      await split(credit.id, [
        { amountCents: 15_000, categoryId: idOf('card_payment') },
        { amountCents: 5_000 },
      ]);
      expect(await bill()).toMatchObject({ totalCents: 30_000, paidCents: 15_000 });
    });

    it('pays the payment part and refunds the refund part of one credit', async () => {
      const { workspaceId, accountId, closed, bankRow, bill, detail, split } = await setup();
      const idOf = await categoryIds();
      const credit = await bankRow('credit-1', 10_000, {
        ...onDue(closed),
        providerId: 'mixed-identity',
      });
      await split(credit.id, [
        { amountCents: 6_000, categoryId: idOf('shopping') },
        { amountCents: 4_000, categoryId: idOf('card_payment') },
      ]);
      expect(await bill()).toMatchObject({ totalCents: 30_000, paidCents: 4_000 });
      // Dated on the due date, the refund part lowers the next bill.
      const next = (await detail()).bills.find((each) => each.month === addMonths(closed.month, 1));
      expect(next?.totalCents).toBe(-6_000);
      // A bank listing of the credit's id is that credit, never a payment of all of it.
      await withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
        tx.creditCardBill.create({
          data: {
            workspaceId,
            accountId,
            externalId: 'bill-1',
            dueDate: new Date(`${addMonths(closed.month, 1)}-10T00:00:00Z`),
            totalCents: 0n,
            payments: [{ externalId: 'mixed-identity', date: closed.dueDate, amountCents: 10_000 }],
          },
        }),
      );
      const paid = (await detail()).bills.reduce((sum, each) => sum + each.paidCents, 0);
      expect(paid).toBe(4_000);
    });

    it('refunds no part of a paying credit whose copies fall in two bills', async () => {
      const { closed, bankRow, detail, split } = await setup();
      const idOf = await categoryIds();
      const copy = (externalId: string, date: string) =>
        bankRow(externalId, 10_000, {
          date: new Date(`${date}T00:00:00Z`),
          providerId: 'mixed-identity',
        });
      // One credit the bank reported twice, a copy on each side of the closing.
      await copy('copy-1', closed.closingDate);
      const splitCopy = await copy('copy-2', addDays(closed.closingDate, -1));
      await split(splitCopy.id, [
        { amountCents: 6_000, categoryId: idOf('shopping') },
        { amountCents: 4_000, categoryId: idOf('card_payment') },
      ]);
      const bills = (await detail()).bills;
      // The payment part pays; the refund part does not say which bill it lowers.
      expect(bills.reduce((sum, each) => sum + each.paidCents, 0)).toBe(4_000);
      expect(bills.reduce((sum, each) => sum + each.totalCents, 0)).toBe(30_000);
      expect(bills.find((each) => each.month === closed.month)?.totalCents).toBe(30_000);
    });

    it('pays what the split copy keeps, whichever copy sorts first', async () => {
      for (const order of ['unsplit first', 'split first']) {
        const { closed, bankRow, bill, split } = await setup();
        const payment = {
          ...onDue(closed),
          providerId: 'payment-identity',
          operationType: 'PAGAMENTO_FATURA',
        };
        if (order === 'unsplit first') await bankRow('copy-0', 20_000, payment);
        const copy = await bankRow('copy-1', 20_000, payment);
        const parts = await split(copy.id, [{ amountCents: 12_000 }, { amountCents: 8_000 }]);
        const ignored = parts.find((part) => part.amountCents === 8_000);
        await ana.patch(`/api/transactions/${ignored?.id ?? ''}`, { ignored: true });
        if (order === 'split first') await bankRow('copy-2', 20_000, payment);
        expect(await bill(), order).toMatchObject({ paidCents: 12_000 });
      }
    });

    it('keeps an ignored credit out of the bill when it is split', async () => {
      const { bankRow, bill, split } = await setup();
      const credit = await bankRow('credit-1', 10_000, { ...refund, ignored: true });
      expect(await bill()).toMatchObject({ totalCents: 30_000 });
      const parts = await split(credit.id, [{ amountCents: 6_000 }, { amountCents: 4_000 }]);
      expect(parts.every((part) => part.ignored)).toBe(true);
      expect(await bill()).toMatchObject({ totalCents: 30_000 });
    });
  });

  it('splits a row once when two splits race', async () => {
    const { id: accountId } = await card();
    const created = await ana.post('/api/transactions', {
      accountId,
      date: todayIn(),
      amountCents: -10_000,
      description: 'Loja Azul',
    });
    const row = transactionSchema.parse(created.body);
    const { workspaceId } = await t.prisma.account.findUniqueOrThrow({ where: { id: accountId } });
    let splits: Promise<{ status: number; body: unknown }>[] = [];
    await withTenant(t.prisma, { workspaceId, userId: null }, async (tx) => {
      // Holds the row, so both splits read it unsplit and then wait to mark it.
      await tx.$queryRaw`SELECT id FROM "Transaction" WHERE id = ${row.id}::uuid FOR UPDATE`;
      splits = [
        ana.post(`/api/transactions/${row.id}/split`, {
          parts: [{ amountCents: -6_000 }, { amountCents: -4_000 }],
        }),
        ana.post(`/api/transactions/${row.id}/split`, {
          parts: [{ amountCents: -3_000 }, { amountCents: -7_000 }],
        }),
      ];
      for (let tries = 0; tries < 100; tries += 1) {
        const [waiting] = await t.prisma.$queryRaw<{ count: bigint }[]>`
          SELECT count(*) AS count FROM pg_locks WHERE NOT granted`;
        if ((waiting?.count ?? 0n) > 1n) break;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    });
    const results = await Promise.all(splits);
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    const parts = await withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
      tx.transaction.findMany({ where: { workspaceId, parentId: row.id } }),
    );
    expect(parts).toHaveLength(2);
  });

  it('lists a card without closing days as not configured', async () => {
    await ana.post('/api/accounts', { type: 'CREDIT_CARD', name: 'Inter' });
    const overview = cardsOverviewSchema.parse((await ana.get('/api/cards')).body);
    expect(overview.cards[0]).toMatchObject({ configured: false, openBill: null });
  });

  it('answers 404 for an account that is not a visible card', async () => {
    const conta = await ana.post('/api/accounts', { type: 'CHECKING', name: 'Conta' });
    const id = accountSchema.parse(conta.body).id;
    expect((await ana.get(`/api/cards/${id}`)).status).toBe(404);
  });
  it('releases a card payment pair when its debit account is renamed away from the bank', async () => {
    // Inter's bill payment text counts only on an account named after Inter.
    const checking = accountSchema.parse(
      (await ana.post('/api/accounts', { type: 'CHECKING', name: 'BANCO INTER TITULAR' })).body,
    );
    const inter = accountSchema.parse(
      (await ana.post('/api/accounts', { type: 'CREDIT_CARD', name: 'Inter', ...days })).body,
    );
    const row = await t.prisma.account.findUniqueOrThrow({ where: { id: checking.id } });
    const { workspaceId } = row;
    const connection = await t.prisma.connection.create({
      data: { workspaceId, ownerId: row.ownerId, externalId: 'item-inter' },
    });
    await t.prisma.account.updateMany({
      where: { id: { in: [checking.id, inter.id] } },
      data: { connectionId: connection.id },
    });
    const date = new Date(`${addDays(todayIn(), -1)}T00:00:00.000Z`);
    const legs = [
      {
        accountId: checking.id,
        amountCents: -10_000n,
        descriptionRaw: 'Pagamento efetuado - Pagamento Fatura - TITULAR',
        providerCategory: 'Transfers',
        status: 'POSTED' as const,
      },
      {
        accountId: inter.id,
        amountCents: 10_000n,
        descriptionRaw: 'PAGTO DEBITO AUTOMATICO',
        providerCategory: 'Transfer - Internal',
        status: 'PENDING' as const,
      },
    ];
    for (const leg of legs) {
      await t.prisma.transaction.create({
        data: { workspaceId, source: 'MANUAL', date, description: leg.descriptionRaw, ...leg },
      });
    }
    const scope = { workspaceId, userId: null };
    await withTenant(t.prisma, scope, (tx) =>
      applyTransferMatching(tx, workspaceId, addDays(todayIn(), -3), todayIn()),
    );
    const pairs = () =>
      t.prisma.transaction
        .findMany({ select: { transferPairId: true } })
        .then((all) => all.map((each) => each.transferPairId));
    expect((await pairs()).every((pair) => pair !== null)).toBe(true);

    expect((await ana.patch(`/api/accounts/${checking.id}`, { name: 'Despesas' })).status).toBe(
      200,
    );
    expect((await pairs()).every((pair) => pair === null)).toBe(true);
  });
});
