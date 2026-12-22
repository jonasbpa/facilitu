import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { locks } from 'node:worker_threads';

import { createApiClient } from '@facilitu/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { withSessionLock } from './session-lock';

const worker = readFileSync('public/sw.js', 'utf8');
const json = (status: number, body: unknown = {}) => Response.json(body, { status });

/** One browser: a cookie jar shared by its tabs, and an API that rotates like the real one. */
function browser() {
  const state = { current: 1, cookie: 1 as number | null, access: 0, refreshes: 0 };
  let running = 0;
  let overlapped = false;
  const fetch = async (input: string | URL | Request) => {
    const path = input instanceof Request ? input.url : String(input);
    const sent = state.cookie;
    if (!path.endsWith('/auth/refresh')) {
      const accepted = sent !== null && state.access > 0;
      await Promise.resolve();
      return accepted ? json(200, { publicKey: 'key' }) : json(401);
    }
    state.refreshes += 1;
    running += 1;
    overlapped ||= running > 1;
    const wins = sent === state.current;
    if (wins) state.current += 1;
    const next = state.current;
    // The refused answer arrives last, which is the order that signs the person out.
    await new Promise((resolve) => setTimeout(resolve, wins ? 10 : 30));
    running -= 1;
    state.cookie = wins ? next : null;
    if (wins) state.access += 1;
    return json(wins ? 200 : 401);
  };
  return { state, fetch, overlapped: () => overlapped };
}

function renewInWorker(fetch: ReturnType<typeof browser>['fetch']): Promise<unknown> {
  const listeners = new Map<string, (event: unknown) => void>();
  const subscription = { toJSON: () => ({ endpoint: 'https://push.example.test/new', keys: {} }) };
  runInNewContext(worker, {
    self: {
      fetch,
      navigator: { locks },
      addEventListener: (name: string, listener: (event: unknown) => void) =>
        listeners.set(name, listener),
      clients: { matchAll: () => Promise.resolve([{ visibilityState: 'hidden' }]) },
      registration: {
        pushManager: { getSubscription: () => Promise.resolve(subscription) },
      },
    },
  });
  let finished: Promise<unknown> = Promise.resolve();
  listeners.get('pushsubscriptionchange')?.({
    waitUntil: (work: Promise<unknown>) => (finished = work),
  });
  return finished;
}

describe('session refresh across one browser', () => {
  beforeEach(() => vi.stubGlobal('navigator', { locks }));
  afterEach(() => vi.unstubAllGlobals());

  const tab = (fetch: ReturnType<typeof browser>['fetch'], onSessionExpired: () => void) =>
    createApiClient({ fetch, onSessionExpired, refreshLock: withSessionLock });

  it('keeps a hidden tab signed in while the worker renews the subscription', async () => {
    const { state, fetch, overlapped } = browser();
    const expired = vi.fn();
    await Promise.all([
      tab(fetch, expired)
        .getWebPushKey()
        .catch(() => undefined),
      renewInWorker(fetch),
    ]);
    expect(state.refreshes).toBeGreaterThan(0);
    expect(overlapped()).toBe(false);
    expect(expired).not.toHaveBeenCalled();
    expect(state.cookie).toBe(state.current);
  });

  it('keeps two tabs signed in', async () => {
    const { state, fetch, overlapped } = browser();
    const expired = vi.fn();
    const keys = [tab(fetch, expired), tab(fetch, expired)].map((client) => client.getWebPushKey());
    await expect(Promise.all(keys)).resolves.toEqual(['key', 'key']);
    expect(overlapped()).toBe(false);
    expect(expired).not.toHaveBeenCalled();
    expect(state.cookie).toBe(state.current);
  });

  it('refreshes where the browser has no locks', async () => {
    vi.stubGlobal('navigator', {});
    const { fetch } = browser();
    await expect(tab(fetch, vi.fn()).getWebPushKey()).resolves.toBe('key');
  });

  it('does not wait forever for a tab the system suspended', async () => {
    let release = () => {};
    const held = locks.request('facilitu-session-refresh', () => {
      return new Promise<void>((resolve) => (release = resolve));
    });
    await expect(withSessionLock(() => Promise.resolve('ok'), 20)).resolves.toBe('ok');
    release();
    await held;
  });
});
