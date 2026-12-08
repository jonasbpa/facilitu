import { argon2, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Password hashing with Argon2id from node:crypto (Node 24.7+), no native dependency.
 * Parameters follow the OWASP minimum: 19 MiB, 2 passes, 1 lane. Hashes are stored in the PHC
 * string format, so the parameters can be raised later and old hashes still verify.
 */
const ARGON2 = { memory: 19_456, passes: 2, parallelism: 1, tagLength: 32 } as const;

interface Argon2Params {
  memory: number;
  passes: number;
  parallelism: number;
  tagLength: number;
}

function argon2id(password: string, salt: Buffer, params: Argon2Params): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    argon2('argon2id', { message: password, nonce: salt, ...params }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

const b64 = (buffer: Buffer) => buffer.toString('base64').replace(/=+$/, '');

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await argon2id(password, salt, ARGON2);
  const params = `m=${String(ARGON2.memory)},t=${String(ARGON2.passes)},p=${String(ARGON2.parallelism)}`;
  return `$argon2id$v=19$${params}$${b64(salt)}$${b64(hash)}`;
}

const PHC = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const match = PHC.exec(stored);
  if (!match) return false;
  const [, memory, passes, parallelism, salt, hash] = match;
  const expected = Buffer.from(hash ?? '', 'base64');
  const actual = await argon2id(password, Buffer.from(salt ?? '', 'base64'), {
    memory: Number(memory),
    passes: Number(passes),
    parallelism: Number(parallelism),
    tagLength: expected.length,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Whether a stored hash uses weaker parameters than today's and should be rehashed. */
export function needsRehash(stored: string): boolean {
  const match = PHC.exec(stored);
  return (
    !match ||
    Number(match[1]) < ARGON2.memory ||
    Number(match[2]) < ARGON2.passes ||
    Number(match[3]) < ARGON2.parallelism
  );
}

/** URL-safe random token with 256 bits of entropy. */
export function randomToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Tokens are stored only as SHA-256 hashes: a database leak does not leak usable links. */
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

// --- JWT (HS256), only what access tokens need -------------------------------------------------

const JWT_HEADER = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');

/**
 * HS256 signature: an HMAC keyed by the server's AUTH_SECRET over the token's header and payload.
 * The payload carries ids and timestamps, never a password, and a MAC is the right primitive here;
 * passwords go through `hashPassword` (Argon2id).
 */
function sign(input: string, secret: string): string {
  return createHmac('sha256', secret).update(input).digest('base64url');
}

export function signJwt(payload: Record<string, unknown>, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const input = `${JWT_HEADER}.${body}`;
  return `${input}.${sign(input, secret)}`;
}

/**
 * Returns the payload of a token signed with `secret` that has not expired, or null. The header
 * must be exactly ours, which rules out `alg: none` and algorithm confusion.
 */
export function verifyJwt(
  token: string,
  secret: string,
  now = Date.now(),
): Record<string, unknown> | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts as [string, string, string];
  if (header !== JWT_HEADER || !safeEqual(signature, sign(`${header}.${body}`, secret))) {
    return null;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (typeof payload !== 'object' || payload === null) return null;
  const { exp } = payload as { exp?: unknown };
  if (typeof exp !== 'number' || exp * 1000 <= now) return null;
  return payload as Record<string, unknown>;
}
