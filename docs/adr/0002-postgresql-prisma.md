# 0002 — PostgreSQL with Prisma

- Status: Accepted
- Date: 2026-11-05

## Context

The data is relational (households, members, accounts, bills, transactions, installments) and needs row-level security, exact money values and heavy aggregation for reports. Options considered: Prisma, TypeORM, Drizzle.

| Need | Prisma | TypeORM | Drizzle |
| --- | --- | --- | --- |
| Type safety of query results | Exact, including selected fields and relations | Relations typed as always loaded; raw query results untyped | Exact |
| `bigint` cents | Native `bigint` | Returned as string without a transformer | Native with `bigint` mode |
| Migrations | Schema-first, reliable diffs | Generated from entities, often noisy | drizzle-kit |
| Bulk upsert | Raw `INSERT … ON CONFLICT` needed | Native | Native |
| NestJS integration | Small `PrismaService` | Official module | Small provider |

## Decision

PostgreSQL with Prisma. Raw SQL (TypedSQL or `$queryRaw`) in two places: bulk upserts during sync and the heavier report aggregations. RLS policies live in SQL migrations.

## Consequences

- Strong typing across the API and worker; Prisma types stay inside the backend (clients use `packages/contracts`).
- Bulk sync writes and reports are hand-written SQL and need their own tests.
- Tenant scoping uses a Prisma client extension that sets the workspace for each request (ADR 0004).
