# 0015 — Sign-in methods, the second step and photos

- Status: Accepted
- Date: 2026-11-06

## Context

ADR 0006 built email and password sign-in and asked for MFA before the SaaS launch. People also want to sign in with Google or GitHub and with passkeys, to edit their name and email, and to give themselves and their households a photo and a banner. The host is a single shared VM with PostgreSQL and Redis and no object storage.

## Decision

- **Profile:** the name changes directly. The email changes only after a link sent to the new address is opened (`EmailToken` purpose `CHANGE_EMAIL`), the old address gets a notice, and asking for it needs the password.
- **Photos:** stored in PostgreSQL (`Image`, bytea) after `sharp` turns them into a fixed-size WebP (512×512 for people and households, 1800×600 for banners), applying the EXIF orientation and dropping all metadata. A file that does not decode is refused. Photos are served without a session by a random v4 id that changes with every upload, so they cache forever and the invite page and native image views need no token.
- **Second step:** TOTP (RFC 6238) on `node:crypto`, ten one-time recovery codes stored as hashes, the secret sealed with a key derived from `AUTH_SECRET`. A correct password answers with a five-minute challenge token instead of a session. Codes are never accepted twice and attempts are rate-limited.
- **Google and GitHub:** authorization code flow with PKCE over plain fetch, no SDK. A nonce cookie ties the provider's answer to the browser that started it, and the app gets a one-time code to exchange like a login, so tokens never travel in a URL and the second step still applies. A provider identity signs in to its linked account, else to the account with the same verified email, else creates a password-less account that follows `SIGNUP_MODE` and joins a pending invite for that email. Each provider appears only when its credentials are set.
- **Passkeys:** discoverable WebAuthn credentials verified with `@simplewebauthn/server`, user verification required, so a passkey also stands for the second step. Android uses Credential Manager through `react-native-passkey`, accepted through `PASSKEY_ANDROID_ORIGINS` and the site's `assetlinks.json`.
- **Never locked out:** an account always keeps one way in (password, a linked provider or a passkey); removing the last one is refused.

## Consequences

- Rotating `AUTH_SECRET` signs everyone out and also invalidates every authenticator app setup.
- Photos make the database, and so its backups, larger; at a few tens of KB each this is negligible for a household app.
- Google and GitHub need OAuth clients registered with the callback `https://<host>/api/auth/oauth/<provider>/callback`; passkeys on Android need the signing certificate in `assetlinks.json`. Until then those buttons stay hidden or work on the web only.
- `expo-image-picker`, `expo-web-browser` and `react-native-passkey` are native modules: the phone needs a new EAS build.
