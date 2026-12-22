import {
  createCipheriv,
  createECDH,
  createHash,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto';

import { isWebPushEndpoint } from '@facilitu/contracts';
import { Logger } from '@nestjs/common';

import type { PushMessage, PushSender } from './push.js';

const TIMEOUT_MS = 10_000;
/** A day: an alert older than that is already waiting in the app. */
const TTL_SECONDS = 86_400;
const JWT_LIFETIME_SECONDS = 12 * 3_600;
const RECORD_SIZE = 4096;

export interface VapidConfig {
  /** Uncompressed P-256 point (65 bytes), base64url. */
  publicKey: string;
  /** P-256 private value (32 bytes), base64url. */
  privateKey: string;
  /** `mailto:` or `https:` contact the push services can reach out to. */
  subject: string;
}

function hkdf(salt: Buffer, ikm: Buffer, info: Buffer, length: number): Buffer {
  return Buffer.from(hkdfSync('sha256', ikm, salt, info, length));
}

/** Only for tests, to reach the RFC 8291 example: production always draws fresh values. */
export interface EncryptionSeed {
  salt: Buffer;
  privateKey: Buffer;
}

/**
 * Message Encryption for Web Push (RFC 8291) with the aes128gcm coding (RFC 8188). The push service
 * only ever sees ciphertext.
 */
export function encryptWebPush(
  plaintext: Buffer,
  keys: { p256dh: string; auth: string },
  seed?: EncryptionSeed,
): Buffer {
  const receiverKey = Buffer.from(keys.p256dh, 'base64url');
  const ecdh = createECDH('prime256v1');
  if (seed) ecdh.setPrivateKey(seed.privateKey);
  else ecdh.generateKeys();
  const senderKey = ecdh.getPublicKey();
  const salt = seed?.salt ?? randomBytes(16);

  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), receiverKey, senderKey]);
  const secret = hkdf(
    Buffer.from(keys.auth, 'base64url'),
    ecdh.computeSecret(receiverKey),
    keyInfo,
    32,
  );
  const contentKey = hkdf(salt, secret, Buffer.from('Content-Encoding: aes128gcm\0'), 16);
  const nonce = hkdf(salt, secret, Buffer.from('Content-Encoding: nonce\0'), 12);

  const cipher = createCipheriv('aes-128-gcm', contentKey, nonce);
  // 0x02 marks the last (and only) record.
  const body = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const recordSize = Buffer.alloc(4);
  recordSize.writeUInt32BE(RECORD_SIZE);
  return Buffer.concat([salt, recordSize, Buffer.from([senderKey.length]), senderKey, body]);
}

/** Voluntary Application Server Identification (RFC 8292): an ES256 JWT for one push service. */
export function vapidAuthorization(endpoint: string, vapid: VapidConfig, now: Date): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = {
    aud: new URL(endpoint).origin,
    exp: Math.floor(now.getTime() / 1000) + JWT_LIFETIME_SECONDS,
    sub: vapid.subject,
  };
  const unsigned = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode(claims)}`;
  const point = Buffer.from(vapid.publicKey, 'base64url');
  const key = createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      x: point.subarray(1, 33).toString('base64url'),
      y: point.subarray(33, 65).toString('base64url'),
      d: vapid.privateKey,
    },
  });
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${signature.toString('base64url')}, k=${vapid.publicKey}`;
}

/** Short, stable label for logs: endpoints identify a person's browser. */
function endpointLabel(endpoint: string): string {
  const digest = createHash('sha256').update(endpoint).digest('hex').slice(0, 8);
  return `${new URL(endpoint).host}#${digest}`;
}

/**
 * Standard Web Push over plain fetch, like the Expo sender. One browser failing does not stop the
 * others: a failed send is not retried, because the alert is already stored and shown in the app.
 */
export function createWebPushSender(
  vapid: VapidConfig,
  fetchImpl: typeof fetch = fetch,
  logger: Pick<Logger, 'warn'> = new Logger('WebPush'),
  report?: (accepted: boolean) => void,
): PushSender {
  return {
    async send(messages: readonly PushMessage[]) {
      const invalidTokens: string[] = [];
      for (const { to, title, body, url, webKeys } of messages) {
        // Stored values were validated on the way in; this keeps the worker from ever posting to
        // anything but a push service, even if a row was written some other way.
        if (!webKeys || !isWebPushEndpoint(to)) {
          report?.(false);
          invalidTokens.push(to);
          continue;
        }
        let payload: Buffer;
        try {
          payload = encryptWebPush(Buffer.from(JSON.stringify({ title, body, url })), webKeys);
        } catch {
          // A key that is not a valid curve point can never receive anything.
          invalidTokens.push(to);
          report?.(false);
          continue;
        }
        try {
          const response = await fetchImpl(to, {
            method: 'POST',
            redirect: 'error',
            headers: {
              authorization: vapidAuthorization(to, vapid, new Date()),
              'content-encoding': 'aes128gcm',
              'content-type': 'application/octet-stream',
              ttl: String(TTL_SECONDS),
              urgency: 'normal',
            },
            body: new Uint8Array(payload),
            signal: AbortSignal.timeout(TIMEOUT_MS),
          });
          report?.(response.ok);
          if (response.status === 404 || response.status === 410) invalidTokens.push(to);
          else if (!response.ok) {
            logger.warn(`Web push answered ${String(response.status)} for ${endpointLabel(to)}`);
          }
        } catch {
          report?.(false);
          logger.warn(`Web push not sent to ${endpointLabel(to)}`);
        }
      }
      return { invalidTokens };
    },
  };
}
