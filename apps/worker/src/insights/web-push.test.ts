import { createPublicKey, verify } from 'node:crypto';

import { describe, expect, it, vi } from 'vitest';

import { createPushSender, type PushMessage } from './push.js';
import { createWebPushSender, encryptWebPush, vapidAuthorization } from './web-push.js';

// RFC 8291, appendix A.
const rfc = {
  plaintext: 'When I grow up, I want to be a watermelon',
  senderPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  senderPublic:
    'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  receiverPublic:
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  message:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

const vapid = {
  publicKey: rfc.senderPublic,
  privateKey: rfc.senderPrivate,
  subject: 'https://facilitu.jonasbpa.dev',
};
const keys = { p256dh: rfc.receiverPublic, auth: rfc.auth };
const endpoint = 'https://web.push.apple.com/abc';
const message = (to: string, webKeys: PushMessage['webKeys'] = keys): PushMessage => ({
  to,
  title: 'Facilitu',
  body: 'Alerta',
  url: '/notifications',
  ...(webKeys ? { webKeys } : {}),
});
const silent = { warn: vi.fn() };

describe('encryptWebPush', () => {
  it('produces the RFC 8291 example message', () => {
    const encrypted = encryptWebPush(Buffer.from(rfc.plaintext), keys, {
      salt: Buffer.from(rfc.salt, 'base64url'),
      privateKey: Buffer.from(rfc.senderPrivate, 'base64url'),
    });
    expect(encrypted.toString('base64url')).toBe(rfc.message);
  });
});

describe('vapidAuthorization', () => {
  it('signs an ES256 token for the origin of the push service', () => {
    const now = new Date('2026-11-07T00:00:00Z');
    const header = vapidAuthorization(`${endpoint}?x=1`, vapid, now);
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header);
    if (!match) throw new Error(`unexpected header: ${header}`);
    const [, head = '', claims = '', signature = '', publicKey = ''] = match;
    expect(publicKey).toBe(vapid.publicKey);
    expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({
      aud: 'https://web.push.apple.com',
      exp: now.getTime() / 1000 + 12 * 3600,
      sub: vapid.subject,
    });
    const point = Buffer.from(vapid.publicKey, 'base64url');
    const key = createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33, 65).toString('base64url'),
      },
    });
    expect(
      verify(
        'sha256',
        Buffer.from(`${head}.${claims}`),
        { key, dsaEncoding: 'ieee-p1363' },
        Buffer.from(signature, 'base64url'),
      ),
    ).toBe(true);
  });
});

describe('createWebPushSender', () => {
  const answering = (status: number) =>
    vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status })));

  it('posts ciphertext only, and refuses to follow redirects', async () => {
    const fetchImpl = answering(201);
    const { invalidTokens } = await createWebPushSender(vapid, fetchImpl, silent).send([
      message(endpoint),
    ]);
    expect(invalidTokens).toEqual([]);
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe(endpoint);
    expect(init?.redirect).toBe('error');
    expect(init?.headers).toMatchObject({ 'content-encoding': 'aes128gcm' });
    expect(Buffer.from(init?.body as Uint8Array).toString()).not.toContain('Alerta');
  });

  it('forgets subscriptions the service says are gone', async () => {
    for (const status of [404, 410]) {
      const { invalidTokens } = await createWebPushSender(vapid, answering(status), silent).send([
        message(endpoint),
      ]);
      expect(invalidTokens).toEqual([endpoint]);
    }
  });

  it('keeps the subscription on other failures, and carries on with the next one', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(null, { status: 201 }));
    const { invalidTokens } = await createWebPushSender(vapid, fetchImpl, silent).send([
      message(`${endpoint}/1`),
      message(`${endpoint}/2`),
      message(`${endpoint}/3`),
    ]);
    expect(invalidTokens).toEqual([]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('never posts outside the push services, and drops unusable rows', async () => {
    const fetchImpl = answering(201);
    const inside = 'http://169.254.169.254/latest';
    const badKey = { p256dh: 'AAAA', auth: rfc.auth };
    const { invalidTokens } = await createWebPushSender(vapid, fetchImpl, silent).send([
      message(inside),
      message(`${endpoint}/bad`, badKey),
    ]);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(invalidTokens).toEqual([inside, `${endpoint}/bad`]);
  });
});

describe('createPushSender', () => {
  const phone: PushMessage = { to: 'ExponentPushToken[a]', title: 't', body: 'b', url: '/' };

  it('sends phones through Expo and browsers straight to their service', async () => {
    const expo = { send: vi.fn(() => Promise.resolve({ invalidTokens: ['phone-dead'] })) };
    const web = { send: vi.fn(() => Promise.resolve({ invalidTokens: ['web-dead'] })) };
    const browser = message(endpoint);
    const { invalidTokens } = await createPushSender(expo, web, silent).send([phone, browser]);
    expect(expo.send).toHaveBeenCalledWith([phone]);
    expect(web.send).toHaveBeenCalledWith([browser]);
    expect(invalidTokens).toEqual(['phone-dead', 'web-dead']);
  });

  it('keeps what one side found when the other fails', async () => {
    const expo = { send: vi.fn(() => Promise.reject(new Error('Expo answered 500'))) };
    const web = { send: vi.fn(() => Promise.resolve({ invalidTokens: ['web-dead'] })) };
    const { invalidTokens } = await createPushSender(expo, web, silent).send([
      phone,
      message(endpoint),
    ]);
    expect(invalidTokens).toEqual(['web-dead']);
  });

  it('skips browsers when the server has no VAPID keys, without forgetting them', async () => {
    const expo = { send: vi.fn(() => Promise.resolve({ invalidTokens: [] })) };
    const { invalidTokens } = await createPushSender(expo, null, silent).send([message(endpoint)]);
    expect(invalidTokens).toEqual([]);
  });
});
