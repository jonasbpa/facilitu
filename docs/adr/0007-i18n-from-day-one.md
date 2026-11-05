# 0007 — i18n from day one, pt-BR default

- Status: Accepted
- Date: 2026-11-05

## Context

The first users speak Brazilian Portuguese, but the product is meant to be sold and may reach other locales. Retrofitting translation into an app full of hardcoded strings is slow and error-prone.

## Decision

- Every user-facing string (web, mobile, emails, push notifications, server-generated reports) goes through translation catalogs in `packages/i18n`.
- pt-BR is the default and the only complete locale at first; English comes later.
- The API returns error codes with parameters, not sentences. Clients translate them; server-rendered content (emails, push, reports) uses the same catalogs.
- Money, numbers and dates are formatted with `Intl` for the active locale.
- The library is chosen in Phase 1 (likely i18next with react-i18next, which works on both web and React Native).

## Consequences

- Code review rejects hardcoded user-facing strings.
- Catalog keys are shared across web and mobile, so copy stays consistent.
- A missing-key check runs in CI.
