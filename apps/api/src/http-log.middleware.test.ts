import { EventEmitter } from 'node:events';

import type { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { httpLogMiddleware } from './http-log.middleware.js';

describe('httpLogMiddleware', () => {
  it('logs method, path without query, status and client at debug level', () => {
    const debug = vi.fn();
    const middleware = httpLogMiddleware({ debug } as unknown as Logger);
    const response = Object.assign(new EventEmitter(), { statusCode: 200 });
    const next = vi.fn();

    middleware(
      { method: 'GET', originalUrl: '/api/health?token=secret', ip: '203.0.113.7' },
      response,
      next,
    );
    expect(next).toHaveBeenCalledOnce();
    expect(debug).not.toHaveBeenCalled();

    response.emit('finish');
    expect(debug).toHaveBeenCalledOnce();
    const line = String(debug.mock.calls[0]?.[0]);
    expect(line).toMatch(/^GET \/api\/health 200 \d+ms client=203\.0\.113\.7$/);
    expect(line).not.toContain('secret');
  });
});
