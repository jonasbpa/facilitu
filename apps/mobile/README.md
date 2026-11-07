# Facilitu mobile

Expo (SDK 58) app with Expo Router, on the same `contracts`, `domain`, `api-client`, `tokens` and `i18n` packages as the web. Decisions: [ADR 0014](../../docs/adr/0014-mobile-app-and-push.md).

## Run

`pnpm --filter @facilitu/mobile start` starts Metro. Expo Go cannot load this app (push needs a development build), so install the development APK below on the phone. `EXPO_PUBLIC_API_URL` selects the API; the default is production.

For a look at the screens without a phone, `expo export --platform web` gives a browser build. It only serves development checks: secure storage falls back to localStorage and push is off.

## First Android build

Run these once, from `apps/mobile`:

1. `pnpm dlx eas-cli login`. The project already exists on EAS, and its id is in `app.config.ts`.
2. Create a Firebase project with an Android app for `dev.jonasbpa.facilitu`. Upload its `google-services.json` as an EAS file variable named `GOOGLE_SERVICES_JSON`, and its FCM V1 service account key with `pnpm dlx eas-cli credentials`.
3. `pnpm dlx eas-cli build --platform android --profile development` builds an installable APK. Use the `preview` profile for a build that needs no Metro.

## Links from emails

Invites, password resets and email confirmations point to `https://facilitu.jonasbpa.dev`. Android opens them in the app after verifying the domain against `https://facilitu.jonasbpa.dev/.well-known/assetlinks.json` (`apps/web/public/.well-known/`), which lists the EAS signing certificate SHA-256. A new keystore needs a new fingerprint there and in `PASSKEY_ANDROID_ORIGINS`.

## Passkeys and sign-in with Google or GitHub

- Passkeys use Android's Credential Manager (`react-native-passkey`), which only hands out passkeys for `facilitu.jonasbpa.dev` to an app the site vouches for. The same `assetlinks.json` must list both relations, `delegate_permission/common.handle_all_urls` and `delegate_permission/common.get_login_creds`, for `dev.jonasbpa.facilitu` with the signing certificate SHA-256. The API also needs the app's origin in `PASSKEY_ANDROID_ORIGINS`: `android:apk-key-hash:` followed by that SHA-256 as base64url (convert the colon-separated hex to bytes, then to base64url).
- Google and GitHub open in the system browser (`expo-web-browser`) and come back through `facilitu://oauth-callback`; no extra setup beyond the server's OAuth clients.
- `expo-image-picker`, `expo-web-browser` and `react-native-passkey` are native modules: install a new EAS build before using these features.
