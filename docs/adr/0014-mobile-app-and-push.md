# 0014 — The mobile app and push alerts

- Status: Accepted
- Date: 2026-11-06

## Context

Phase 8 brings the Expo app planned in ADR 0008. It covers everything the web does, not only a core set. The owner uses Android; iOS would need a paid Apple account. This machine has no Android SDK, so builds run on EAS.

## Decision

- **Stack:** Expo SDK 58 with Expo Router, development builds through EAS, Android first with the code kept cross-platform. `react` and `react-dom` are pinned to 19.3.0 in the catalog: the SDK's renderer refuses any other version, and the workspace must hold a single copy.
- **Sessions:** tokens live in the Keychain or Keystore through `expo-secure-store`. `packages/api-client` takes a `TokenStore`, sends a bearer token and refreshes with the token in the body. After changing workspace it refreshes, because the access token names the workspace. Only an answer from the API ends a session, so being offline never signs anybody out.
- **Interface:** a small kit on the design tokens (`src/components`), with no UI library. Bottom sheets replace dialogs, and charts use `react-native-svg`. Exports go to the share sheet, and statements come from the document picker.
- **Push:** Expo Push Service over plain fetch from the worker, with no new server dependency. A `PushDevice` belongs to a session, so signing out stops its messages. Members opt out with `notifyByPush`.
- **Push text:** generic, one message per evaluation ("Uma fatura vence nos próximos dias"). It passes through Expo and Google and shows on the lock screen, so amounts, names and merchants stay inside the app, whatever "Ocultar valores" says.

## Consequences

- Push reaches a phone only with a development or release build, an EAS project and a Firebase project (`apps/mobile/README.md`).
- Expo tickets report only some dead tokens, and receipts are not polled. A stale token costs one failed delivery per alert until the phone registers again or its session ends.
- A failed send is not retried: the alert is already stored and shown in the app.
- Emailed links open the app only once the host serves `assetlinks.json` with the signing certificate. They work on the web until then.
- There are no component tests on React Native. Pure logic is covered by Vitest, and CI bundles the app for Android. Screens were checked in the browser build, which does not exercise native modules (secure storage, push, document picker, file download).
