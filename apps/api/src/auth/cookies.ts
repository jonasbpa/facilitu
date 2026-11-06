import { API_PREFIX } from '@facilitoo/contracts';

/** httpOnly cookies of the web app. Native apps use the Authorization header instead. */
export const ACCESS_COOKIE = 'fc_access';
export const REFRESH_COOKIE = 'fc_refresh';
/** The refresh cookie only travels to the auth routes. */
export const REFRESH_COOKIE_PATH = `${API_PREFIX}/auth`;

export interface CookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'lax' | 'strict';
  path: string;
  maxAge?: number;
}

/** The part of the Express response used to set cookies. */
export interface CookieResponse {
  cookie(name: string, value: string, options: CookieOptions): unknown;
  clearCookie(name: string, options: CookieOptions): unknown;
}

/** Reads one cookie from a Cookie header without a parsing dependency. */
export function readCookie(header: string | string[] | undefined, name: string): string | null {
  const value = Array.isArray(header) ? header.join('; ') : header;
  if (!value) return null;
  for (const part of value.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) {
      const raw = part.slice(index + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

export function accessCookieOptions(secure: boolean, maxAgeMs: number): CookieOptions {
  // Lax: cross-site POSTs never carry it, and mutations also need a same-origin Origin header.
  return { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: maxAgeMs };
}

export function refreshCookieOptions(secure: boolean, maxAgeMs: number): CookieOptions {
  return {
    httpOnly: true,
    secure,
    sameSite: 'strict',
    path: REFRESH_COOKIE_PATH,
    maxAge: maxAgeMs,
  };
}

export function clearAuthCookies(response: CookieResponse, secure: boolean): void {
  const { maxAge: _a, ...access } = accessCookieOptions(secure, 0);
  const { maxAge: _r, ...refresh } = refreshCookieOptions(secure, 0);
  response.clearCookie(ACCESS_COOKIE, access);
  response.clearCookie(REFRESH_COOKIE, refresh);
}
