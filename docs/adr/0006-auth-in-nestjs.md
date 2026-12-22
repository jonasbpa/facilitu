# 0006 — Authentication built in NestJS

- Status: Accepted
- Date: 2026-11-05

## Context

The web and mobile apps need sign-up, login, sessions per device, invites into a household and, later, MFA and social login. Hosted identity providers charge per user, which matters for a SaaS with consumer pricing.

## Decision

- Authentication lives in the API: Argon2 password hashing, short-lived JWT access tokens (about 15 minutes), rotating refresh tokens with reuse detection, one session record per device.
- Email verification and password reset by email.
- Google and Apple sign-in later (Apple sign-in is required on iOS when other social logins are offered).
- MFA before the SaaS launch.

## Consequences

- No per-user vendor cost and no external dependency for login.
- Security-sensitive code is ours to test and maintain: token rotation, rate limiting of login and reset endpoints, session revocation.

## Implementation notes (Phase 2)

- Argon2id (19 MiB, 2 passes, PHC strings) and HS256 JWTs both come from `node:crypto` (Node 24.7+), so authentication adds no dependency.
- Web sessions use httpOnly cookies: the access token (`SameSite=Lax`, path `/`) and the refresh token (`SameSite=Strict`, path `/api/auth`). Native apps send `x-facilitu-client: native`, receive the tokens in the body and use `Authorization: Bearer`.
- The refresh token is `<sessionId>.<secret>`; only the SHA-256 of the secret is stored. Reusing a rotated token revokes the session, except within 30 seconds of the rotation, when concurrent tabs are the likely cause. The web runs one refresh at a time per browser with the Web Locks API, shared by its tabs and the service worker, because the refused one clears the cookies.
- Access tokens carry the session's active workspace and role, so a role change or removal takes effect within 15 minutes; socket connections authenticate with the same token.
