import type { AddressInfo } from 'node:net';

import {
  apiErrorSchema,
  healthResponseSchema,
  type PongPayload,
  readinessResponseSchema,
} from '@facilitoo/contracts';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { io, type Socket } from 'socket.io-client';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppModule } from './app.module.js';
import { TokenService } from './auth/token.service.js';
import { parseEnv } from './config/env.js';
import { configureApp } from './configure-app.js';
import { CHECK_TIMEOUT_MS } from './health/health.service.js';
import { PrismaService } from './prisma/prisma.service.js';
import { isAllowedOrigin } from './realtime/redis-io.adapter.js';
import { RedisService } from './redis/redis.service.js';

const envSource = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://test:test@127.0.0.1:1/test',
  REDIS_URL: 'redis://127.0.0.1:1',
  APP_ORIGIN: 'http://localhost:5173',
  AUTH_SECRET: 'test-secret-'.padEnd(40, 'x'),
};
const env = parseEnv(envSource);

/** Stand-ins for PostgreSQL and Redis so the suite runs without either. */
const dependencies = {
  databaseUp: true,
  redisUp: true,
  /** Dependencies that never answer, to exercise the timeout. */
  hang: false,
};
const answer = (up: boolean) =>
  dependencies.hang
    ? new Promise<void>(() => undefined)
    : up
      ? Promise.resolve()
      : Promise.reject(new Error('down'));
const fakePrisma = { ping: () => answer(dependencies.databaseUp) };
const fakeRedis = { ping: () => answer(dependencies.redisUp) };

let app: NestExpressApplication;
let baseUrl: string;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule.forRoot(env)] })
    .overrideProvider(PrismaService)
    .useValue(fakePrisma)
    .overrideProvider(RedisService)
    .useValue(fakeRedis)
    .compile();
  app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });
  configureApp(app, env, { inMemorySockets: true });
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${String(port)}`;
});

afterAll(async () => {
  await app.close();
});

beforeEach(() => {
  dependencies.databaseUp = true;
  dependencies.redisUp = true;
  dependencies.hang = false;
});

describe('GET /api/health', () => {
  it('answers ok without touching dependencies', async () => {
    dependencies.databaseUp = false;
    dependencies.redisUp = false;
    const response = await fetch(`${baseUrl}/api/health`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-powered-by')).toBeNull();
    expect(healthResponseSchema.safeParse(await response.json()).success).toBe(true);
  });
});

describe('GET /api/health/ready', () => {
  it('is ready when PostgreSQL and Redis answer', async () => {
    const response = await fetch(`${baseUrl}/api/health/ready`);
    expect(response.status).toBe(200);
    const body = readinessResponseSchema.parse(await response.json());
    expect(body.status).toBe('ready');
    expect(body.checks.database.status).toBe('up');
    expect(body.checks.redis.status).toBe('up');
  });

  it('answers 503 with the same shape when a dependency is down', async () => {
    dependencies.databaseUp = false;
    const response = await fetch(`${baseUrl}/api/health/ready`);
    expect(response.status).toBe(503);
    const body = readinessResponseSchema.parse(await response.json());
    expect(body.status).toBe('unavailable');
    expect(body.checks.database.status).toBe('down');
    expect(body.checks.redis.status).toBe('up');
  });
});

describe('GET /api/health/ready timeouts', () => {
  it('checks dependencies in parallel with a short timeout', async () => {
    dependencies.hang = true;
    const startedAt = performance.now();
    const response = await fetch(`${baseUrl}/api/health/ready`);
    const elapsed = performance.now() - startedAt;
    expect(response.status).toBe(503);
    const body = readinessResponseSchema.parse(await response.json());
    expect(body.checks.database.status).toBe('down');
    expect(body.checks.redis.status).toBe('down');
    // Two hanging checks in sequence would take twice CHECK_TIMEOUT_MS.
    expect(elapsed).toBeLessThan(CHECK_TIMEOUT_MS * 2);
  });
});

describe('errors', () => {
  it('answers unknown routes with the contract error body', async () => {
    const response = await fetch(`${baseUrl}/api/does-not-exist`);
    expect(response.status).toBe(404);
    expect(apiErrorSchema.parse(await response.json())).toEqual({
      statusCode: 404,
      code: 'NOT_FOUND',
    });
  });

  it('serves nothing outside the /api prefix', async () => {
    const response = await fetch(`${baseUrl}/health`);
    expect(response.status).toBe(404);
  });

  it('rejects malformed JSON with a code, not a parser message', async () => {
    const response = await fetch(`${baseUrl}/api/health`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{not json',
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ statusCode: 400, code: 'BAD_REQUEST' });
  });
});

describe('trust proxy', () => {
  it('parses a hop count as a number', () => {
    expect(parseEnv({ ...envSource, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1);
    expect(parseEnv({ ...envSource, TRUST_PROXY: 'loopback, uniquelocal' }).TRUST_PROXY).toBe(
      'loopback, uniquelocal',
    );
  });

  it('lets only the local reverse proxy set the client IP by default', () => {
    const express = app.getHttpAdapter().getInstance() as { get(name: string): unknown };
    const trust = express.get('trust proxy fn') as (address: string, hop: number) => boolean;
    expect(trust('127.0.0.1', 0)).toBe(true);
    expect(trust('::1', 0)).toBe(true);
    expect(trust('203.0.113.7', 0)).toBe(false);
    expect(trust('172.18.0.1', 0)).toBe(false);
  });
});

describe('socket.io gateway', () => {
  function connect(origin?: string, token: string | null = accessToken()): Socket {
    return io(baseUrl, {
      path: '/socket.io',
      transports: ['websocket'],
      reconnection: false,
      ...(token ? { auth: { token } } : {}),
      ...(origin ? { extraHeaders: { origin } } : {}),
    });
  }

  function accessToken(): string {
    return app.get(TokenService).issueAccess({
      userId: '00000000-0000-4000-8000-000000000001',
      sessionId: '00000000-0000-4000-8000-000000000002',
      workspaceId: null,
      role: null,
    }).token;
  }

  it('disconnects sockets without a valid access token', async () => {
    const socket = connect(env.APP_ORIGIN, null);
    try {
      const reason = await new Promise<string>((resolve) => {
        socket.on('disconnect', resolve);
      });
      expect(reason).toBe('io server disconnect');
    } finally {
      socket.close();
    }
  });

  it('answers ping with pong', async () => {
    const socket = connect(env.APP_ORIGIN);
    try {
      const pong = await new Promise<PongPayload>((resolve, reject) => {
        socket.on('connect_error', reject);
        socket.on('pong', resolve);
        socket.emit('ping', { sentAt: 1234 });
      });
      expect(pong.sentAt).toBe(1234);
      expect(pong.serverTime).toBeGreaterThan(0);
    } finally {
      socket.close();
    }
  });

  it('refuses handshakes from another origin', async () => {
    const socket = connect('https://evil.example');
    try {
      const error = await new Promise<Error>((resolve) => {
        socket.on('connect_error', resolve);
      });
      expect(error).toBeInstanceOf(Error);
      expect(socket.connected).toBe(false);
    } finally {
      socket.close();
    }
  });

  it('allows clients without an Origin header (native apps)', () => {
    expect(isAllowedOrigin(undefined, env.APP_ORIGIN)).toBe(true);
    expect(isAllowedOrigin(env.APP_ORIGIN, env.APP_ORIGIN)).toBe(true);
    expect(isAllowedOrigin('http://localhost:5174', env.APP_ORIGIN)).toBe(false);
  });
});
