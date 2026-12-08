# Architecture notes

Background that shapes the code beyond individual [decision records](adr/), including Pluggy constraints, how sync runs, and the security and privacy baseline.

## Repository layout

The monorepo uses pnpm workspaces and Turborepo. Shared client packages are platform-neutral. `db` and `llm` run on the server only.

| Path | Role |
| --- | --- |
| `apps/api` | NestJS REST API under `/api` and Socket.IO gateway |
| `apps/worker` | NestJS worker for BullMQ sync, reconciliation and insights jobs |
| `apps/web` | React, Vite and TanStack Router/Query installable web app |
| `apps/mobile` | Android app with Expo and Expo Router |
| `packages/contracts`, `packages/api-client` | Zod API contracts and typed client with shared query factories |
| `packages/db`, `packages/domain` | PostgreSQL/Prisma schema and tenant client, plus platform-neutral finance logic |
| `packages/i18n`, `packages/tokens` | pt-BR catalogs, formatting and shared design tokens |
| `packages/llm`, `packages/mail` | LLM adapters and key sealing, plus email rendering and delivery |
| `packages/config`, `deploy` | Shared tool configuration and Docker deployment files |

See [Contributing](../CONTRIBUTING.md) for local setup and checks, [Self-hosting](../SELF_HOSTING.md) for released Compose images, and the [example CI deployment](../deploy/README.md) for the SSH-based rollout.

## Pluggy constraints

| Fact | Consequence |
| --- | --- |
| MeuPluggy is free for personal use only: up to 5 connections, no commercial use, refreshed every 24h, no manual refresh, authorization lasts one year (`consentExpiresAt`, then `LOGIN_ERROR` / `USER_AUTHORIZATION_EXPIRED`). | The app warns before consent expires. OFX/CSV imports cover additional institutions. |
| The Bills product is guaranteed only on regulated Open Finance connections (direct connectors: Inter PF and Itaú Cartões only). | Bills are also derived from transactions plus each card's closing and due day. |
| Installments carry `installmentNumber` and `totalInstallments` but no group id; `totalAmount` only on direct connectors; they move from PENDING without `billId` to POSTED with `billId`. | Installment grouping and future-bill projection are our own logic, in `packages/domain`. |
| Monthly limits per CPF and institution: recent transactions (7 days) 240 calls, historical (7 days to 12 months) 4 calls, bills 30, accounts 4. | Fetch 12 months of history once, then sync incrementally. Never re-fetch history casually. |
| Webhooks are not signed. Authentication is a custom secret header set on `POST /webhooks`, a `clientId` check and an optional IP allowlist. Answer 2xx within 10 s; up to 3 attempts. | Treat a webhook as a signal: store it, deduplicate by `eventId`, queue a job, read the data back from the API. |
| API key from `POST /auth` lasts 2 h; connect token lasts 30 min with limited scope. | Cache the API key in Redis and refresh it. The key never leaves the backend. |

References: [MeuPluggy personal use](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use) · [Credit card bills](https://docs.pluggy.ai/docs/products/credit-card-bills) · [Credit card installments](https://docs.pluggy.ai/en/docs/products/credit-card-installments) · [Webhooks](https://docs.pluggy.ai/en/docs/developer-tools/webhooks-ref) · [Authentication](https://docs.pluggy.ai/en/docs/authentication)

## Sync pipeline

```
Pluggy webhook ─► api: secret header + clientId ─► store WebhookEvent (dedupe eventId) ─► 200
                                                        │
                                                   BullMQ job
                                                        ▼
fetch from Pluggy ─► upsert by external id (bulk INSERT … ON CONFLICT) ─► normalize (cents, sign)
─► enrich: 1. user rules  2. merchant memory  3. Pluggy category map  4. optional LLM fallback
─► transfer matching (card bill payments, transfers between the household's own accounts)
─► installment grouping + future bills ─► budget and anomaly checks
─► socket.io emit to the workspace room

+ daily reconcile job for missed webhooks, within the rate limits
```

The worker reads each connection through the connector registered for its provider ([connectors.md](connectors.md)).

Transfer matching is critical: without it, a card bill is counted twice (the purchases on the card and the payment from checking).

## Security and privacy baseline

- Provider API keys only on the backend; Pluggy stores bank credentials, we store item ids.
- Households' LLM keys sealed with AES-256-GCM, bound to the workspace and provider, never returned; provider error text never logged, since it can quote the key ([ADR 0013](adr/0013-household-llm-keys.md)).
- RLS on every finance table; tenant id taken from the session, never from the request body ([ADR 0004](adr/0004-household-workspace-tenancy.md)).
- Argon2 password hashing, short-lived access tokens, rotating refresh tokens, per-device sessions ([ADR 0006](adr/0006-auth-in-nestjs.md)).
- Private accounts invisible to other members, including in totals.
- "Ocultar valores" (hide amounts) on every screen that shows money.
- No personal or financial data in logs.

## Open questions

- What MeuPluggy returns per bank (bills, investments, loans, the sign of card amounts) still needs a check against real data.
- Move to TypeScript 7 once typescript-eslint supports it ([ADR 0011](adr/0011-build-and-test-tooling.md)).
