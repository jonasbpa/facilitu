import {
  accountSchema,
  aiConversationDetailSchema,
  aiConversationSchema,
  aiSettingsSchema,
  type AiStreamEvent,
  aiStreamEventSchema,
  createInviteResponseSchema,
  meResponseSchema,
} from '@facilitu/contracts';
import { LlmError, type LlmChatRequest } from '@facilitu/llm';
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

describe.skipIf(!hasServices)('assistant api (PostgreSQL + Redis)', () => {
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

  async function join(email: string, role: 'MEMBER' | 'VIEWER'): Promise<TestClient> {
    const invite = createInviteResponseSchema.parse(
      (await ana.post('/api/workspace/invites', { email, role })).body,
    );
    const client = new TestClient(t.baseUrl);
    await client.post('/api/auth/signup', {
      name: email,
      email,
      password: 'senha-forte-123',
      inviteToken: invite.url.split('/').pop() ?? '',
    });
    return client;
  }

  async function activate(): Promise<void> {
    expect(
      (
        await ana.request('PUT', '/api/assistant/credentials/ANTHROPIC', {
          apiKey: KEY,
          model: 'model-a',
        })
      ).status,
    ).toBe(200);
    expect(
      (await ana.request('PATCH', '/api/assistant/settings', { provider: 'ANTHROPIC' })).status,
    ).toBe(200);
  }

  async function chatAs(client: TestClient, content: string, conversationId?: string) {
    const response = await client.post('/api/assistant/messages', {
      content,
      ...(conversationId ? { conversationId } : {}),
    });
    return { status: response.status, events: events(response.text), body: response.body };
  }

  beforeEach(async () => {
    await t.reset();
    t.llm.models = ['model-a', 'model-b'];
    t.llm.listModels = () => Promise.resolve(t.llm.models);
    t.llm.chat = () =>
      Promise.resolve({
        text: 'Resposta',
        stop: 'end',
        usage: { inputTokens: 5, outputTokens: 7 },
      });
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
    bia = await join('bia@example.com', 'MEMBER');
  });

  describe('settings', () => {
    it('starts off, for everyone', async () => {
      const settings = aiSettingsSchema.parse((await ana.get('/api/assistant/settings')).body);
      expect(settings).toMatchObject({
        available: true,
        provider: null,
        model: null,
        categorizationEnabled: false,
        credentials: [],
      });
    });

    it('seals the key: never returned, never stored in the clear, reusable by the server', async () => {
      await activate();
      const response = await ana.get('/api/assistant/settings');
      expect(response.text).not.toContain(KEY);
      const settings = aiSettingsSchema.parse(response.body);
      expect(settings.credentials).toEqual([
        expect.objectContaining({ provider: 'ANTHROPIC', model: 'model-a', keyHint: '1234' }),
      ]);

      const stored = await t.prisma.aiCredential.findFirstOrThrow();
      expect(stored.sealedKey).not.toContain(KEY);

      t.llm.keysUsed.length = 0;
      await chatAs(ana, 'Quanto gastei?');
      expect(t.llm.keysUsed).toEqual([KEY]);
    });

    it('shows members where questions go, but no keys', async () => {
      await activate();
      const settings = aiSettingsSchema.parse((await bia.get('/api/assistant/settings')).body);
      expect(settings).toMatchObject({
        provider: 'ANTHROPIC',
        model: 'model-a',
        credentials: [],
      });
    });

    it('only admins change anything', async () => {
      await activate();
      const asBia = [
        await bia.request('PUT', '/api/assistant/credentials/OPENAI', {
          apiKey: KEY,
          model: 'model-a',
        }),
        await bia.request('PATCH', '/api/assistant/settings', { provider: null }),
        await bia.request('DELETE', '/api/assistant/credentials/ANTHROPIC'),
        await bia.get('/api/assistant/credentials/ANTHROPIC/models'),
      ];
      expect(asBia.map((response) => response.status)).toEqual([403, 403, 403, 403]);
    });

    it('refuses a key the provider refuses, and a model it does not have', async () => {
      t.llm.listModels = () => Promise.reject(new LlmError('INVALID_KEY'));
      const bad = await ana.request('PUT', '/api/assistant/credentials/OPENAI', {
        apiKey: KEY,
        model: 'model-a',
      });
      expect(bad.status).toBe(422);
      expect(bad.body).toMatchObject({ code: 'AI_INVALID_KEY' });

      t.llm.listModels = () => Promise.resolve(['model-a']);
      const unknown = await ana.request('PUT', '/api/assistant/credentials/OPENAI', {
        apiKey: KEY,
        model: 'model-z',
      });
      expect(unknown.body).toMatchObject({ code: 'AI_MODEL_UNAVAILABLE' });
      expect(await t.prisma.aiCredential.count()).toBe(0);
    });

    it('changes the model of a saved key without asking for the key again', async () => {
      await activate();
      const response = await ana.request('PUT', '/api/assistant/credentials/ANTHROPIC', {
        model: 'model-b',
      });
      expect(aiSettingsSchema.parse(response.body).model).toBe('model-b');
      const { keyHint } = await t.prisma.aiCredential.findFirstOrThrow();
      expect(keyHint).toBe('1234');
    });

    it('cannot pick a provider without a key', async () => {
      const response = await ana.request('PATCH', '/api/assistant/settings', {
        provider: 'OPENAI',
      });
      expect(response.body).toMatchObject({ code: 'AI_NOT_CONFIGURED' });
    });

    it('removing the key in use turns the AI off', async () => {
      await activate();
      await ana.request('PATCH', '/api/assistant/settings', { categorizationEnabled: true });
      const settings = aiSettingsSchema.parse(
        (await ana.request('DELETE', '/api/assistant/credentials/ANTHROPIC')).body,
      );
      expect(settings).toMatchObject({
        provider: null,
        categorizationEnabled: false,
        credentials: [],
      });
    });

    it('turning categorization on queues the backlog once', async () => {
      await activate();
      await ana.request('PATCH', '/api/assistant/settings', { categorizationEnabled: true });
      await ana.request('PATCH', '/api/assistant/settings', { categorizationEnabled: true });
      expect(t.jobs.filter((job) => job.name === 'categorizeWithLlm')).toEqual([
        { name: 'categorizeWithLlm', data: [workspaceId] },
      ]);
    });

    it('a new key clears a failed categorization and tries again', async () => {
      await activate();
      await ana.request('PATCH', '/api/assistant/settings', { categorizationEnabled: true });
      await t.prisma.aiSettings.update({
        where: { workspaceId },
        data: { categorizationErrorCode: 'AI_INVALID_KEY' },
      });
      t.jobs.length = 0;
      const settings = aiSettingsSchema.parse(
        (
          await ana.request('PUT', '/api/assistant/credentials/ANTHROPIC', {
            apiKey: 'sk-another-key-5678',
            model: 'model-a',
          })
        ).body,
      );
      expect(settings.categorizationErrorCode).toBeNull();
      expect(t.jobs.map((job) => job.name)).toEqual(['categorizeWithLlm']);
    });

    it('turning the provider off stops categorization', async () => {
      await activate();
      await ana.request('PATCH', '/api/assistant/settings', { categorizationEnabled: true });
      const settings = aiSettingsSchema.parse(
        (await ana.request('PATCH', '/api/assistant/settings', { provider: null })).body,
      );
      expect(settings.categorizationEnabled).toBe(false);
    });
  });

  describe('asking', () => {
    it('answers only when the household turned it on', async () => {
      const response = await ana.post('/api/assistant/messages', { content: 'Oi' });
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ code: 'AI_NOT_CONFIGURED' });
      expect(await t.prisma.aiMessage.count()).toBe(0);
    });

    it('streams the answer and keeps the conversation', async () => {
      await activate();
      t.llm.chat = (request) => {
        request.onToolCall?.('list_accounts');
        request.onText?.('Res');
        request.onText?.('posta');
        return Promise.resolve({
          text: 'Resposta',
          stop: 'end',
          usage: { inputTokens: 5, outputTokens: 7 },
        });
      };
      const response = await ana.post('/api/assistant/messages', { content: 'Quanto gastei?' });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      expect(response.headers.get('x-accel-buffering')).toBe('no');
      const stream = events(response.text);
      expect(stream.map((event) => event.type)).toEqual(['start', 'tool', 'text', 'text', 'done']);

      const start = stream[0];
      if (start?.type !== 'start') throw new Error('No start event');
      const detail = aiConversationDetailSchema.parse(
        (await ana.get(`/api/assistant/conversations/${start.conversationId}`)).body,
      );
      expect(detail.title).toBe('Quanto gastei?');
      expect(detail.messages.map((message) => [message.role, message.content])).toEqual([
        ['USER', 'Quanto gastei?'],
        ['ASSISTANT', 'Resposta'],
      ]);
      const answer = await t.prisma.aiMessage.findFirstOrThrow({ where: { role: 'ASSISTANT' } });
      expect(answer).toMatchObject({
        provider: 'ANTHROPIC',
        model: 'model-a',
        inputTokens: 5,
        outputTokens: 7,
      });
    });

    it('sends the history of the conversation on the next question', async () => {
      await activate();
      const seen: LlmChatRequest[] = [];
      t.llm.chat = (request) => {
        seen.push(request);
        return Promise.resolve({
          text: `Resposta ${String(seen.length)}`,
          stop: 'end',
          usage: { inputTokens: 1, outputTokens: 1 },
        });
      };
      const first = await chatAs(ana, 'Primeira');
      const start = first.events[0];
      if (start?.type !== 'start') throw new Error('No start event');
      await chatAs(ana, 'Segunda', start.conversationId);
      expect(seen[1]?.messages).toEqual([
        { role: 'user', content: 'Primeira' },
        { role: 'assistant', content: 'Resposta 1' },
        { role: 'user', content: 'Segunda' },
      ]);
    });

    it.each([
      ['refusal', 'AI_REFUSED'],
      ['max_tokens', 'AI_TRUNCATED'],
    ] as const)('marks a %s answer', async (stop, code) => {
      await activate();
      t.llm.chat = () =>
        Promise.resolve({ text: '', stop, usage: { inputTokens: 1, outputTokens: 1 } });
      const { events: stream } = await chatAs(ana, 'Pergunta');
      expect(stream.at(-1)).toMatchObject({ type: 'done', message: { errorCode: code } });
    });

    it('turns a provider failure into a stored, translatable answer', async () => {
      await activate();
      t.llm.chat = () => Promise.reject(new LlmError('RATE_LIMITED'));
      const { events: stream } = await chatAs(ana, 'Pergunta');
      expect(stream.at(-1)).toMatchObject({
        type: 'done',
        message: { role: 'ASSISTANT', errorCode: 'AI_RATE_LIMITED', content: '' },
      });
    });

    it('keeps a failed answer out of the next question', async () => {
      await activate();
      t.llm.chat = () => Promise.reject(new LlmError('UNAVAILABLE'));
      const first = await chatAs(ana, 'Primeira');
      const start = first.events[0];
      if (start?.type !== 'start') throw new Error('No start event');
      const seen: LlmChatRequest[] = [];
      t.llm.chat = (request) => {
        seen.push(request);
        return Promise.resolve({
          text: 'ok',
          stop: 'end',
          usage: { inputTokens: 1, outputTokens: 1 },
        });
      };
      await chatAs(ana, 'Segunda', start.conversationId);
      expect(seen[0]?.messages.map((message) => message.role)).toEqual(['user', 'user']);
    });

    it('limits how fast one member spends the household key', async () => {
      await activate();
      await t.redis.client.set(`facilitu:ratelimit:ai:${await userId(ana)}`, '30', 'EX', 60);
      const response = await ana.post('/api/assistant/messages', { content: 'Mais uma' });
      expect(response.status).toBe(429);
      expect(await t.prisma.aiMessage.count()).toBe(0);
    });

    it('does not let viewers spend the key', async () => {
      await activate();
      const carol = await join('carol@example.com', 'VIEWER');
      expect((await carol.post('/api/assistant/messages', { content: 'Oi' })).status).toBe(403);
    });
  });

  describe('privacy between members', () => {
    it('conversations belong to the member who had them', async () => {
      await activate();
      const asked = await chatAs(ana, 'Segredo da Ana');
      const start = asked.events[0];
      if (start?.type !== 'start') throw new Error('No start event');

      const list = z
        .array(aiConversationSchema)
        .parse((await bia.get('/api/assistant/conversations')).body);
      expect(list).toEqual([]);
      const path = `/api/assistant/conversations/${start.conversationId}`;
      expect((await bia.get(path)).status).toBe(404);
      expect((await bia.request('DELETE', path)).status).toBe(404);
      expect(
        (
          await bia.post('/api/assistant/messages', {
            content: 'Continuando',
            conversationId: start.conversationId,
          })
        ).status,
      ).toBe(404);

      expect((await ana.request('DELETE', path)).status).toBe(204);
      expect(await t.prisma.aiMessage.count()).toBe(0);
    });

    it("tools read as the member asking: another member's private account does not exist", async () => {
      await activate();
      const secret = accountSchema.parse(
        (
          await ana.post('/api/accounts', {
            type: 'CHECKING',
            name: 'Reserva secreta',
            visibility: 'PRIVATE',
          })
        ).body,
      );
      await ana.post('/api/transactions', {
        accountId: secret.id,
        date: '2026-11-01',
        amountCents: -12_345,
        description: 'Compra escondida',
      });

      const outputs: Record<string, string> = {};
      t.llm.chat = async (request) => {
        for (const [name, input] of [
          ['list_accounts', {}],
          [
            'search_transactions',
            { from: null, to: null, text: null, category: null, direction: null, limit: null },
          ],
          ['get_report', { month: '2026-11' }],
        ] as const) {
          outputs[name] = (await request.runTool({ name, input })).content;
        }
        return { text: 'ok', stop: 'end', usage: { inputTokens: 1, outputTokens: 1 } };
      };

      await chatAs(bia, 'O que tem aqui?');
      expect(outputs['list_accounts']).not.toContain('Reserva secreta');
      expect(outputs['search_transactions']).not.toContain('Compra escondida');
      expect(outputs['get_report']).not.toContain('123.45');

      await chatAs(ana, 'E aqui?');
      expect(outputs['list_accounts']).toContain('Reserva secreta');
      expect(outputs['search_transactions']).toContain('Compra escondida');
      expect(outputs['search_transactions']).toContain('-123.45');
    });
  });

  describe('tools', () => {
    async function runTool(name: string, input: unknown) {
      let outcome: { content: string; isError: boolean } | undefined;
      t.llm.chat = async (request) => {
        outcome = await request.runTool({ name, input });
        return { text: 'ok', stop: 'end', usage: { inputTokens: 1, outputTokens: 1 } };
      };
      await chatAs(ana, 'Pergunta');
      if (!outcome) throw new Error('Tool did not run');
      return outcome;
    }

    beforeEach(activate);

    it.each([
      ['list_accounts', {}],
      ['list_categories', {}],
      ['list_cards', {}],
      ['list_goals', {}],
      ['list_recurring', {}],
      ['get_net_worth', {}],
      ['get_forecast', { days: 30 }],
      ['get_report', { month: null, year: null, from: null, to: null }],
      ['get_report', { year: 2026 }],
      ['get_irpf', { year: 2025 }],
      ['get_budgets', { month: null }],
      ['list_alerts', {}],
      ['list_connections', {}],
      ['list_category_rules', {}],
      ['find_recurring_candidates', {}],
    ])('%s reads without leaking ids', async (name, input) => {
      const { content, isError } = await runTool(name, input);
      expect(isError).toBe(false);
      expect(content).not.toMatch(/"\w*[iI]d":/);
    });

    it('explains a bad call so the model can fix it', async () => {
      expect(await runTool('search_transactions', { from: 'ontem' })).toMatchObject({
        isError: true,
      });
      expect(await runTool('get_card', { card: 'Não existe' })).toMatchObject({ isError: true });
      expect(await runTool('nope', {})).toMatchObject({ isError: true });
      expect(await runTool('get_report', undefined)).toMatchObject({ isError: true });
      expect(await runTool('get_report', { month: '2026-11', year: 2026 })).toMatchObject({
        isError: true,
      });
    });

    it('filters by a category and its subcategories, by name', async () => {
      const account = accountSchema.parse(
        (await ana.post('/api/accounts', { type: 'CHECKING', name: 'Conta' })).body,
      );
      const categories = z
        .array(z.object({ id: z.string(), key: z.string().nullable() }))
        .parse((await ana.get('/api/categories')).body);
      const fuel = categories.find((category) => category.key === 'fuel')?.id;
      await ana.post('/api/transactions', {
        accountId: account.id,
        date: '2026-11-01',
        amountCents: -5000,
        description: 'Posto',
        categoryId: fuel,
      });
      await ana.post('/api/transactions', {
        accountId: account.id,
        date: '2026-11-01',
        amountCents: -700,
        description: 'Padaria',
      });
      const { content } = await runTool('search_transactions', {
        from: null,
        to: null,
        text: null,
        category: 'transporte',
        direction: null,
        limit: null,
      });
      const result = JSON.parse(content) as { matched: number; items: { description: string }[] };
      expect(result.matched).toBe(1);
      expect(result.items[0]?.description).toBe('Posto');
    });
  });

  async function userId(client: TestClient): Promise<string> {
    return meResponseSchema.parse((await client.get('/api/auth/me')).body).user.id;
  }
});
