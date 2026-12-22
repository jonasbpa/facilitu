import { locks } from 'node:worker_threads';

import { afterEach, expect, it, vi } from 'vitest';

import { apiClient } from './api';

afterEach(() => vi.unstubAllGlobals());

it('refreshes the session inside the lock this browser shares', async () => {
  vi.stubGlobal('navigator', { locks });
  let held = false;
  let expired = true;
  vi.stubGlobal('fetch', async (path: string) => {
    if (!path.endsWith('/auth/refresh'))
      return Response.json({ publicKey: 'key' }, { status: expired ? 401 : 200 });
    held =
      (await locks.query()).held?.some((lock) => lock.name === 'facilitu-session-refresh') ?? false;
    expired = false;
    return Response.json({});
  });
  await expect(apiClient.getWebPushKey()).resolves.toBe('key');
  expect(held).toBe(true);
});
