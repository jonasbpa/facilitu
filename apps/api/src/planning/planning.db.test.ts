import {
  accountSchema,
  budgetOverviewSchema,
  categorySchema,
  createInviteResponseSchema,
  forecastSchema,
  goalSchema,
  goalsResponseSchema,
  netWorthSchema,
} from '@facilitu/contracts';
import { addMonths, billOfMonth, monthOf, openBill, todayIn } from '@facilitu/domain';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  createTestApp,
  hasServices,
  type TestApp,
  TestClient,
  tokenFromUrl,
} from '../testing/test-app.js';

const password = 'senha-forte-123';

describe.skipIf(!hasServices)('planning api (PostgreSQL + Redis)', () => {
  let t: TestApp;
  let ana: TestClient;
  let bia: TestClient;
  let categories: Map<string, string>;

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
      password,
      workspaceName: 'Casa',
    });
    const invite = createInviteResponseSchema.parse(
      (await ana.post('/api/workspace/invites', { email: 'bia@example.com', role: 'MEMBER' })).body,
    );
    bia = new TestClient(t.baseUrl);
    await bia.signup({
      name: 'Bia',
      email: 'bia@example.com',
      password,
      inviteToken: tokenFromUrl(invite.url),
    });
    const list = z.array(categorySchema).parse((await ana.get('/api/categories')).body);
    categories = new Map(list.map((category) => [category.key ?? category.id, category.id]));
  });

  const category = (key: string) => categories.get(key) ?? '';

  async function account(client: TestClient, body: object) {
    const response = await client.post('/api/accounts', {
      type: 'CHECKING',
      name: 'Conta',
      ...body,
    });
    expect(response.status).toBe(201);
    return accountSchema.parse(response.body);
  }

  async function spend(
    accountId: string,
    amountCents: number,
    categoryKey: string,
    date = todayIn(),
  ) {
    const response = await ana.post('/api/transactions', {
      accountId,
      date,
      amountCents,
      description: 'Compra',
      categoryId: category(categoryKey),
    });
    expect(response.status).toBe(201);
  }

  it('tracks budgets with their subcategories and refuses overlapping ones', async () => {
    const conta = await account(ana, {});
    await spend(conta.id, -40_000, 'eating_out');
    await spend(conta.id, -45_000, 'delivery');
    await spend(conta.id, -10_000, 'groceries');
    await spend(conta.id, 5_000, 'eating_out');

    expect(
      (await ana.request('PUT', `/api/budgets/${category('eating_out')}`, { amountCents: 100_000 }))
        .status,
    ).toBe(204);
    const overlap = await ana.request('PUT', `/api/budgets/${category('delivery')}`, {
      amountCents: 10_000,
    });
    expect(overlap.status).toBe(409);
    expect(
      (await ana.request('PUT', `/api/budgets/${category('salary')}`, { amountCents: 1 })).status,
    ).toBe(400);

    const overview = budgetOverviewSchema.parse((await ana.get('/api/budgets')).body);
    expect(overview.budgets).toEqual([
      {
        categoryId: category('eating_out'),
        amountCents: 100_000,
        spentCents: 80_000,
        level: 'warning',
      },
    ]);
    expect(overview.unbudgetedSpentCents).toBe(10_000);
  });

  it('suggests an emergency fund and follows a linked account', async () => {
    const reserva = await account(ana, { type: 'SAVINGS', name: 'Reserva', balanceCents: 250_000 });
    const conta = await account(ana, {});
    const lastMonth = `${addMonths(monthOf(todayIn()), -1)}-10`;
    await spend(conta.id, -300_000, 'groceries', lastMonth);

    const created = await ana.post('/api/goals', {
      name: 'Reserva de emergência',
      kind: 'EMERGENCY_FUND',
      targetCents: 1_800_000,
      accountId: reserva.id,
    });
    expect(created.status).toBe(201);
    expect(goalSchema.parse(created.body).currentCents).toBe(250_000);

    const goals = goalsResponseSchema.parse((await ana.get('/api/goals')).body);
    expect(goals.emergencyFund).toEqual({
      averageMonthlyExpenseCents: 300_000,
      suggestedTargetCents: 1_800_000,
    });
  });

  it('forecasts the cash balance through recurring entries', async () => {
    await account(ana, { balanceCents: 100_000 });
    const response = await ana.post('/api/recurring', {
      name: 'Aluguel',
      amountCents: -50_000,
      dayOfMonth: 31,
    });
    expect(response.status).toBe(201);
    const forecast = forecastSchema.parse((await ana.get('/api/forecast?days=60')).body);
    expect(forecast.hasRecurring).toBe(true);
    expect(forecast.points).toHaveLength(60);
    expect(forecast.startBalanceCents).toBe(100_000);
    expect(forecast.events.length).toBeGreaterThanOrEqual(1);
    expect(forecast.endBalanceCents).toBe(100_000 - 50_000 * forecast.events.length);
    expect((await ana.get('/api/forecast?days=45')).status).toBe(400);
  });

  it('counts unpaid card bills but assumes old ones paid without payment data', async () => {
    const days = { closingDay: 3, dueDay: 10 };
    const card = await account(ana, { type: 'CREDIT_CARD', name: 'Nubank', ...days });
    const open = openBill(todayIn(), days);
    const old = billOfMonth(addMonths(open.month, -3), days);
    await spend(card.id, -10_000, 'groceries', old.startDate);
    await spend(card.id, -2_500, 'groceries', open.startDate);
    const forecast = forecastSchema.parse((await ana.get('/api/forecast?days=60')).body);
    expect(forecast.events.filter((event) => event.kind === 'bill')).toEqual([
      expect.objectContaining({ date: open.dueDate, amountCents: -2_500, label: 'Nubank' }),
    ]);
  });

  it('schedules only what is left of a bill a confirmed advance already covered', async () => {
    const days = { closingDay: 3, dueDay: 10 };
    const card = await account(ana, { type: 'CREDIT_CARD', name: 'Nubank', ...days });
    const open = openBill(todayIn(), days);
    await spend(card.id, -10_000, 'groceries', open.startDate);
    // Paid ahead, before the open bill closes: the person marked it as a card payment.
    await spend(card.id, 4_000, 'card_payment', open.startDate);
    const forecast = forecastSchema.parse((await ana.get('/api/forecast?days=60')).body);
    expect(forecast.events.filter((event) => event.kind === 'bill')).toEqual([
      expect.objectContaining({ date: open.dueDate, amountCents: -6_000, label: 'Nubank' }),
    ]);
  });

  it('leaves other members’ private accounts out of net worth', async () => {
    await account(ana, { balanceCents: 500_000 });
    await account(ana, { type: 'CREDIT_CARD', name: 'Cartão', balanceCents: -120_000 });
    await account(ana, { name: 'Particular', balanceCents: 900_000, visibility: 'PRIVATE' });

    const forAna = netWorthSchema.parse((await ana.get('/api/net-worth')).body);
    expect(forAna).toMatchObject({
      assetsCents: 1_400_000,
      liabilitiesCents: 120_000,
      netCents: 1_280_000,
    });
    const forBia = netWorthSchema.parse((await bia.get('/api/net-worth')).body);
    expect(forBia).toMatchObject({ assetsCents: 500_000, netCents: 380_000 });
    expect(forBia.history.at(-1)?.netCents).toBe(380_000);
  });
});
