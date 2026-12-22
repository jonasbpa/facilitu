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
