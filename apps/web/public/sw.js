/* global self */
// Web push only. There is no fetch handler on purpose: nothing is cached, so the site never shows
// stale financial data and a new release still appears on the next load.

self.addEventListener('install', () => {
  void self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let payload = {};
  try {
    payload = event.data?.json() ?? {};
  } catch {
    /* Display the app name for malformed payloads. */
  }
  const { title = 'Facilitu', body, url = '/' } = payload;
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icons/icon-192.png',
      badge: '/icons/badge-96.png',
      data: { url },
    }),
  );
});

// Browsers may replace a subscription on their own, which silently ends the alerts. Where this event
// exists the new one is registered right away; elsewhere the app does it the next time it opens.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(renewSubscription(event).catch(() => undefined));
});

async function renewSubscription(event) {
  const windows = await self.clients.matchAll({ type: 'window' });
  const visible = windows.find((client) => client.visibilityState === 'visible');
  if (visible) {
    // The open app registers it, and shows the change.
    visible.postMessage({ type: 'push-subscription-change' });
    return;
  }
  const post = (path, body, method = 'POST') =>
    self.fetch(`/api/auth/${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  // One refresh at a time with the tabs, hidden ones included: src/lib/session-lock.ts.
  const refresh = () => post('refresh', {});
  const { locks } = self.navigator;
  const refreshAlone = () =>
    locks ? locks.request('facilitu-session-refresh', refresh) : refresh();
  const readKey = () => self.fetch('/api/auth/push-devices/web-key', { cache: 'no-store' });
  let response = await readKey();
  if (response.status === 401 && (await refreshAlone()).ok) response = await readKey();
  if (!response.ok) return;
  const { publicKey } = await response.json();
  if (!publicKey) return;
  const { pushManager } = self.registration;
  const subscription =
    (await pushManager.getSubscription()) ??
    (await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey }));
  const { endpoint, keys } = subscription.toJSON();
  const registered = await post('push-devices/web', { endpoint, keys });
  const old = event.oldSubscription?.endpoint;
  if (registered.ok && old && old !== endpoint) {
    await post('push-devices/web', { endpoint: old }, 'DELETE');
  }
}

async function openScreen(url) {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of windows) {
    try {
      await client.focus();
      await client.navigate(url);
      return;
    } catch {
      // This window cannot be driven from here; a new one below still gets there.
    }
  }
  await self.clients.openWindow(url);
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = event.notification.data?.url;
  let screen = '/';
  if (typeof url === 'string' && url.startsWith('/')) {
    try {
      const target = new URL(url, self.location.origin);
      if (target.origin === self.location.origin)
        screen = target.pathname + target.search + target.hash;
    } catch {
      /* Open the home screen for an invalid target. */
    }
  }
  event.waitUntil(openScreen(screen));
});
