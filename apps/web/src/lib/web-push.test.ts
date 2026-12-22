import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  base64UrlToBytes,
  disableWebPush,
  enableWebPush,
  needsInstallForPush,
  refreshWebPush,
} from './web-push';

const api = vi.hoisted(() => ({
  getWebPushKey: vi.fn(),
  registerWebPush: vi.fn(),
  removeWebPush: vi.fn(),
}));
vi.mock('../api', () => ({ apiClient: api }));

describe('base64UrlToBytes', () => {
  it('reads the URL-safe alphabet without padding', () => {
    expect([...base64UrlToBytes('-_-_')]).toEqual([0xfb, 0xff, 0xbf]);
    expect([...base64UrlToBytes('AQ')]).toEqual([1]);
  });
});

describe('needsInstallForPush', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('asks an iPhone in the browser to install, and nobody else', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
    });
    expect(needsInstallForPush()).toBe(true);

    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Linux; Android 15)',
      platform: 'Linux armv8l',
      maxTouchPoints: 5,
    });
    expect(needsInstallForPush()).toBe(false);
  });

  it('recognizes an iPad, which reports itself as a Mac', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    });
    expect(needsInstallForPush()).toBe(true);
  });
});

describe('changing the subscription', () => {
  const KEY = 'AQID';
  let subscription: ReturnType<typeof subscribed> | null;

  function subscribed(endpoint: string, key: string) {
    return {
      endpoint,
      expirationTime: null,
      options: { applicationServerKey: base64UrlToBytes(key).buffer },
      toJSON: () => ({ endpoint, keys: { p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) } }),
      unsubscribe: () => {
        subscription = null;
        return Promise.resolve(true);
      },
    };
  }

  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    const registration = {
      pushManager: {
        getSubscription: () => Promise.resolve(subscription),
        subscribe: () => {
          subscription = subscribed('https://fcm.googleapis.com/fcm/send/new', KEY);
          return Promise.resolve(subscription);
        },
      },
    };
    vi.stubGlobal('navigator', {
      serviceWorker: {
        register: () => Promise.resolve(registration),
        getRegistration: () => Promise.resolve(registration),
        ready: Promise.resolve(registration),
      },
    });
    vi.stubGlobal('PushManager', class {});
    vi.stubGlobal('Notification', { permission: 'granted' });
    api.registerWebPush.mockResolvedValue(undefined);
    api.removeWebPush.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('stays off when a refresh was still waiting as the person turned it off', async () => {
    subscription = subscribed('https://fcm.googleapis.com/fcm/send/current', KEY);
    let answer: (key: string) => void = () => undefined;
    api.getWebPushKey.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const pending = refreshWebPush();
    const off = disableWebPush();
    const later = refreshWebPush();
    await vi.waitFor(() => expect(api.getWebPushKey).toHaveBeenCalled());
    answer(KEY);
    await Promise.all([pending, off]);
    expect(await later).toBe(false);
    expect(subscription).toBeNull();
    expect(api.removeWebPush.mock.invocationCallOrder[0]).toBeGreaterThan(
      api.registerWebPush.mock.invocationCallOrder[0] ?? Infinity,
    );
  });

  it('keeps the new subscription when the old one cannot be removed', async () => {
    subscription = subscribed('https://fcm.googleapis.com/fcm/send/old', 'BAUG');
    api.removeWebPush.mockRejectedValue(new Error('offline'));
    await enableWebPush(KEY);
    expect(subscription?.endpoint).toBe('https://fcm.googleapis.com/fcm/send/new');
    expect(api.registerWebPush).toHaveBeenCalledTimes(1);
  });

  it('finishes an interrupted replacement the next time', async () => {
    subscription = subscribed('https://fcm.googleapis.com/fcm/send/old', 'BAUG');
    api.getWebPushKey.mockResolvedValue(KEY);
    api.registerWebPush.mockRejectedValueOnce(new Error('offline'));
    await expect(enableWebPush(KEY)).rejects.toThrow('offline');
    expect(await refreshWebPush()).toBe(true);
    expect(api.registerWebPush).toHaveBeenCalledTimes(2);
  });
});
