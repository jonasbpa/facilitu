# Facilitu mobile

Expo (SDK 58) app with Expo Router, on the same `contracts`, `domain`, `api-client`, `tokens` and `i18n` packages as the web. Decisions: [ADR 0014](../../docs/adr/0014-mobile-app-and-push.md).

## Run

`pnpm --filter @facilitu/mobile start` starts Metro. Expo Go cannot load this app (push needs a development build), so install the development APK below on the phone. `EXPO_PUBLIC_API_URL` selects the API; the default is production.

For a look at the screens without a phone, `expo export --platform web` gives a browser build. It only serves development checks: secure storage falls back to localStorage and push is off.

## First Android build

Run these once, from `apps/mobile`:

1. `pnpm dlx eas-cli login`, then `pnpm dlx eas-cli init`. Set the project id it prints as `EAS_PROJECT_ID` in the `env` of the `base` profile in `eas.json`.
2. Create a Firebase project with an Android app for `dev.jonasbpa.facilitu`. Upload its `google-services.json` as an EAS file variable named `GOOGLE_SERVICES_JSON`, and its FCM V1 service account key with `pnpm dlx eas-cli credentials`.
3. `pnpm dlx eas-cli build --platform android --profile development` builds an installable APK. Use the `preview` profile for a build that needs no Metro.

## Links from emails

Invites, password resets and email confirmations point to `https://facilitu.jonasbpa.dev`. Android opens them in the app only after verifying the domain: publish `https://facilitu.jonasbpa.dev/.well-known/assetlinks.json` with the SHA-256 of the signing certificate (`eas credentials` shows it). Until then they open in the browser and work on the web.
