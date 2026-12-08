# Facilitu mobile

The Android app is built for a specific Facilitu instance. Build your own APK to use your own server. The Expo app shares its API client, contracts, and translations with the web. See [ADR 0014](../../docs/adr/0014-mobile-app-and-push.md).

## Build for your instance

1. [Deploy Facilitu](../../SELF_HOSTING.md) first.
2. From `apps/mobile`, remove the official project values from `build.base.env` and `build.production.env` in `eas.json`. Sign in with `pnpm dlx eas-cli login`, then create or link your own Expo project for the `facilitu` slug with `pnpm dlx eas-cli project:init`. Use the new project ID in `EAS_PROJECT_ID` when EAS asks you to update the dynamic config.
3. Set these variables in your EAS build environment or your own profile's `env` in `eas.json`:

   | Variable | Example or purpose |
   | --- | --- |
   | `APP_HOST` | `app.example.com`. Sets the Android App Links host and the default HTTPS API origin. |
   | `EXPO_PUBLIC_API_URL` | Optional API origin override, without `/api`. Use the same host as `APP_HOST` for a release. |
   | `ANDROID_PACKAGE` | `com.example.facilitu`. Choose a package unique to your app. |
   | `EAS_PROJECT_ID` | Your Expo project's ID. |
   | `IOS_BUNDLE_IDENTIFIER` | Optional iOS bundle ID override. Defaults to `ANDROID_PACKAGE`. |

4. For push, create a Firebase project with an Android app matching `ANDROID_PACKAGE`. Set `GOOGLE_SERVICES_JSON` to the path of your `google-services.json` file locally or provide it as an EAS file variable for cloud builds. Upload the FCM V1 service account key with `pnpm dlx eas-cli credentials`. Keep these files private.
5. From `apps/mobile`, run `pnpm dlx eas-cli build --platform android --profile preview` for an installable APK. Use `development` for an APK that connects to Metro.

With the development APK installed, set `EXPO_PUBLIC_API_URL` to an origin your emulator or phone can reach and set `EAS_PROJECT_ID` to the Expo project ID used to build that APK. Set both in your shell or in `apps/mobile/.env.local` before starting Metro with `pnpm --filter @facilitu/mobile start`. Push registration needs the project ID in the Metro manifest. The Expo config uses `http://localhost:5173` when both API URL and host are unset. The app's native modules require a development build.

## Android App Links and passkeys

1. Get the SHA-256 fingerprint of the certificate signing the APK from EAS credentials or your keystore. For a Play-distributed app, use the Play App Signing certificate.
2. Set `ANDROID_PACKAGE` and `ANDROID_CERT_SHA256` in the server `.env` for self-host Compose or the GitHub environment variables for SSH deploys. Use colon-delimited SHA-256 fingerprints, separated by commas if needed. Rebuild the web image and check the published file at `https://app.example.com/.well-known/assetlinks.json`.
3. For Android passkeys, set `PASSKEY_ANDROID_ORIGINS` in the server `.env`. Each origin is `android:apk-key-hash:` followed by the signing certificate SHA-256 as base64url. Decode the hex fingerprint to bytes, then encode those bytes. Use commas between origins, then recreate the API.

The generated App Links file grants the Android app permission to open invite, reset, verification, and confirmation links, and to use the site's passkeys. Update the fingerprints and Android origins when your signing certificate changes.

Google and GitHub sign-in use the system browser and return through `facilitu://oauth-callback`. Configure the OAuth clients on the server with the callback URLs in [the environment template](../../.env.example).
