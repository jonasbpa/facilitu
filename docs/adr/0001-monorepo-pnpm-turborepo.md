# 0001 — Monorepo with pnpm workspaces and Turborepo

- Status: Accepted
- Date: 2026-11-05

## Context

The product has a NestJS API, a background worker, a React web app and an Expo mobile app. They share payload schemas, finance logic, design tokens and translations. Keeping them in separate repositories would mean publishing internal packages and keeping versions in sync by hand.

## Decision

One repository with pnpm workspaces and Turborepo:

- `apps/api`, `apps/worker`, `apps/web`, `apps/mobile`
- `packages/contracts`, `packages/domain`, `packages/api-client`, `packages/tokens`, `packages/i18n`, `packages/config`

Turborepo runs lint, type-check, test and build with caching and only for affected packages. Nx was considered and rejected as heavier than this project needs.

## Consequences

- Shared code changes land in one pull request with the apps that use them.
- Expo needs pnpm-compatible Metro configuration (workspace root watch folders, hoisting where required).
- CI runs per affected package, keeping pipelines short as the repository grows.
