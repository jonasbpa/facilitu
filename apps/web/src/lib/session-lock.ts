/** `public/sw.js` uses the same name. */
const LOCK = 'facilitu-session-refresh';
/** A tab the system suspended in the middle of a refresh keeps the lock until it wakes up. */
const WAIT_MS = 30_000;

/**
 * Runs one session refresh at a time in this browser. The tabs and the service worker share the
 * refresh cookie, and the API answers the second use of one token by clearing it.
 */
export async function withSessionLock<T>(run: () => Promise<T>, waitMs = WAIT_MS): Promise<T> {
  // Missing on plain http and in older browsers.
  const locks = (navigator as Partial<Navigator>).locks;
  if (!locks) return run();
  const waiting = new AbortController();
  const timer = setTimeout(() => waiting.abort(), waitMs);
  let started = false;
  try {
    return await locks.request(LOCK, { signal: waiting.signal }, () => {
      started = true;
      clearTimeout(timer);
      return run();
    });
  } catch (error) {
    if (started) throw error;
    return run();
  } finally {
    clearTimeout(timer);
  }
}
