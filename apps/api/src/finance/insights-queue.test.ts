import { createServer, type Socket } from 'node:net';

import { expect, it } from 'vitest';

import type { Env } from '../config/env.js';
import { InsightsQueue } from './insights-queue.service.js';

it('answers a notification test within its limit when Redis never replies', async () => {
  const sockets: Socket[] = [];
  const silent = createServer((socket) => {
    socket.on('error', () => undefined);
    sockets.push(socket);
  });
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
  const address = silent.address();
  const port = typeof address === 'object' ? address?.port : undefined;
  const queue = new InsightsQueue({ REDIS_URL: `redis://127.0.0.1:${port}` } as Env);
  const started = Date.now();
  expect(await queue.testWebPush({ sessionId: 's', deviceId: 'd' }, 200)).toBe(false);
  expect(Date.now() - started).toBeLessThan(3_000);
  expect(sockets.length).toBeGreaterThan(0);
  for (const socket of sockets) socket.destroy();
  silent.close();
  await queue.onApplicationShutdown();
});
