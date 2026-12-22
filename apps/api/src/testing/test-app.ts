import type { AddressInfo } from 'node:net';

import type { SignupRequest } from '@facilitu/contracts';
import { truncateAll } from '@facilitu/db/testing';
import type { LlmChatRequest, LlmChatResult, LlmClient } from '@facilitu/llm';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';

import { AppModule } from '../app.module.js';
import { LLM_CLIENT_FACTORY } from '../assistant/assistant-settings.service.js';
import { type Env, parseEnv } from '../config/env.js';
import { configureApp } from '../configure-app.js';
import { InsightsQueue } from '../finance/insights-queue.service.js';
import { SyncQueue } from '../finance/sync-queue.service.js';
import { type MailMessage, MailService } from '../mail/mail.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RedisService } from '../redis/redis.service.js';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL;
/** Database tests run only when both services are configured. */
export const hasServices = Boolean(TEST_DATABASE_URL && TEST_REDIS_URL);

export const APP_ORIGIN = 'http://localhost:5173';
export const TEST_BOOTSTRAP_TOKEN = 'bootstrap-token-for-test-fixtures';

/** Stands in for every LLM provider: no test ever calls one. */
export interface FakeLlm {
  /** Models any key can use; a key equal to `badKey` is refused. */
  models: string[];
  listModels: LlmClient['listModels'];
  chat: (request: LlmChatRequest) => Promise<LlmChatResult>;
  keysUsed: string[];
}

export interface TestApp {
  app: NestExpressApplication;
  baseUrl: string;
  env: Env;
  prisma: PrismaService;
  redis: RedisService;
  /** Every email the API tried to send, newest last. */
  mails: MailMessage[];
  /** Jobs the API queued for the worker. */
  jobs: { name: string; data: unknown }[];
  llm: FakeLlm;
  reset(): Promise<void>;
  close(): Promise<void>;
}

/** The real application on a random port, wired to the test PostgreSQL and Redis. */
export async function createTestApp(
  overrides: Record<string, string | undefined> = {},
): Promise<TestApp> {
  const env = parseEnv({
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DATABASE_URL,
    REDIS_URL: TEST_REDIS_URL,
    APP_ORIGIN,
    AUTH_SECRET: 'test-secret-'.padEnd(48, 'x'),
    AI_KEY_SECRET: 'test-ai-secret-'.padEnd(48, 'x'),
    SIGNUP_MODE: 'open',
    BOOTSTRAP_TOKEN: TEST_BOOTSTRAP_TOKEN,
    PLUGGY_WEBHOOK_SECRET: 'webhook-secret',
    ...overrides,
  });
  const mails: MailMessage[] = [];
  const jobs: { name: string; data: unknown }[] = [];
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      jobs.push({ name, data: args });
      return Promise.resolve();
    };
  const llm: FakeLlm = {
    models: ['model-a', 'model-b'],
    listModels: () => Promise.resolve(llm.models),
    chat: () =>
      Promise.resolve({
        text: 'ok',
        stop: 'end',
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
    keysUsed: [],
  };
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(env)] })
    .overrideProvider(MailService)
    .useValue({
      send: (message: MailMessage) => {
        mails.push(message);
        return Promise.resolve();
      },
    })
    .overrideProvider(SyncQueue)
    .useValue({
      syncConnection: record('syncConnection'),
      deleteTransactions: record('deleteTransactions'),
      onApplicationShutdown: () => Promise.resolve(),
    })
    .overrideProvider(InsightsQueue)
    .useValue({
      evaluateAlerts: (...args: unknown[]) => jobs.push({ name: 'evaluateAlerts', data: args }),
      categorizeWithLlm: (...args: unknown[]) =>
        jobs.push({ name: 'categorizeWithLlm', data: args }),
      testWebPush: (...args: unknown[]) => {
        jobs.push({ name: 'testWebPush', data: args });
        return Promise.resolve(true);
      },
      onApplicationShutdown: () => Promise.resolve(),
    })
    .overrideProvider(LLM_CLIENT_FACTORY)
    .useValue((_provider: string, apiKey: string): LlmClient => {
      llm.keysUsed.push(apiKey);
      return {
        listModels: (signal) => llm.listModels(signal),
        chat: (request) => llm.chat(request),
        completeJson: () => Promise.reject(new Error('Not used by the api')),
      };
    })
    .compile();
  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app, env, { inMemorySockets: true });
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  const prisma = app.get(PrismaService);
  const redis = app.get(RedisService);

  return {
    app,
    baseUrl: `http://127.0.0.1:${String(port)}`,
    env,
    prisma,
    redis,
    mails,
    jobs,
    llm,
    async reset() {
      mails.length = 0;
      jobs.length = 0;
      llm.keysUsed.length = 0;
      await truncateAll(prisma);
      await redis.client.flushdb();
    },
    close: () => app.close(),
  };
}

interface StoredCookie {
  value: string;
  path: string;
}

/** fetch with a cookie jar, the same-origin Origin header, and JSON helpers. */
export class TestClient {
  private readonly cookies = new Map<string, StoredCookie>();

  constructor(
    private readonly baseUrl: string,
    private readonly origin: string | null = APP_ORIGIN,
  ) {}

  cookie(name: string): string | undefined {
    return this.cookies.get(name)?.value;
  }

  setCookie(name: string, value: string, path = '/'): void {
    this.cookies.set(name, { value, path });
  }

  async request(
    method: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
    form?: FormData,
  ): Promise<{ status: number; body: unknown; headers: Headers; text: string }> {
    const url = `${this.baseUrl}${path}`;
    const cookieHeader = [...this.cookies]
      .filter(([, cookie]) => new URL(url).pathname.startsWith(cookie.path))
      .map(([name, cookie]) => `${name}=${cookie.value}`)
      .join('; ');
    const response = await fetch(url, {
      method,
      headers: {
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(cookieHeader ? { cookie: cookieHeader } : {}),
        ...(this.origin && method !== 'GET' ? { origin: this.origin } : {}),
        ...headers,
      },
      ...(form ? { body: form } : body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair = '', ...attributes] = line.split(';').map((part) => part.trim());
      const index = pair.indexOf('=');
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);
      const path =
        attributes.find((attribute) => attribute.toLowerCase().startsWith('path='))?.slice(5) ??
        '/';
      const expired = attributes.some(
        (attribute) =>
          /^max-age=0$/i.test(attribute) ||
          (/^expires=/i.test(attribute) && new Date(attribute.slice(8)).getTime() < Date.now()),
      );
      if (expired || value === '') this.cookies.delete(name);
      else this.cookies.set(name, { value, path });
    }
    const text = await response.text();
    const json = response.headers.get('content-type')?.includes('application/json');
    return {
      status: response.status,
      body: text && json ? (JSON.parse(text) as unknown) : undefined,
      headers: response.headers,
      text,
    };
  }

  get = (path: string) => this.request('GET', path);
  post = (path: string, body?: unknown, headers?: Record<string, string>) =>
    this.request('POST', path, body ?? {}, headers);
  signup = (body: SignupRequest, headers?: Record<string, string>) =>
    this.post('/api/auth/signup', { bootstrapToken: TEST_BOOTSTRAP_TOKEN, ...body }, headers);
  patch = (path: string, body?: unknown) => this.request('PATCH', path, body ?? {});
  delete = (path: string) => this.request('DELETE', path);
  upload = (path: string, form: FormData) => this.request('POST', path, undefined, {}, form);
}

/** Token from a link the API emailed, e.g. `.../verify-email?token=abc`. */
export function tokenFromUrl(url: string): string {
  const parsed = new URL(url);
  return parsed.searchParams.get('token') ?? parsed.pathname.split('/').pop() ?? '';
}
