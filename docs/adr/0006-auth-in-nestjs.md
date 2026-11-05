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
