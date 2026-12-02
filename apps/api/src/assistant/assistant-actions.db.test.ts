import {
  accountSchema,
  type AiAction,
  aiActionSchema,
  aiConversationDetailSchema,
  type AiStreamEvent,
  aiStreamEventSchema,
  budgetOverviewSchema,
  categorySchema,
  createInviteResponseSchema,
  goalsResponseSchema,
  recurringEntrySchema,
  transactionPageSchema,
  transactionSchema,
} from '@facilitu/contracts';
import type { LlmToolCall } from '@facilitu/llm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createTestApp, hasServices, type TestApp, TestClient } from '../testing/test-app.js';

const KEY = 'sk-household-key-1234';

function events(text: string): AiStreamEvent[] {
  return text
    .split('\n\n')
    .filter((chunk) => chunk.startsWith('data: '))
    .map((chunk) => aiStreamEventSchema.parse(JSON.parse(chunk.slice('data: '.length))));
}

describe.skipIf(!hasServices)('assistant proposals (PostgreSQL + Redis)', () => {
  let t: TestApp;
  let ana: TestClient;
  let bia: TestClient;

  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.close();
  });

  beforeEach(async () => {
    await t.reset();
    t.llm.models = ['model-a'];
    t.llm.listModels = () => Promise.resolve(t.llm.models);
    ana = new TestClient(t.baseUrl);
    await ana.post('/api/auth/signup', {
      name: 'Ana',
      email: 'ana@example.com',
      password: 'senha-forte-123',
      workspaceName: 'Casa',
    });
    const invite = createInviteResponseSchema.parse(
      (await ana.post('/api/workspace/invites', { email: 'bia@example.com', role: 'MEMBER' })).body,
    );
    bia = new TestClient(t.baseUrl);
    await bia.post('/api/auth/signup', {
      name: 'Bia',
      email: 'bia@example.com',
      password: 'senha-forte-123',
      inviteToken: invite.url.split('/').pop() ?? '',
    });
    await ana.request('PUT', '/api/assistant/credentials/ANTHROPIC', {
      apiKey: KEY,
      model: 'model-a',
    });
    await ana.request('PATCH', '/api/assistant/settings', { provider: 'ANTHROPIC' });
  });

  /** One answer that runs these tool calls in order; returns their outputs and the proposals. */
  async function answer(client: TestClient, calls: LlmToolCall[]) {
    const outputs: { content: string; isError: boolean }[] = [];
    t.llm.chat = async (request) => {
      for (const call of calls) outputs.push(await request.runTool(call));
      return { text: 'Pronto', stop: 'end', usage: { inputTokens: 1, outputTokens: 1 } };
    };
    const response = await client.post('/api/assistant/messages', { content: 'Faça isso' });
    const done = events(response.text).find((event) => event.type === 'done');
    const actions = done?.type === 'done' ? done.message.actions : [];
    return { outputs, actions };
  }

  async function categories() {
    return z.array(categorySchema).parse((await ana.get('/api/categories')).body);
  }

  const confirm = async (client: TestClient, action: AiAction, body: object = {}) => {
    const response = await client.post(`/api/assistant/actions/${action.id}/confirm`, body);
    return { status: response.status, body: response.body };
  };

  it('writes nothing until the member confirms, then applies and undoes a budget', async () => {
    const { outputs, actions } = await answer(ana, [
      {
        name: 'propose_budget',
        input: { action: 'set', category: 'Mercado', limitBrl: 800 },
      },
    ]);
    expect(outputs[0]?.isError).toBe(false);
    expect(actions).toHaveLength(1);
    const [action] = actions;
    if (!action) throw new Error('no proposal');
    expect(action).toMatchObject({
      kind: 'BUDGET_SET',
      status: 'PROPOSED',
      subject: { type: 'category', key: 'groceries' },
      fields: [{ field: 'limit', before: null, after: { type: 'money', cents: 80_000 } }],
    });
    // Nothing written yet.
    expect(budgetOverviewSchema.parse((await ana.get('/api/budgets')).body).budgets).toHaveLength(
      0,
    );

    // Only the member who asked decides.
    expect((await confirm(bia, action)).status).toBe(404);

    const applied = aiActionSchema.parse((await confirm(ana, action)).body);
    expect(applied.status).toBe('APPLIED');
    expect(applied.undoUntil).not.toBeNull();
    expect(budgetOverviewSchema.parse((await ana.get('/api/budgets')).body).budgets).toMatchObject([
      { amountCents: 80_000 },
    ]);
    // A second click finds it decided.
    expect((await confirm(ana, action)).body).toMatchObject({ code: 'ASSISTANT_ACTION_CLOSED' });

    const undone = aiActionSchema.parse(
      (await ana.post(`/api/assistant/actions/${action.id}/undo`, {})).body,
    );
    expect(undone.status).toBe('UNDONE');
    expect(budgetOverviewSchema.parse((await ana.get('/api/budgets')).body).budgets).toHaveLength(
      0,
    );

    // The conversation shows the card with its status, and the next question tells the model.
    const conversation = await t.prisma.aiConversation.findFirstOrThrow();
    const detail = aiConversationDetailSchema.parse(
      (await ana.get(`/api/assistant/conversations/${conversation.id}`)).body,
    );
    expect(detail.messages.at(-1)?.actions.map((item) => item.status)).toEqual(['UNDONE']);
  });

  it('creates, changes and removes recurring entries, refusing a stale change', async () => {
    const created = await answer(ana, [
      {
        name: 'propose_recurring',
        input: {
          action: 'create',
          ref: null,
          name: 'Aluguel',
          amountBrl: 1500,
          direction: 'out',
          dayOfMonth: 5,
          category: 'Aluguel e condomínio',
          account: null,
          startMonth: null,
          endMonth: null,
        },
      },
    ]);
    const [create] = created.actions;
    if (!create) throw new Error('no proposal');
    expect(aiActionSchema.parse((await confirm(ana, create)).body).status).toBe('APPLIED');
    const [entry] = z.array(recurringEntrySchema).parse((await ana.get('/api/recurring')).body);
    expect(entry).toMatchObject({ name: 'Aluguel', amountCents: -150_000, dayOfMonth: 5 });

    // An income category on an expense is refused before any card is shown.
    const wrong = await answer(ana, [
      { name: 'list_recurring', input: {} },
      {
        name: 'propose_recurring',
        input: { action: 'update', ref: 'r1', category: 'Salário' },
      },
    ]);
    expect(wrong.outputs[1]?.isError).toBe(true);
    expect(wrong.actions).toHaveLength(0);

    const changed = await answer(ana, [
      { name: 'list_recurring', input: {} },
      { name: 'propose_recurring', input: { action: 'update', ref: 'r1', amountBrl: 1600 } },
    ]);
    const [update] = changed.actions;
    if (!update || !entry) throw new Error('no proposal');
    // Someone edits the entry before the click: the proposal no longer applies.
    await ana.patch(`/api/recurring/${entry.id}`, { dayOfMonth: 6 });
    expect(aiActionSchema.parse((await confirm(ana, update)).body)).toMatchObject({
      status: 'FAILED',
      errorCode: 'ASSISTANT_ACTION_STALE',
    });

    const removed = await answer(ana, [
      { name: 'list_recurring', input: {} },
      { name: 'propose_recurring', input: { action: 'remove', ref: 'r1' } },
    ]);
    const [remove] = removed.actions;
    if (!remove) throw new Error('no proposal');
    expect(aiActionSchema.parse((await confirm(ana, remove)).body).status).toBe('APPLIED');
    expect((await ana.get('/api/recurring')).body).toEqual([]);
    await ana.post(`/api/assistant/actions/${remove.id}/undo`, {});
    expect(
      z.array(recurringEntrySchema).parse((await ana.get('/api/recurring')).body),
    ).toMatchObject([{ name: 'Aluguel', amountCents: -150_000, dayOfMonth: 6 }]);
  });

  it('creates, archives and deletes goals, and a deleted goal comes back on undo', async () => {
    const created = await answer(ana, [
      {
        name: 'propose_goal',
        input: { action: 'create', name: 'Viagem', targetBrl: 6000, savedBrl: 500 },
      },
    ]);
    const [create] = created.actions;
    if (!create) throw new Error('no proposal');
    await confirm(ana, create);
    const list = async () => goalsResponseSchema.parse((await ana.get('/api/goals')).body).goals;
    expect(await list()).toMatchObject([
      { name: 'Viagem', targetCents: 600_000, savedCents: 50_000 },
    ]);

    const removed = await answer(ana, [
      { name: 'list_goals', input: {} },
      { name: 'propose_goal', input: { action: 'remove', ref: 'g1' } },
    ]);
    const [remove] = removed.actions;
    if (!remove) throw new Error('no proposal');
    await confirm(ana, remove);
    expect(await list()).toHaveLength(0);
    expect(
      aiActionSchema.parse((await ana.post(`/api/assistant/actions/${remove.id}/undo`, {})).body)
        .status,
    ).toBe('UNDONE');
    expect(await list()).toMatchObject([
      { name: 'Viagem', targetCents: 600_000, savedCents: 50_000 },
    ]);
  });

  it('undoes a deleted goal once, even when undo arrives twice at the same time', async () => {
    const created = await answer(ana, [
      { name: 'propose_goal', input: { action: 'create', name: 'Carro', targetBrl: 30000 } },
    ]);
    const [create] = created.actions;
    if (!create) throw new Error('no proposal');
    await confirm(ana, create);
    const removed = await answer(ana, [
      { name: 'list_goals', input: {} },
      { name: 'propose_goal', input: { action: 'remove', ref: 'g1' } },
    ]);
    const [remove] = removed.actions;
    if (!remove) throw new Error('no proposal');
    await confirm(ana, remove);

    const undos = await Promise.all(
      [1, 2].map(() => ana.post(`/api/assistant/actions/${remove.id}/undo`, {})),
    );
    expect(undos.map((response) => response.status).sort()).toEqual([200, 409]);
    expect(goalsResponseSchema.parse((await ana.get('/api/goals')).body).goals).toHaveLength(1);
  });

  it('recategorizes found transactions, keeps the type rule, and undoes it', async () => {
    const conta = accountSchema.parse(
      (await ana.post('/api/accounts', { type: 'CHECKING', name: 'Conta' })).body,
    );
    const all = await categories();
    const leisure = all.find((c) => c.key === 'leisure');
    const rows = [];
    for (const description of ['iFood 1', 'iFood 2']) {
      rows.push(
        transactionSchema.parse(
          (
            await ana.post('/api/transactions', {
              accountId: conta.id,
              date: '2026-11-03',
              amountCents: -4000,
              description,
              categoryId: leisure?.id,
            })
          ).body,
        ),
      );
    }

    const refused = await answer(ana, [
      {
        name: 'propose_category_change',
        input: { transactions: null, filter: { text: 'ifood' }, category: 'Salário' },
      },
    ]);
    expect(refused.outputs[0]).toMatchObject({ isError: true });

    const proposed = await answer(ana, [
      {
        name: 'search_transactions',
        input: { text: 'ifood' },
      },
      {
        name: 'propose_category_change',
        input: { transactions: ['t1', 't2'], filter: null, category: 'Delivery' },
      },
    ]);
    const [change] = proposed.actions;
    if (!change) throw new Error('no proposal');
    expect(change).toMatchObject({
      kind: 'TRANSACTION_CATEGORY',
      transactionCount: 2,
      asks: { rememberMerchant: true },
      fields: [{ field: 'category', before: { key: 'leisure' }, after: { key: 'delivery' } }],
    });
    await confirm(ana, change, { rememberMerchant: false });
    const page = transactionPageSchema.parse((await ana.get('/api/transactions')).body);
    const delivery = all.find((c) => c.key === 'delivery')?.id;
    expect(page.items.every((row) => row.categoryId === delivery)).toBe(true);
    expect(await t.prisma.merchantMemory.count()).toBe(0);

    await ana.post(`/api/assistant/actions/${change.id}/undo`, {});
    const back = transactionPageSchema.parse((await ana.get('/api/transactions')).body);
    expect(back.items.every((row) => row.categoryId === leisure?.id)).toBe(true);
    expect(rows).toHaveLength(2);
  });

  it('creates a rule with its backfill and takes both back on undo', async () => {
    const conta = accountSchema.parse(
      (await ana.post('/api/accounts', { type: 'CHECKING', name: 'Conta' })).body,
    );
    await ana.post('/api/transactions', {
      accountId: conta.id,
      date: '2026-11-03',
      amountCents: -2500,
      description: 'UBER *TRIP',
    });
    const { actions } = await answer(ana, [
      {
        name: 'propose_category_rule',
        input: { text: 'uber', category: 'Aplicativos de transporte', account: null },
      },
    ]);
    const [rule] = actions;
    if (!rule) throw new Error(`no proposal`);
    expect(rule).toMatchObject({ matchCount: 1, asks: { applyToExisting: true } });
    await confirm(ana, rule);
    expect(await t.prisma.categoryRule.count()).toBe(1);
    expect((await t.prisma.transaction.findFirstOrThrow()).categorySource).toBe('RULE');
    await ana.post(`/api/assistant/actions/${rule.id}/undo`, {});
    expect(await t.prisma.categoryRule.count()).toBe(0);
    expect((await t.prisma.transaction.findFirstOrThrow()).categoryId).toBeNull();
  });

  it('caps proposals per answer and drops them when the answer is abandoned', async () => {
    const call = (limitBrl: number): LlmToolCall => ({
      name: 'propose_budget',
      input: { action: 'set', category: 'Mercado', limitBrl },
    });
    const { outputs, actions } = await answer(ana, [call(1), call(2), call(3), call(4)]);
    expect(outputs.map((output) => output.isError)).toEqual([false, false, false, true]);
    expect(actions).toHaveLength(3);

    t.llm.chat = async (request) => {
      await request.runTool(call(5));
      throw new Error('boom');
    };
    await ana.post('/api/assistant/messages', { content: 'De novo' });
    expect(await t.prisma.assistantAction.count()).toBe(3);
  });

  it('can be discarded, and a discarded proposal cannot be applied', async () => {
    const { actions } = await answer(ana, [
      { name: 'propose_budget', input: { action: 'set', category: 'Mercado', limitBrl: 100 } },
    ]);
    const [action] = actions;
    if (!action) throw new Error('no proposal');
    expect(
      aiActionSchema.parse((await ana.post(`/api/assistant/actions/${action.id}/discard`, {})).body)
        .status,
    ).toBe('DISCARDED');
    expect((await confirm(ana, action)).body).toMatchObject({ code: 'ASSISTANT_ACTION_CLOSED' });
  });

  it('simulates a card purchase without writing anything', async () => {
    await ana.post('/api/accounts', {
      type: 'CREDIT_CARD',
      name: 'Nubank',
      closingDay: 13,
      dueDay: 20,
    });
    const { outputs } = await answer(ana, [
      {
        name: 'simulate_purchase',
        input: { card: 'Nubank', amountBrl: 1200, installments: 3, date: '2026-11-13' },
      },
    ]);
    const result = JSON.parse(outputs[0]?.content ?? '{}') as {
      installments: { billMonth: string; installmentBrl: number }[];
    };
    expect(result.installments).toMatchObject([
      { billMonth: '2026-12', installmentBrl: 400 },
      { billMonth: '2027-01', installmentBrl: 400 },
      { billMonth: '2027-02', installmentBrl: 400 },
    ]);
  });
});
