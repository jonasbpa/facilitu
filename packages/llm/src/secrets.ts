import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const INFO = 'facilitu/ai-api-key/v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

function derive(masterSecret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', masterSecret, Buffer.alloc(0), INFO, 32));
}

/**
 * Seals an API key with AES-256-GCM under a key derived from the server's secret. `context` is
 * authenticated but not stored (workspace and provider), so a sealed value copied onto another
 * household's row does not open.
 */
export function sealSecret(plaintext: string, masterSecret: string, context: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', derive(masterSecret), iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const parts = [iv, body, cipher.getAuthTag()].map((part) => part.toString('base64url'));
  return [VERSION, ...parts].join('.');
}

/** Throws when the value was tampered with, or sealed under another secret or context. */
export function openSecret(sealed: string, masterSecret: string, context: string): string {
  const [version, iv, body, tag] = sealed.split('.');
  if (version !== VERSION || !iv || body === undefined || !tag) {
    throw new Error('Unreadable sealed secret');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    derive(masterSecret),
    Buffer.from(iv, 'base64url'),
    { authTagLength: TAG_BYTES },
  );
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(body, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}
