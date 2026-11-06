import {
  createDbClient,
  ensureSystemCategories,
  type PrismaClient,
  withTenant,
} from '@facilitu/db';
import { prepareTestDatabase, testDatabaseUrl, truncateAll } from '@facilitu/db/testing';
import {
  LlmError,
  type LlmClient,
  type LlmJsonRequest,
  type LlmJsonResult,
  sealSecret,
} from '@facilitu/llm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { parseEnv } from '../config/env.js';
import type { RealtimePublisher } from '../realtime/realtime.publisher.js';
import { CategorizeService, groupRows } from './categorize.service.js';

const base = process.env.TEST_DATABASE_URL;
const url = base ? testDatabaseUrl(base, 'worker') : undefined;
const SECRET = 'test-ai-secret-'.padEnd(48, 'x');

describe('groupRows', () => {
  const row = (
    id: string,
    description: string,
    amountCents: bigint,
    merchantKey: string | null,
  ) => ({
    id,
    description,
    merchantName: null,
    merchantKey,
    amountCents,
  });

  it('sends a merchant once per direction and masks documents', () => {
    const groups = groupRows([
      row('a', 'IFOOD', -100n, 'ifood'),
      row('b', 'IFOOD *X', -200n, 'ifood'),
      row('c', 'IFOOD', 300n, 'ifood'),
      row('d', 'PIX 123.456.789-09', -1n, null),
    ]);
    expect(groups).toEqual([
      { ids: ['a', 'b'], direction: 'out', text: 'IFOOD' },
      { ids: ['c'], direction: 'in', text: 'IFOOD' },
      { ids: ['d'], direction: 'out', text: 'PIX ***' },
    ]);
  });
});

describe.skipIf(!url)('LLM categorization (PostgreSQL)', () => {
  let db: PrismaClient;
  let service: CategorizeService;
  let workspaceId: string;
  let accountId: string;
  let answer: (request: LlmJsonRequest) => Promise<LlmJsonResult>;
  const requests: LlmJsonRequest[] = [];
  const published: string[] = [];

  /** Picks by category name, as the model would, from the list in the prompt. */
  const pick = (request: LlmJsonRequest, name: string): number => {
    const line = request.user.split('\n').find((text) => text.includes(`: ${name} (`));
    return Number(line?.split(':')[0]);
  };

  const itemOf = (request: LlmJsonRequest, text: string): number => {
    const line = request.user.split('\n').find((candidate) => candidate.endsWith(text));
    return Number(line?.split(':')[0]);
  };

  beforeAll(async () => {
    await prepareTestDatabase(url ?? '');
    db = createDbClient(url ?? '');
    const env = parseEnv({
      REDIS_URL: 'redis://127.0.0.1:6379',
      DATABASE_URL: url,
      AI_KEY_SECRET: SECRET,
    });
    const client: LlmClient = {
      listModels: () => Promise.resolve([]),
      chat: () => Promise.reject(new Error('Not used')),
      completeJson: (request) => {
        requests.push(request);
        return answer(request);
      },
    };
    service = new CategorizeService(
      db,
      env,
      {
        publish: (_workspace: string, event: string) => {
          published.push(event);
          return Promise.resolve();
        },
      } as unknown as RealtimePublisher,
      () => client,
    );
  });
  afterAll(async () => {
    await db.$disconnect();
  });

  async function addTransaction(
    description: string,
    amountCents: bigint,
    fields: Record<string, unknown> = {},
  ) {
    const scope = { workspaceId, userId: null };
    return withTenant(db, scope, (tx) =>
      tx.transaction.create({
        data: {
          workspaceId,
          accountId,
          source: 'MANUAL',
          date: new Date('2026-11-03'),
          amountCents,
          descriptionRaw: description,
          description,
          merchantKey: description.toLowerCase(),
          ...fields,
        },
      }),
    );
  }

  async function enable(categorizationEnabled = true) {
    await withTenant(db, { workspaceId, userId: null }, async (tx) => {
      await tx.aiCredential.create({
        data: {
          workspaceId,
          provider: 'DEEPSEEK',
          sealedKey: sealSecret('sk-key', SECRET, `${workspaceId}:DEEPSEEK`),
          keyHint: '-key',
          model: 'deepseek-flash',
        },
      });
      await tx.aiSettings.create({
        data: { workspaceId, provider: 'DEEPSEEK', categorizationEnabled },
      });
    });
  }

  beforeEach(async () => {
    await truncateAll(db);
    requests.length = 0;
    published.length = 0;
    answer = (request) =>
      Promise.resolve({
        json: { items: [{ item: 0, category: pick(request, 'Mercado') }] },
        usage: { inputTokens: 1, outputTokens: 1 },
      });
    const user = await db.user.create({
      data: { email: 'ana@example.com', name: 'Ana', passwordHash: 'x' },
    });
    const workspace = await db.workspace.create({ data: { name: 'Casa' } });
    workspaceId = workspace.id;
    await db.membership.create({ data: { workspaceId, userId: user.id, role: 'OWNER' } });
    const scope = { workspaceId, userId: null };
    accountId = await withTenant(db, scope, async (tx) => {
      await ensureSystemCategories(tx, workspaceId);
      const account = await tx.account.create({
        data: {
          workspaceId,
          ownerId: user.id,
          source: 'MANUAL',
          type: 'CHECKING',
          name: 'Banco Zeta',
        },
      });
      return account.id;
    });
  });

  it('does nothing and sends nothing unless the household opted in', async () => {
    await addTransaction('SUPERMERCADO', -100n);
    expect(await service.categorize(workspaceId)).toBe(0);
    await enable(false);
    expect(await service.categorize(workspaceId)).toBe(0);
    expect(requests).toEqual([]);
  });

  it('fills empty categories, once per merchant, and says so', async () => {
    await enable();
    const a = await addTransaction('SUPERMERCADO', -100n);
    const b = await addTransaction('SUPERMERCADO', -250n);
    expect(await service.categorize(workspaceId)).toBe(2);

    expect(requests).toHaveLength(1);
    expect(requests[0]?.user.match(/\[out\] SUPERMERCADO/g)).toHaveLength(1);
    expect(requests[0]?.model).toBe('deepseek-flash');
    const rows = await db.transaction.findMany({ where: { id: { in: [a.id, b.id] } } });
    for (const row of rows) {
      expect(row.categorySource).toBe('LLM');
      expect(row.categoryId).not.toBeNull();
      expect(row.llmCategorizedAt).not.toBeNull();
    }
    expect(published).toEqual(['transactions:changed']);
  });

  it('sends only descriptions: no amounts, dates or account names', async () => {
    await enable();
    await addTransaction('PADARIA 123.456.789-09', -98_765n);
    await service.categorize(workspaceId);
    const prompt = requests[0]?.user ?? '';
    expect(prompt).toContain('PADARIA ***');
    expect(prompt).not.toContain('987');
    expect(prompt).not.toContain('2026');
    expect(prompt).not.toContain('Banco Zeta');
  });

  it('never touches a category someone already set, and skips what must not go', async () => {
    await enable();
    const category = await db.category.findFirstOrThrow({ where: { workspaceId, key: 'pets' } });
    await addTransaction('PETSHOP', -100n, { categoryId: category.id, categorySource: 'USER' });
    await addTransaction('IGNORADA', -100n, { ignored: true });
    await addTransaction('ORIGINAL', -100n, { isSplit: true });
    await addTransaction('TRANSFER', -100n, { transferPairId: category.id });
    expect(await service.categorize(workspaceId)).toBe(0);
    expect(requests).toEqual([]);
  });

  it('sends each row once, even when the model could not place it', async () => {
    await enable();
    answer = () =>
      Promise.resolve({
        json: { items: [{ item: 0, category: null }] },
        usage: { inputTokens: 1, outputTokens: 1 },
      });
    await addTransaction('XYZ 99', -100n);
    expect(await service.categorize(workspaceId)).toBe(0);
    expect(await service.categorize(workspaceId)).toBe(0);
    expect(requests).toHaveLength(1);
    const row = await db.transaction.findFirstOrThrow();
    expect(row.categoryId).toBeNull();
    expect(row.llmCategorizedAt).not.toBeNull();
  });

  it('drops answers off the list or the wrong way round', async () => {
    await enable();
    await addTransaction('A', -100n);
    await addTransaction('B', -100n);
    await addTransaction('C', 100n);
    answer = (request) =>
      Promise.resolve({
        json: {
          items: [
            { item: itemOf(request, '[out] A'), category: 9999 },
            { item: itemOf(request, '[out] B'), category: pick(request, 'Salário') },
            { item: itemOf(request, '[in] C'), category: pick(request, 'Mercado') },
            { item: 42, category: pick(request, 'Mercado') },
          ],
        },
        usage: { inputTokens: 1, outputTokens: 1 },
      });
    expect(await service.categorize(workspaceId)).toBe(0);
    expect(await db.transaction.count({ where: { categoryId: { not: null } } })).toBe(0);
  });

  it('offers no transfer categories', async () => {
    await enable();
    await addTransaction('A', -100n);
    await service.categorize(workspaceId);
    expect(requests[0]?.user).not.toContain('Transferências');
    expect(requests[0]?.user).not.toContain('Pagamento de fatura');
  });

  it('records a provider failure, keeps the rows for later and clears it when it works', async () => {
    await enable();
    await addTransaction('SUPERMERCADO', -100n);
    answer = () => Promise.reject(new LlmError('INVALID_KEY'));
    expect(await service.categorize(workspaceId)).toBe(0);
    const failed = await db.aiSettings.findUniqueOrThrow({ where: { workspaceId } });
    expect(failed.categorizationErrorCode).toBe('AI_INVALID_KEY');
    expect((await db.transaction.findFirstOrThrow()).llmCategorizedAt).toBeNull();

    answer = (request) =>
      Promise.resolve({
        json: { items: [{ item: 0, category: pick(request, 'Mercado') }] },
        usage: { inputTokens: 1, outputTokens: 1 },
      });
    expect(await service.categorize(workspaceId)).toBe(1);
    const fixed = await db.aiSettings.findUniqueOrThrow({ where: { workspaceId } });
    expect(fixed.categorizationErrorCode).toBeNull();
  });

  it('treats an answer in the wrong shape as a provider failure', async () => {
    await enable();
    await addTransaction('SUPERMERCADO', -100n);
    answer = () =>
      Promise.resolve({ json: { nope: true }, usage: { inputTokens: 1, outputTokens: 1 } });
    expect(await service.categorize(workspaceId)).toBe(0);
    const settings = await db.aiSettings.findUniqueOrThrow({ where: { workspaceId } });
    expect(settings.categorizationErrorCode).toBe('AI_BAD_RESPONSE');
  });
});
