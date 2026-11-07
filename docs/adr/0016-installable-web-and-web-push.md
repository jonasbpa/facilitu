# 0016 — The installable site and web push

- Status: Accepted
- Date: 2026-11-07

## Context

The Expo app reaches iPhones only through a paid Apple Developer account (ADR 0014). The owner wants Facilitu on iOS before paying for one, so the site has to work when added to the Home Screen, alerts included. It does not replace the native app for an App Store release, and it exercises `apps/web`, not `apps/mobile`.

## Decision

- **Install:** a manifest, icons and safe-area handling. Page heights use `--app-height`, the screen minus its insets. The status bar stays in the `default` style, because `black-translucent` forces white text over a light page.
- **No offline:** the service worker only handles push and has no fetch handler. Nothing is cached, so financial data is never stale and a release appears on the next load, as before.
- **Web push:** standard Web Push, since Expo tokens do not work in browsers. iOS delivers it from iOS 16.4, only to a site opened from the Home Screen. Encryption (RFC 8291) and VAPID (RFC 8292) use `node:crypto` over plain fetch, with no new dependency, and are checked against the RFC's example.
- **Devices:** a browser is a `PushDevice` with `platform` set to `web`, its endpoint as the token, and its keys in `webP256dh` and `webAuth`. It follows the session like a phone, so signing out stops the messages and signing in claims it again.
- **Endpoints:** the worker posts to a URL the browser supplied, so only the push services of major browsers are accepted, when it is registered and again when it is sent. Redirects are refused. A browser using another service cannot subscribe.
- **Choice per browser:** the switch affects this browser only. `notifyByPush` still turns off every device, and switching a browser on sets it again.
- **Text:** the same generic text as the app (ADR 0014), even though the push service only sees ciphertext here. It shows on the lock screen.

## Consequences

- Without `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` the option stays hidden. Changing the pair stops delivery until each browser turns alerts on again.
- Installing is manual on iOS (Share, Add to Home Screen), and the app explains it only in Configurações.
- An installed site keeps its storage apart from Safari. A link from an email opens in Safari, where the person may have to sign in.
- A subscription the browser replaces on its own is not caught by the service worker. It stops receiving until alerts are turned on again.
- Chromium can test the flow and layout on a desktop, but real delivery and safe areas need an iPhone.
