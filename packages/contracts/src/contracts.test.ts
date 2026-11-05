import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import {
  apiErrorSchema,
  errorCodes,
  errorStatus,
  healthResponseSchema,
  pingPayloadSchema,
  readinessResponseSchema,
  serverErrorCodes,
  toValidationIssues,
  workspaceRoom,
} from './index.js';

describe('error contract', () => {
  it('has an HTTP status for every server error code', () => {
    for (const code of serverErrorCodes) {
      expect(errorStatus[code]).toBeGreaterThanOrEqual(400);
    }
  });

  it('keeps error codes unique', () => {
    expect(new Set(errorCodes).size).toBe(errorCodes.length);
  });

  it('accepts a code with params and issues', () => {
    const body = {
      statusCode: 400,
      code: 'VALIDATION_FAILED',
      params: { field: 'email' },
      issues: [{ path: ['email'], code: 'REQUIRED' }],
    };
    expect(apiErrorSchema.parse(body)).toEqual(body);
  });

  it('rejects free-text messages in place of codes', () => {
    expect(apiErrorSchema.safeParse({ statusCode: 404, code: 'Not found' }).success).toBe(false);
  });

  it('rejects client-only codes in API responses', () => {
    expect(apiErrorSchema.safeParse({ statusCode: 500, code: 'NETWORK_ERROR' }).success).toBe(
      false,
    );
  });
});

describe('toValidationIssues', () => {
  const schema = z.object({
    name: z.string().min(2),
    age: z.number().max(130),
    email: z.email(),
    kind: z.enum(['a', 'b']),
    nested: z.object({ count: z.number() }),
  });

  it('maps zod issues to codes and params without messages', () => {
    const input = { name: 'x', age: 200, email: 'nope', kind: 'c', nested: { count: 'many' } };
    const result = schema.safeParse(input);
    expect(result.success).toBe(false);
    if (result.success) return;

    expect(toValidationIssues(result.error, input)).toEqual([
      { path: ['name'], code: 'TOO_SMALL', params: { minimum: 2 } },
      { path: ['age'], code: 'TOO_BIG', params: { maximum: 130 } },
      { path: ['email'], code: 'INVALID_FORMAT', params: { format: 'email' } },
      { path: ['kind'], code: 'INVALID_VALUE' },
      { path: ['nested', 'count'], code: 'INVALID_TYPE', params: { expected: 'number' } },
    ]);
  });

  it('reports missing fields as REQUIRED', () => {
    const result = schema.safeParse({});
    expect(result.success).toBe(false);
    if (result.success) return;
    const issues = toValidationIssues(result.error, {});
    expect(issues.map((issue) => issue.code)).toEqual(Array(5).fill('REQUIRED'));
  });
});

describe('health contract', () => {
  it('parses liveness and readiness bodies', () => {
    const timestamp = new Date().toISOString();
    expect(healthResponseSchema.parse({ status: 'ok', timestamp })).toEqual({
      status: 'ok',
      timestamp,
    });
    const readiness = {
      status: 'unavailable',
      timestamp,
      checks: {
        database: { status: 'down', latencyMs: 2000 },
        redis: { status: 'up', latencyMs: 1 },
      },
    };
    expect(readinessResponseSchema.parse(readiness)).toEqual(readiness);
  });
});

describe('socket contract', () => {
  it('validates ping payloads', () => {
    expect(pingPayloadSchema.safeParse({ sentAt: 1 }).success).toBe(true);
    expect(pingPayloadSchema.safeParse({ sentAt: -1 }).success).toBe(false);
    expect(pingPayloadSchema.safeParse('ping').success).toBe(false);
  });

  it('names workspace rooms', () => {
    expect(workspaceRoom('abc')).toBe('workspace:abc');
  });
});
