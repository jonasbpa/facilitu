# 0008 — Web first, then the Expo mobile app

- Status: Accepted
- Date: 2026-11-05

## Context

Both a web app and iOS/Android apps are planned. The domain (sync, categorization, bills, installments, forecast) will change a lot in the first phases.

## Decision

- Build the web app first (React + Vite + TanStack Router/Query + Tailwind).
- Build the mobile app after the core domain is stable, with Expo (managed workflow, development builds, Expo Router, EAS Build and Submit).
- Everything that is not UI is shared from the start: `packages/contracts`, `packages/domain`, `packages/api-client`, `packages/tokens`, `packages/i18n`.
- Push alerts ship with the mobile app; until then alerts are in-app and by email.

## Consequences

- Faster iteration while the domain settles; one UI to change at a time.
- The API and shared packages must not assume a browser (no cookie-only auth, no DOM APIs in shared code).
