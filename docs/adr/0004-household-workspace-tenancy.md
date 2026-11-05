# 0004 — Household workspace as tenant, Postgres RLS, private accounts

- Status: Accepted
- Date: 2026-11-05

## Context

A household shares finances, but not necessarily all of them: a member may want an account only they can see. The product will later serve many households, and a leak between households is the worst failure it can have.

## Decision

- `Workspace` is the tenant. `User` joins it through `Membership` with a role (OWNER, ADMIN, MEMBER, VIEWER).
- Every finance table has a `workspaceId`. Isolation is enforced twice: a Prisma client extension scopes queries to the session's workspace, and PostgreSQL row-level security rejects anything outside it.
- Accounts have `visibility`: SHARED or PRIVATE. A private account and its transactions are visible only to its owner, and are excluded from other members' totals, counts and reports.
- The workspace id always comes from the authenticated session, never from the request body.

## Consequences

- Every query path needs tests for both workspace isolation and private-account visibility.
- RLS requires setting the workspace on the database connection per request (transaction-scoped `set_config`), which has to work with connection pooling.
- Aggregations (dashboard, reports, forecast) must apply visibility rules per viewer, so cached results are per member, not per workspace.
