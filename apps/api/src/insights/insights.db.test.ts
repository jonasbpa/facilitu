import {
  accountSchema,
  categorySchema,
  irpfSchema,
  meResponseSchema,
  monthlyReportSchema,
  monthSummarySchema,
  notificationsResponseSchema,
  transactionSchema,
} from '@facilitu/contracts';
import { withTenant } from '@facilitu/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createTestApp, hasServices, type TestApp, TestClient } from '../testing/test-app.js';

describe.skipIf(!hasServices)('insights api (PostgreSQL + Redis)', () => {
  let t: TestApp;
  let ana: TestClient;
  let workspaceId: string;
  let userId: string;
  let categories: Map<string, string>;
  let accountId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });
  beforeEach(async () => {
    await t.reset();
    ana = new TestClient(t.baseUrl);
    const me = meResponseSchema.parse(
      (
        await ana.post('/api/auth/signup', {
          name: 'Ana',
          email: 'ana@example.com',
          password: 'senha-forte-123',
          workspaceName: 'Casa',
        })
      ).body,
    );
    workspaceId = me.workspace?.id ?? '';
    userId = me.user.id;
    const list = z.array(categorySchema).parse((await ana.get('/api/categories')).body);
    categories = new Map(list.map((category) => [category.key ?? category.id, category.id]));
    accountId = accountSchema.parse(
      (await ana.post('/api/accounts', { type: 'CHECKING', name: 'Conta' })).body,
    ).id;
  });

  async function add(date: string, amountCents: number, description: string, key?: string) {
    const response = await ana.post('/api/transactions', {
      accountId,
      date,
      amountCents,
      description,
      ...(key ? { categoryId: categories.get(key) } : {}),
    });
    expect(response.status).toBe(201);
    return transactionSchema.parse(response.body);
  }

  it('summarizes a month by category, person and trend', async () => {
    await add('2026-10-05', 500_000, 'Salário', 'salary');
    await add('2026-10-06', -30_000, 'Restaurante', 'eating_out');
    await add('2026-10-07', -20_000, 'iFood', 'delivery');
    await add('2026-10-08', -10_000, 'Mercado', 'groceries');
    await add('2026-09-08', -40_000, 'Mercado', 'groceries');
    const summary = monthSummarySchema.parse(
      (await ana.get('/api/insights/summary?month=2026-10')).body,
    );
    expect(summary).toMatchObject({ inCents: 500_000, outCents: 60_000 });
    expect(summary.byCategory).toEqual([
      { categoryId: categories.get('eating_out'), outCents: 50_000 },
      { categoryId: categories.get('groceries'), outCents: 10_000 },
    ]);
    expect(summary.byPerson).toEqual([{ userId, outCents: 60_000 }]);
    expect(summary.previous.outCents).toBe(40_000);
    expect(summary.trend).toHaveLength(12);
    expect(summary.trend.at(-1)).toEqual({ month: '2026-10', inCents: 500_000, outCents: 60_000 });
    // Rows typed with a category still get a merchant, so they rank among the merchants.
    expect(summary.topMerchants.map((merchant) => merchant.description)).toEqual([
      'Restaurante',
      'iFood',
      'Mercado',
    ]);
  });

  it('summarizes a custom period against the span of the same size before', async () => {
    await add('2026-08-20', -5_000, 'Mercado', 'groceries');
    await add('2026-09-05', -40_000, 'Mercado', 'groceries');
    await add('2026-10-06', -30_000, 'Restaurante', 'eating_out');
    await add('2026-11-02', -99_000, 'Fora do período', 'groceries');
    const summary = monthSummarySchema.parse(
      (await ana.get('/api/insights/summary?from=2026-09-01&to=2026-10-31')).body,
    );
    expect(summary).toMatchObject({
      month: '2026-10',
      period: { from: '2026-09-01', to: '2026-10-31' },
      previousPeriod: { from: '2026-07-01', to: '2026-08-31' },
      outCents: 70_000,
      previous: { inCents: 0, outCents: 5_000 },
    });
    const year = monthSummarySchema.parse((await ana.get('/api/insights/summary?year=2026')).body);
    expect(year.period).toEqual({ from: '2026-01-01', to: '2026-12-31' });
    expect(year.outCents).toBe(174_000);
    expect(year.trend.at(-1)?.month).toBe('2026-12');
    // Ten whole years is the longest period; twelve is refused.
    const tenYears = await ana.get('/api/insights/summary?from=2017-01-01&to=2026-12-31');
    expect(tenYears.status).toBe(200);
    const twelveYears = await ana.get('/api/insights/summary?from=2015-01-01&to=2026-12-31');
    expect(twelveYears.status).toBe(400);
  });

  it('rejects a period that ends before it starts', async () => {
    const response = await ana.get('/api/insights/summary?from=2026-10-31&to=2026-10-01');
    expect(response.status).toBe(400);
  });

  it('keeps uncategorized spending apart from uncategorized income', async () => {
    await add('2026-10-05', 500_000, 'Salário');
    await add('2026-10-06', -30_000, 'Restaurante');
    await add('2026-10-07', -10_000, 'Mercado', 'groceries');
    await add('2026-10-08', 4_000, 'Estorno do mercado', 'groceries');
    const summary = monthSummarySchema.parse(
      (await ana.get('/api/insights/summary?month=2026-10')).body,
    );
    expect(summary.byCategory).toEqual([
      { categoryId: null, outCents: 30_000 },
      // A refund nets against its category.
      { categoryId: categories.get('groceries'), outCents: 6_000 },
    ]);
  });

  it('reports fees paid in the month', async () => {
    await add('2026-10-06', -380, 'IOF compra internacional');
    await add('2026-10-07', -1_590, 'Tarifa de manutenção');
    const report = monthlyReportSchema.parse(
      (await ana.get('/api/insights/report?month=2026-10')).body,
    );
    expect(report.fees.sort((a, b) => a.kind.localeCompare(b.kind))).toEqual([
      { kind: 'BANK_FEE', totalCents: 1_590, count: 1 },
      { kind: 'IOF', totalCents: 380, count: 1 },
    ]);
    expect(report.budgets?.month).toBe('2026-10');
    const quarter = monthlyReportSchema.parse(
      (await ana.get('/api/insights/report?from=2026-08-01&to=2026-10-31')).body,
    );
    // Budgets are monthly limits: a longer period has none to compare with.
    expect(quarter.budgets).toBeNull();
    expect(quarter.fees).toHaveLength(2);
  });

  it('lists deductible expenses and likely ones for the IRPF, and exports them', async () => {
    const consulta = await add('2025-03-10', -35_000, 'Consulta', 'health');
    const escola = await add('2025-04-10', -120_000, 'Escola', 'education');
    await add('2025-04-11', -5_000, 'Farmácia', 'pharmacy');
    await ana.patch(`/api/transactions/${consulta.id}`, { taxDeductible: true });

    const irpf = irpfSchema.parse((await ana.get('/api/insights/irpf?year=2025')).body);
    expect(irpf.totalCents).toBe(35_000);
    expect(irpf.items.map((row) => row.description)).toEqual(['Consulta']);
    expect(irpf.candidates.map((row) => row.description)).toEqual(['Escola']);

    const csv = await ana.get('/api/insights/irpf/export.csv?year=2025');
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Consulta');
    expect(csv.text).not.toContain('Escola');

    // Saying no settles it: the row leaves the candidates without becoming deductible.
    await ana.post('/api/transactions/bulk', { ids: [escola.id], patch: { taxDeductible: false } });
    const settled = irpfSchema.parse((await ana.get('/api/insights/irpf?year=2025')).body);
    expect(settled.candidates).toEqual([]);
    expect(settled.totalCents).toBe(35_000);

    // Unmarking goes back to "not reviewed", so the expense is a candidate again.
    await ana.post('/api/transactions/bulk', {
      ids: [consulta.id],
      patch: { taxDeductible: null },
    });
    const unmarked = irpfSchema.parse((await ana.get('/api/insights/irpf?year=2025')).body);
    expect(unmarked.candidates.map((row) => row.description)).toEqual(['Consulta']);
  });

  it('lists only the member’s notifications and marks them read', async () => {
    await withTenant(t.prisma, { workspaceId, userId: null }, (tx) =>
      tx.notification.create({
        data: {
          workspaceId,
          userId,
          kind: 'FEE_CHARGED',
          dedupeKey: 'fee:1',
          params: { kind: 'IOF', amountCents: 380 },
        },
      }),
    );
    let list = notificationsResponseSchema.parse((await ana.get('/api/notifications')).body);
    expect(list.unreadCount).toBe(1);
    expect(list.items[0]).toMatchObject({ kind: 'FEE_CHARGED', read: false });
    expect((await ana.post('/api/notifications/read', {})).status).toBe(204);
    list = notificationsResponseSchema.parse((await ana.get('/api/notifications')).body);
    expect(list.unreadCount).toBe(0);
  });

  it('saves email preferences and queues alerts after edits', async () => {
    const me = meResponseSchema.parse(
      (await ana.patch('/api/auth/preferences', { monthlyReportEmail: false })).body,
    );
    expect(me.user).toMatchObject({ notifyByEmail: true, monthlyReportEmail: false });
    await add('2026-10-06', -1_000, 'Café');
    expect(t.jobs.some((job) => job.name === 'evaluateAlerts')).toBe(true);
  });
});
