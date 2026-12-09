import {
  accountSchema,
  categorySchema,
  createInviteResponseSchema,
  importResultSchema,
  meResponseSchema,
  transactionPageSchema,
  transactionSchema,
} from '@facilitu/contracts';
import { ensureSystemCategories, lockTransferPairs, type Tx, withTenant } from '@facilitu/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  createTestApp,
  hasServices,
  type TestApp,
  TestClient,
  tokenFromUrl,
} from '../testing/test-app.js';
import { WEBHOOK_SECRET_HEADER } from './webhooks.controller.js';

const password = 'senha-forte-123';

describe.skipIf(!hasServices)('finance api (PostgreSQL + Redis)', () => {
  let t: TestApp;
  let ana: TestClient;
  let bia: TestClient;
  let workspaceId: string;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  beforeEach(async () => {
    await t.reset();
    ana = new TestClient(t.baseUrl);
    const signup = await ana.signup({
      name: 'Ana',
      email: 'ana@example.com',
      password,
      workspaceName: 'Casa',
    });
    workspaceId = meResponseSchema.parse(signup.body).workspace?.id ?? '';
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
  });

  async function account(client: TestClient, body: object) {
    const response = await client.post('/api/accounts', {
      type: 'CHECKING',
      name: 'Conta',
      ...body,
    });
    expect(response.status).toBe(201);
    return accountSchema.parse(response.body);
  }

  async function transaction(client: TestClient, body: object) {
    const response = await client.post('/api/transactions', {
      date: '2026-11-03',
      amountCents: -8990,
      description: 'Padaria Pão Quente',
      ...body,
    });
    expect(response.status).toBe(201);
    return transactionSchema.parse(response.body);
  }

  const page = async (client: TestClient, query = '') =>
    transactionPageSchema.parse((await client.get(`/api/transactions${query}`)).body);

  it('registers a MeuPluggy item once and queues its first sync', async () => {
    const itemId = '0f0e0d0c-0b0a-4908-8706-050403020100';
    const created = await ana.post('/api/connections', { itemId });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ status: 'PENDING', ownerName: 'Ana' });
    expect(t.jobs).toEqual([
      { name: 'syncConnection', data: [(created.body as { id: string }).id, 'INITIAL'] },
    ]);
    expect((await bia.post('/api/connections', { itemId })).body).toMatchObject({
      code: 'CONNECTION_EXISTS',
    });
  });

  it('authenticates Pluggy webhooks, stores each event once and queues a sync', async () => {
    const itemId = '0f0e0d0c-0b0a-4908-8706-050403020100';
    const connectionId = ((await ana.post('/api/connections', { itemId })).body as { id: string })
      .id;
    t.jobs.length = 0;
    const pluggy = new TestClient(t.baseUrl, null);
    const event = { event: 'transactions/created', eventId: 'ev-1', itemId };

    expect((await pluggy.post('/api/webhooks/pluggy', event)).status).toBe(401);
    const headers = { [WEBHOOK_SECRET_HEADER]: 'webhook-secret' };
    expect((await pluggy.post('/api/webhooks/pluggy', event, headers)).body).toEqual({
      status: 'accepted',
    });
    expect((await pluggy.post('/api/webhooks/pluggy', event, headers)).body).toEqual({
      status: 'duplicate',
    });
    expect(t.jobs).toEqual([{ name: 'syncConnection', data: [connectionId, 'WEBHOOK'] }]);

    await pluggy.post(
      '/api/webhooks/pluggy',
      { event: 'transactions/deleted', eventId: 'ev-2', itemId, transactionIds: ['p1'] },
      headers,
    );
    expect(t.jobs.at(-1)).toEqual({ name: 'deleteTransactions', data: [connectionId, ['p1']] });
  });

  it('removes a connection, its accounts and their rows when Pluggy deletes the item', async () => {
    const itemId = '0f0e0d0c-0b0a-4908-8706-050403020100';
    const connectionId = ((await ana.post('/api/connections', { itemId })).body as { id: string })
      .id;
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email: 'ana@example.com' } });
    await withTenant(t.prisma, { workspaceId, userId: null }, async (tx) => {
      const card = await tx.account.create({
        data: {
          workspaceId,
          ownerId: user.id,
          connectionId,
          externalId: 'card-1',
          source: 'PROVIDER',
          type: 'CREDIT_CARD',
          name: 'gold',
        },
      });
      await tx.transaction.create({
        data: {
          workspaceId,
          accountId: card.id,
          source: 'PROVIDER',
          externalId: 'p1',
          date: new Date('2026-11-01'),
          amountCents: -100n,
          descriptionRaw: 'x',
          description: 'x',
        },
      });
    });
    const pluggy = new TestClient(t.baseUrl, null);
    await pluggy.post(
      '/api/webhooks/pluggy',
      { event: 'item/deleted', eventId: 'ev-del', itemId },
      { [WEBHOOK_SECRET_HEADER]: 'webhook-secret' },
    );

    expect((await ana.get('/api/connections')).body).toEqual([]);
    expect((await ana.get('/api/accounts')).body).toEqual([]);
    expect((await ana.get('/api/cards')).body).toMatchObject({ cards: [] });
    expect((await page(ana)).items).toEqual([]);
  });

  it('hides a private account and its transactions from other members, totals included', async () => {
    const shared = await account(ana, { name: 'Conjunta' });
    const secret = await account(ana, { name: 'Reserva', visibility: 'PRIVATE' });
    await transaction(ana, { accountId: shared.id, amountCents: -1000 });
    await transaction(ana, { accountId: secret.id, amountCents: -50000 });

    expect((await page(ana)).totals.outCents).toBe(-51000);
    const seenByBia = await page(bia);
    expect(seenByBia.totals.outCents).toBe(-1000);
    expect(seenByBia.items).toHaveLength(1);
    const accounts = z.array(accountSchema).parse((await bia.get('/api/accounts')).body);
    expect(accounts.map((a) => a.name)).toEqual(['Conjunta']);
    expect((await bia.patch(`/api/accounts/${secret.id}`, { name: 'x' })).status).toBe(404);
    // Only the owner decides visibility.
    expect((await bia.patch(`/api/accounts/${shared.id}`, { visibility: 'PRIVATE' })).status).toBe(
      403,
    );
  });

  it('categorizes by hand, remembers the merchant and filters by category', async () => {
    const conta = await account(ana, {});
    const categories = z.array(categorySchema).parse((await ana.get('/api/categories')).body);
    const groceries = categories.find((c) => c.key === 'groceries');
    const first = await transaction(ana, {
      accountId: conta.id,
      description: 'PADARIA PAO QUENTE',
    });
    expect(first.categoryId).toBeNull();

    const patched = await ana.patch(`/api/transactions/${first.id}`, {
      categoryId: groceries?.id,
      tags: ['Casa', 'casa'],
      notes: 'café da manhã',
    });
    expect(transactionSchema.parse(patched.body)).toMatchObject({
      categorySource: 'USER',
      tags: ['casa'],
    });
    const second = await transaction(ana, {
      accountId: conta.id,
      description: 'Padaria Pao Quente',
    });
    expect(second).toMatchObject({ categoryId: groceries?.id, categorySource: 'MEMORY' });

    expect((await page(ana, `?categoryId=${groceries?.id ?? ''}`)).items).toHaveLength(2);
    expect((await page(ana, '?categoryId=none')).items).toHaveLength(0);

    const poupanca = await account(ana, { name: 'Poupança' });
    await transaction(ana, { accountId: poupanca.id, description: 'Livraria' });
    expect((await page(ana, `?categoryId=${groceries?.id ?? ''},none`)).items).toHaveLength(3);
    expect((await page(ana, `?accountId=${conta.id},${poupanca.id}`)).items).toHaveLength(3);
    expect((await page(ana, `?accountId=${poupanca.id}`)).items).toHaveLength(1);
    expect((await ana.get('/api/transactions?accountId=x,y')).status).toBe(400);
    expect((await page(ana, '?q=padaria&tag=casa')).items).toHaveLength(1);
  });

  it('gives every installment of a purchase the category set on one of them', async () => {
    const card = await account(ana, { type: 'CREDIT_CARD', name: 'Cartão' });
    const categories = z.array(categorySchema).parse((await ana.get('/api/categories')).body);
    const groceries = categories.find((c) => c.key === 'groceries');
    const clothing = categories.find((c) => c.key === 'clothing');
    const installments = await Promise.all(
      ['2026-09-10', '2026-10-10', '2026-11-03'].map((date, index) =>
        transaction(ana, {
          accountId: card.id,
          date,
          description: `LOJA AZUL PARC 0${String(index + 1)}/03`,
        }),
      ),
    );
    await transaction(ana, { accountId: card.id, description: 'Mercado Verde' });
    const idsIn = async (categoryId: string | undefined) =>
      (await page(ana, `?categoryId=${categoryId ?? ''}`)).items.map((row) => row.id).sort();
    const all = installments.map((row) => row.id).sort();

    await ana.patch(`/api/transactions/${installments[1]?.id ?? ''}`, {
      categoryId: groceries?.id,
    });
    expect(await idsIn(groceries?.id)).toEqual(all);

    await ana.post('/api/transactions/bulk', {
      ids: [installments[2]?.id],
      patch: { categoryId: clothing?.id },
    });
    expect(await idsIn(clothing?.id)).toEqual(all);
    expect(await idsIn(groceries?.id)).toEqual([]);
  });

  it('pages with a cursor', async () => {
    const conta = await account(ana, {});
    for (const day of ['01', '02', '03']) {
      await transaction(ana, { accountId: conta.id, date: `2026-11-${day}` });
    }
    const one = await page(ana, '?limit=2');
    expect(one.items.map((i) => i.date)).toEqual(['2026-11-03', '2026-11-02']);
    expect(one.totals.count).toBe(3);
    const two = await page(ana, `?limit=2&cursor=${one.nextCursor ?? ''}`);
    expect(two.items.map((i) => i.date)).toEqual(['2026-11-01']);
    expect(two.nextCursor).toBeNull();
  });

  it('splits and unsplits, keeping totals exact', async () => {
    const conta = await account(ana, {});
    const original = await transaction(ana, { accountId: conta.id, amountCents: -10000 });
    expect(
      (
        await ana.post(`/api/transactions/${original.id}/split`, {
          parts: [{ amountCents: -7000 }, { amountCents: -2000 }],
        })
      ).body,
    ).toMatchObject({ code: 'INVALID_SPLIT', params: { reason: 'SUM' } });

    const split = await ana.post(`/api/transactions/${original.id}/split`, {
      parts: [{ amountCents: -7000 }, { amountCents: -3000, description: 'Parte da Bia' }],
    });
    expect(split.status).toBe(200);
    const after = await page(ana);
    expect(after.items.map((i) => i.amountCents).sort((x, y) => x - y)).toEqual([-7000, -3000]);
    expect(after.totals.outCents).toBe(-10000);

    expect((await ana.delete(`/api/transactions/${original.id}/split`)).status).toBe(200);
    expect((await page(ana)).items.map((i) => i.id)).toEqual([original.id]);
  });

  it('takes the same fields on create and edit, money fields only on typed rows', async () => {
    const conta = await account(ana, {});
    const carteira = await account(ana, { type: 'CASH', name: 'Carteira' });
    const created = await transaction(ana, {
      accountId: conta.id,
      tags: ['Mercado'],
      notes: 'feira',
      ignored: true,
      taxDeductible: true,
      spentById: null,
    });
    expect(created).toMatchObject({
      tags: ['mercado'],
      notes: 'feira',
      ignored: true,
      taxDeductible: true,
      spentById: null,
    });

    const moved = await ana.patch(`/api/transactions/${created.id}`, {
      accountId: carteira.id,
      date: '2026-11-04',
      amountCents: -2324,
    });
    expect(moved.status).toBe(200);
    expect(transactionSchema.parse(moved.body)).toMatchObject({
      accountId: carteira.id,
      date: '2026-11-04',
      amountCents: -2324,
    });

    await ana.post(`/api/transactions/${created.id}/split`, {
      parts: [{ amountCents: -2000 }, { amountCents: -324 }],
    });
    expect(
      (await ana.patch(`/api/transactions/${created.id}`, { amountCents: -100 })).body,
    ).toMatchObject({ code: 'NOT_EDITABLE' });
  });

  it('applies bulk edits and rules to existing transactions', async () => {
    const conta = await account(ana, {});
    const a = await transaction(ana, { accountId: conta.id, description: 'UBER *TRIP' });
    const b = await transaction(ana, { accountId: conta.id, description: 'Uber Eats' });
    const categories = z.array(categorySchema).parse((await ana.get('/api/categories')).body);
    const ride = categories.find((c) => c.key === 'ride_hailing');

    const rule = await ana.post('/api/category-rules', { matchText: 'Uber', categoryId: ride?.id });
    expect(rule.body).toMatchObject({ updatedTransactions: 2, rule: { matchText: 'uber' } });

    const bulk = await ana.post('/api/transactions/bulk', {
      ids: [a.id, b.id],
      patch: { ignored: true, addTags: ['trabalho'] },
    });
    expect(bulk.body).toEqual({ updated: 2 });
    expect((await page(ana)).items).toHaveLength(0);
    const withIgnored = await page(ana, '?includeIgnored=true');
    expect(withIgnored.items.every((i) => i.tags.includes('trabalho'))).toBe(true);
    expect(withIgnored.totals.outCents).toBe(0);
  });

  it('keeps income categories off money out everywhere a category is set', async () => {
    const conta = await account(ana, {});
    const categories = z.array(categorySchema).parse((await ana.get('/api/categories')).body);
    const salary = categories.find((c) => c.key === 'salary');
    const groceries = categories.find((c) => c.key === 'groceries');
    const mismatch = { code: 'CATEGORY_KIND_MISMATCH' };

    const spent = await transaction(ana, { accountId: conta.id, amountCents: -5000 });
    expect(
      (
        await ana.post('/api/transactions', {
          accountId: conta.id,
          date: '2026-11-03',
          amountCents: -100,
          description: 'Mercado',
          categoryId: salary?.id,
        })
      ).body,
    ).toMatchObject(mismatch);
    expect(
      (await ana.patch(`/api/transactions/${spent.id}`, { categoryId: salary?.id })).body,
    ).toMatchObject(mismatch);

    // A refund (money in) may stay on an expense category: it nets against it.
    const refund = await transaction(ana, {
      accountId: conta.id,
      amountCents: 1200,
      categoryId: groceries?.id,
    });
    expect(refund.categoryId).toBe(groceries?.id);

    // Flipping money in to money out with an income category is refused.
    const pay = await transaction(ana, {
      accountId: conta.id,
      amountCents: 300000,
      categoryId: salary?.id,
    });
    expect(
      (await ana.patch(`/api/transactions/${pay.id}`, { amountCents: -300000 })).body,
    ).toMatchObject(mismatch);

    // Bulk: all or nothing.
    expect(
      (
        await ana.post('/api/transactions/bulk', {
          ids: [spent.id, pay.id],
          patch: { categoryId: salary?.id },
        })
      ).body,
    ).toMatchObject(mismatch);

    expect(
      (
        await ana.post(`/api/transactions/${spent.id}/split`, {
          parts: [
            { amountCents: -3000, categoryId: groceries?.id },
            { amountCents: -2000, categoryId: salary?.id },
          ],
        })
      ).body,
    ).toMatchObject(mismatch);

    // Rules skip rows the category does not fit.
    await transaction(ana, { accountId: conta.id, amountCents: -700, description: 'ACME LTDA' });
    await transaction(ana, { accountId: conta.id, amountCents: 900, description: 'ACME LTDA' });
    const rule = await ana.post('/api/category-rules', {
      matchText: 'acme',
      categoryId: salary?.id,
    });
    expect(rule.body).toMatchObject({ updatedTransactions: 1 });

    // Recurring entries have no refunds: both ways.
    expect(
      (
        await ana.post('/api/recurring', {
          name: 'Aluguel',
          amountCents: -150000,
          dayOfMonth: 5,
          categoryId: salary?.id,
        })
      ).body,
    ).toMatchObject(mismatch);
    expect(
      (
        await ana.post('/api/recurring', {
          name: 'Salário',
          amountCents: 500000,
          dayOfMonth: 5,
          categoryId: groceries?.id,
        })
      ).body,
    ).toMatchObject(mismatch);
  });

  it('still edits a row that broke the type rule before it existed, and lets it be fixed', async () => {
    const conta = await account(ana, {});
    const categories = z.array(categorySchema).parse((await ana.get('/api/categories')).body);
    const otherIncome = categories.find((c) => c.key === 'other_income');
    const fees = categories.find((c) => c.key === 'bank_fees');
    const row = await transaction(ana, { accountId: conta.id, amountCents: -21134 });
    // As the 18 provider rows in prod: money out with an income category, set before the rule.
    await t.prisma.transaction.update({
      where: { id: row.id },
      data: { categoryId: otherIncome?.id ?? null, categorySource: 'PROVIDER' },
    });

    // The forms send the category back unchanged with every save.
    const noted = await ana.patch(`/api/transactions/${row.id}`, {
      categoryId: otherIncome?.id,
      notes: 'limite convertido',
    });
    expect(noted.status).toBe(200);
    expect(transactionSchema.parse(noted.body)).toMatchObject({ notes: 'limite convertido' });

    const fixed = await ana.patch(`/api/transactions/${row.id}`, { categoryId: fees?.id });
    expect(fixed.status).toBe(200);
    expect(transactionSchema.parse(fixed.body).categoryId).toBe(fees?.id);
  });

  it('imports an OFX statement once, then reports duplicates', async () => {
    const card = await account(ana, { type: 'CREDIT_CARD', name: 'Cartão' });
    const ofx = [
      'OFXHEADER:100',
      'CHARSET:1252',
      '',
      '<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><BANKTRANLIST>',
      '<STMTTRN><DTPOSTED>20261102<TRNAMT>-55.90<FITID>n1<MEMO>NETFLIX.COM</STMTTRN>',
      '<STMTTRN><DTPOSTED>20261103<TRNAMT>-23.90<FITID>n2<MEMO>FARMÁCIA</STMTTRN>',
      '</BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>',
    ].join('\n');
    const upload = () => {
      const form = new FormData();
      form.set('accountId', card.id);
      // Windows-1252 bytes, as Brazilian banks write them.
      const bytes = Uint8Array.from(ofx, (char) => char.charCodeAt(0));
      form.set('file', new Blob([bytes]), 'fatura.ofx');
      return ana.upload('/api/imports', form);
    };

    const first = importResultSchema.parse((await upload()).body);
    expect(first.batch).toMatchObject({ format: 'OFX', importedRows: 2, duplicateRows: 0 });
    const rows = (await page(ana)).items;
    expect(rows.map((r) => r.descriptionRaw).sort()).toEqual(['FARMÁCIA', 'NETFLIX.COM']);
    const second = importResultSchema.parse((await upload()).body);
    expect(second.batch).toMatchObject({ importedRows: 0, duplicateRows: 2 });

    const form = new FormData();
    form.set('accountId', card.id);
    form.set('file', new Blob(['not a statement']), 'x.txt');
    expect((await ana.upload('/api/imports', form)).body).toMatchObject({
      code: 'IMPORT_UNREADABLE',
    });
  });

  it('never deadlocks a first import with a sync creating the same categories', async () => {
    // A fresh workspace has no system categories yet. The import creates them; while it runs, a
    // sync takes the transfer-pair lock and creates them too. Both take the lock first, so one
    // waits for the other instead of each holding what the other needs.
    const card = await account(ana, { type: 'CREDIT_CARD', name: 'Cartão' });
    const { workspaceId } = await t.prisma.account.findUniqueOrThrow({ where: { id: card.id } });
    const ofx = [
      'OFXHEADER:100',
      '',
      '<OFX><CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS><BANKTRANLIST>',
      '<STMTTRN><DTPOSTED>20261102<TRNAMT>-55.90<FITID>n1<MEMO>NETFLIX.COM</STMTTRN>',
      '</BANKTRANLIST></CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1></OFX>',
    ].join('\n');
    const original = t.prisma.tenant.bind(t.prisma);
    let sync: Promise<unknown> | undefined;
    t.prisma.tenant = ((scope, run, options) =>
      original(
        scope,
        (tx) => {
          const transaction = new Proxy(tx.transaction, {
            get(target, key, receiver) {
              if (key !== 'createMany') return Reflect.get(target, key, receiver) as unknown;
              return async (args: Parameters<typeof target.createMany>[0]) => {
                const created = await target.createMany(args);
                sync = withTenant(t.prisma, { workspaceId, userId: null }, async (other) => {
                  await lockTransferPairs(other, workspaceId);
                  await ensureSystemCategories(other, workspaceId);
                });
                await new Promise((resolve) => setTimeout(resolve, 300));
                return created;
              };
            },
          });
          return run(
            new Proxy(tx, {
              get: (target, key, receiver) =>
                key === 'transaction'
                  ? transaction
                  : (Reflect.get(target, key, receiver) as unknown),
            }) as Tx,
          );
        },
        options,
      )) as typeof t.prisma.tenant;
    try {
      const form = new FormData();
      form.set('accountId', card.id);
      form.set('file', new Blob([ofx]), 'fatura.ofx');
      const response = await ana.upload('/api/imports', form);
      expect(response.status).toBe(201);
      await expect(sync).resolves.toBeUndefined();
    } finally {
      t.prisma.tenant = original;
    }
  });

  it('exports the filtered list as a pt-BR CSV', async () => {
    const conta = await account(ana, { name: 'Conta; Nubank' });
    await transaction(ana, {
      accountId: conta.id,
      amountCents: -123456,
      description: '=HYPERLINK("x")',
    });
    const response = await ana.get('/api/transactions/export.csv');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toMatch(/attachment; filename=/);
    const [header, line] = response.text.replace(/^\uFEFF/, '').split('\r\n');
    expect(header).toBe('Data;Conta;Descrição;Categoria;Valor;Pessoa;Tags;Observações');
    expect(line).toBe(`03/11/2026;"Conta; Nubank";"'=HYPERLINK(""x"")";;-1234,56;Ana;;`);
  });

  it('exports the same list as an xlsx workbook', async () => {
    await account(ana, { name: 'Conta' });
    const response = await ana.get('/api/transactions/export.xlsx');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('spreadsheetml');
    expect(response.headers.get('content-disposition')).toMatch(/\.xlsx"$/);
  });

  it('lets viewers read but not write', async () => {
    const detail = await ana.get('/api/workspace');
    const biaId = (detail.body as { members: { userId: string; email: string }[] }).members.find(
      (m) => m.email === 'bia@example.com',
    )?.userId;
    await ana.patch(`/api/workspace/members/${biaId ?? ''}`, { role: 'VIEWER' });
    await bia.post('/api/auth/refresh');
    expect((await bia.get('/api/transactions')).status).toBe(200);
    expect((await bia.post('/api/accounts', { type: 'CASH', name: 'x' })).status).toBe(403);
  });

  it('keeps provider rows from being deleted by hand', async () => {
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email: 'ana@example.com' } });
    const row = await withTenant(t.prisma, { workspaceId, userId: null }, async (tx) => {
      const acc = await tx.account.create({
        data: {
          workspaceId,
          ownerId: user.id,
          source: 'PROVIDER',
          type: 'CHECKING',
          name: 'Banco',
        },
      });
      return tx.transaction.create({
        data: {
          workspaceId,
          accountId: acc.id,
          source: 'PROVIDER',
          externalId: 'p1',
          date: new Date('2026-11-01'),
          amountCents: -100n,
          descriptionRaw: 'x',
          description: 'x',
        },
      });
    });
    expect((await ana.delete(`/api/transactions/${row.id}`)).body).toMatchObject({
      code: 'NOT_EDITABLE',
    });
  });
});
