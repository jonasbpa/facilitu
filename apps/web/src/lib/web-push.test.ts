import { afterEach, describe, expect, it, vi } from 'vitest';

import { base64UrlToBytes, needsInstallForPush } from './web-push';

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
