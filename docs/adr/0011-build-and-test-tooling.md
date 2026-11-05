# 0011 — Build and test tooling

- Status: Accepted
- Date: 2026-11-05

## Context

Phase 1 had to pick how shared TypeScript packages are built and consumed by three very different runtimes (NestJS on Node, Vite in the browser, later Metro on React Native), how NestJS is compiled and tested, and which major versions to start on. Several choices were not obvious:

- NestJS needs `emitDecoratorMetadata` for dependency injection. esbuild, tsx, Node's type stripping and Vite's default Oxc transform do not emit it.
- NestJS 11 is CommonJS; the shared packages are best published as ESM for Vite and Metro.
- In November 2026 the newest majors were NestJS 12, ESLint 10 and TypeScript 7 (the native compiler). typescript-eslint supported TypeScript only below 6.1, and ESLint 9 was out of support.

## Decision

- **Shared packages** (`contracts`, `domain`, `tokens`, `i18n`, `api-client`) are ESM, compiled by `tsc` to `dist` with declarations. They use a platform-neutral tsconfig (no DOM or Node types; `api-client` adds DOM for `fetch` types only and lint forbids browser globals). Turborepo builds them before their consumers (`^build`).
- **NestJS apps** compile with `tsc` to CommonJS and load the ESM packages through Node 24's `require(esm)`. Development uses `facilitoo-nest-dev` (in `packages/config`): `tsc --watch` plus `node --watch`, no extra dependency.
- **Generated code** (Prisma client, token outputs) is produced by a Turborepo `generate` task that every other task depends on, and is gitignored. The TanStack Router route tree is committed so a clean checkout type-checks.
- **Tests run on Vitest** everywhere. NestJS tests use `unplugin-swc` so decorator metadata is emitted; the API suite boots the real application with stubbed PostgreSQL and Redis.
- **Versions**: TypeScript 6.0 (the latest supported by typescript-eslint), ESLint 10 (flat config, as planned for 9), NestJS 11 as agreed for Phase 1, Prisma 7 with the `prisma-client` generator and the `pg` driver adapter, pnpm 12 (upgraded from 10 after Phase 1) with `minimumReleaseAge` of one day and `allowBuilds` for dependency build scripts.

## Consequences

- One test runner and one compiler for every package; no Jest, no Nest CLI, no bundler for the backend.
- Shared packages must be built before dependents type-check or run; Turborepo handles it, and the web dev server picks up rebuilt `dist` output.
- Metro must handle the JSON import attributes used in `packages/i18n` and the ESM `exports` maps; to be confirmed when the Expo app starts (Phase 8).
- Upgrading to TypeScript 7 waits for typescript-eslint; upgrading to NestJS 12 is a separate, deliberate step.
