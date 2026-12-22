import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

import { describe, expect, it } from 'vitest';

const source = readFileSync('public/sw.js', 'utf8');

/** Runs the real worker script and fires one subscription change. */
async function changeSubscription({ visible = false, expired = false, signedOut = false } = {}) {
  const calls: { path: string; method: string; body: unknown }[] = [];
  const messages: unknown[] = [];
  const listeners = new Map<string, (event: unknown) => void>();
  let active = !expired;
  const subscription = {
    toJSON: () => ({ endpoint: 'https://push.example.test/new', keys: { p256dh: 'p', auth: 'a' } }),
  };
  runInNewContext(source, {
    URL,
    self: {
      fetch: (path: string, init: { method?: string; body?: string } = {}) => {
        const method = init.method ?? 'GET';
        calls.push({ path, method, body: init.body ? JSON.parse(init.body) : undefined });
        if (path.endsWith('/refresh')) {
          active = !signedOut;
          return Promise.resolve(new Response(null, { status: active ? 200 : 401 }));
        }
        return Promise.resolve(
          active ? Response.json({ publicKey: 'key' }) : new Response(null, { status: 401 }),
        );
      },
      addEventListener: (name: string, listener: (event: unknown) => void) =>
        listeners.set(name, listener),
      clients: {
        matchAll: () =>
          Promise.resolve([
            {
              visibilityState: visible ? 'visible' : 'hidden',
              postMessage: (message: unknown) => messages.push(message),
            },
          ]),
      },
      registration: {
        pushManager: {
          getSubscription: () => Promise.resolve(null),
          subscribe: () => Promise.resolve(subscription),
        },
      },
    },
  });
  let finished: Promise<unknown> = Promise.resolve();
  listeners.get('pushsubscriptionchange')?.({
    oldSubscription: { endpoint: 'https://push.example.test/old' },
    waitUntil: (work: Promise<unknown>) => (finished = work),
  });
  await finished;
  return { calls: calls.map((call) => `${call.method} ${call.path}`), bodies: calls, messages };
}

describe('pushsubscriptionchange', () => {
  it('registers the new subscription and removes the old one with the app closed', async () => {
    const { calls, bodies } = await changeSubscription({ expired: true });
    expect(calls).toEqual([
      'GET /api/auth/push-devices/web-key',
      'POST /api/auth/refresh',
      'GET /api/auth/push-devices/web-key',
      'POST /api/auth/push-devices/web',
      'DELETE /api/auth/push-devices/web',
    ]);
    expect(bodies.at(-2)?.body).toEqual({
      endpoint: 'https://push.example.test/new',
      keys: { p256dh: 'p', auth: 'a' },
    });
    expect(bodies.at(-1)?.body).toEqual({ endpoint: 'https://push.example.test/old' });
  });

  it('leaves the work to an open app, which owns the session refresh', async () => {
    const { calls, messages } = await changeSubscription({ visible: true });
    expect(calls).toEqual([]);
    expect(messages).toEqual([{ type: 'push-subscription-change' }]);
  });

  it('registers nothing after the session ended', async () => {
    const { calls } = await changeSubscription({ expired: true, signedOut: true });
    expect(calls).toEqual(['GET /api/auth/push-devices/web-key', 'POST /api/auth/refresh']);
  });
});
