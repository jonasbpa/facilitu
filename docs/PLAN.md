# Facilitu — product and technical plan

Status: Phases 1–8 done · last updated 2026-11-06

## 1. Product

Facilitu is a household finance planner for Brazilian families.

- **Phase 1, personal:** one household (two adults), using MeuPluggy to read the real accounts of each person.
- **Phase 2, SaaS:** the same product sold to other households, using Pluggy Connect under a commercial contract.
- The code is multi-tenant from the first commit, so the SaaS phase does not need a rewrite.
- Interface language: pt-BR, through i18n. Every user-facing string goes through translation catalogs.

## 2. Decisions

| # | Decision | Status |
| --- | --- | --- |
| [0001](adr/0001-monorepo-pnpm-turborepo.md) | Monorepo with pnpm workspaces and Turborepo | Accepted |
| [0002](adr/0002-postgresql-prisma.md) | PostgreSQL with Prisma (not TypeORM, not Drizzle) | Accepted |
| [0003](adr/0003-pluggy-behind-provider-abstraction.md) | Pluggy behind a provider abstraction; MeuPluggy first | Accepted |
| [0004](adr/0004-household-workspace-tenancy.md) | Household workspace as tenant, Postgres RLS, private accounts | Accepted |
| [0005](adr/0005-money-as-integer-cents.md) | Money stored as integer cents | Accepted |
| [0006](adr/0006-auth-in-nestjs.md) | Authentication built in NestJS | Accepted |
| [0007](adr/0007-i18n-from-day-one.md) | i18n from day one, pt-BR default | Accepted |
| [0008](adr/0008-web-first-then-expo.md) | Web first, then the Expo mobile app | Accepted |
| [0009](adr/0009-self-hosting-oracle-cloudflare.md) | Self-hosting on an Oracle ARM VM behind Cloudflare: proxied DNS, Origin CA, one hostname | Accepted; edge and deploy superseded by 0012 |
| [0010](adr/0010-i18next.md) | i18next for translations on web, mobile and server | Accepted |
| [0011](adr/0011-build-and-test-tooling.md) | Build and test tooling: tsc-built ESM packages and apps, Vitest | Accepted |
| [0012](adr/0012-shared-host-nginx-and-ci-deploy.md) | Shared host nginx as the edge; images built in CI and loaded over SSH | Accepted |
| [0013](adr/0013-household-llm-keys.md) | The household brings its LLM key: OpenAI, Anthropic or DeepSeek, read-only tools, opt-in | Accepted |
| [0014](adr/0014-mobile-app-and-push.md) | Mobile app on Expo SDK 58, tokens in secure storage, generic push through Expo | Accepted |
| [0015](adr/0015-sign-in-methods-and-photos.md) | Profile and email change, photos in PostgreSQL, TOTP second step, Google/GitHub sign-in, passkeys | Accepted |

## 3. Pluggy constraints that shape the design

| Fact | Consequence |
| --- | --- |
| MeuPluggy is free for personal use only: up to 5 connections, no commercial use, refreshed every 24h, no manual refresh, authorization lasts one year (`consentExpiresAt`, then `LOGIN_ERROR` / `USER_AUTHORIZATION_EXPIRED`). | Phase 1 runs free. Each adult has their own MeuPluggy account. The app warns before consent expires. SaaS needs Pluggy Connect. |
| Our banks: Mercado Pago, Banco do Brasil, Nubank, Inter, C6. | Exactly 5 connections per person, no slack. A sixth institution goes through OFX/CSV import. |
| The Bills product is guaranteed only on regulated Open Finance connections (direct connectors: Inter PF and Itaú Cartões only). | Bills are also derived from transactions plus each card's closing and due day. Phase 3 starts by checking what MeuPluggy returns for each bank. |
| Installments carry `installmentNumber` and `totalInstallments` but no group id; `totalAmount` only on direct connectors; they move from PENDING without `billId` to POSTED with `billId`. | Installment grouping and future-bill projection are our own logic, in `packages/domain`. |
| Monthly limits per CPF and institution: recent transactions (7 days) 240 calls, historical (7 days to 12 months) 4 calls, bills 30, accounts 4. | Fetch history once, then sync incrementally. Never re-fetch history casually. |
| Webhooks are not signed. Authentication is a custom secret header set on `POST /webhooks`, a `clientId` check and an optional IP allowlist. Answer 2xx within 10 s; up to 3 attempts. | Treat a webhook as a signal: store it, deduplicate by `eventId`, queue a job, read the data back from the API. |
| API key from `POST /auth` lasts 2 h; connect token lasts 30 min with limited scope. | Cache the API key in Redis and refresh it. The key never leaves the backend. |

Event names differ between pages of the docs (`transactions/created` vs `transaction/created`); confirm against the live API in Phase 3.

References: [MeuPluggy personal use](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use) · [Credit card bills](https://docs.pluggy.ai/docs/products/credit-card-bills) · [Credit card installments](https://docs.pluggy.ai/en/docs/products/credit-card-installments) · [Webhooks](https://docs.pluggy.ai/en/docs/developer-tools/webhooks-ref) · [Authentication](https://docs.pluggy.ai/en/docs/authentication)

## 4. Architecture

```
apps/
  api/        NestJS: REST, socket.io gateway, Pluggy webhooks
  worker/     NestJS standalone: BullMQ consumers (sync, enrichment, alerts, reports)
  web/        React + Vite + TanStack Router/Query + Tailwind (+ shadcn/ui from Phase 2)
  mobile/     Expo (React Native) + Expo Router
packages/
  db/         Prisma schema + migrations, tenant-scoped client (server only: api and worker)
  contracts/  zod schemas → DTOs, REST and socket event types (shared by everything)
  domain/     pure TS: money, bill cycles, installment grouping, transfer matching,
              categorization rules, forecast — heavily unit tested
  api-client/ typed client + TanStack Query hooks (web and mobile)
  tokens/     design tokens → CSS variables / Tailwind theme and an RN theme
  i18n/       translation catalogs (pt-BR first)
  llm/        OpenAI, Anthropic and DeepSeek behind one interface, sealing of API keys (server only)
  config/     tsconfig, eslint, prettier presets
```

- **Redis** backs BullMQ and the socket.io Redis adapter.
- **socket.io** rooms per workspace (`workspace:{id}`). Events: `sync:progress`, `transactions:changed`, `bill:updated`, `budget:alert`, `notification:new`.
- **Provider abstraction:** `FinancialDataProvider` with `PluggyProvider` (mode `meupluggy` or `connect`), `FileImportProvider` (OFX/CSV) and `ManualProvider`.
- **Contracts first:** zod schemas in `packages/contracts` are the source of truth for API payloads. Prisma types never leak to clients.

## 5. Core data model

- `User`, `Workspace`, `Membership` (role: OWNER, ADMIN, MEMBER, VIEWER), `Invite`, `Session`
- `Connection` — provider item: provider, external id, status, `consentExpiresAt`, `lastSyncAt`, owner user
- `Account` — CHECKING, SAVINGS, CREDIT_CARD, INVESTMENT, LOAN, CASH; source (PROVIDER, IMPORT, MANUAL); balance, credit limit, `closingDay`, `dueDay`; `visibility` (SHARED, PRIVATE), owner
- `CreditCardBill` — period, closing and due dates, total, minimum, finance charges, status (OPEN, CLOSED, PAID, OVERDUE), source (PROVIDER, DERIVED)
- `Transaction` — external id, date, amount in cents, status (PENDING, POSTED), raw and clean description, merchant, category, `billId`, `installmentGroupId`, `transferPairId`, `spentByMemberId`, tags, notes, `ignored`, tax-deductible flag
- `InstallmentGroup`, `Category` (system tree mapped from Pluggy categories + workspace custom), `CategoryRule`, `MerchantMemory`, `Tag`
- `Budget`, `Goal` (incl. emergency fund), `RecurringEntry` (user-marked recurring income and expenses), `NetWorthSnapshot`
- `ImportBatch` (OFX/CSV), `MonthlyReport`, `Notification`, `AlertRule`
- `WebhookEvent` (idempotency), `SyncRun`, `AuditLog`

Every finance row carries `workspaceId` (ADR 0004).

## 6. Sync pipeline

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

Transfer matching is critical: without it, a card bill is counted twice (the purchases on the card and the payment from checking).

## 7. Scope

### MVP (web)

- Connect banks through MeuPluggy; accounts, balances, live sync status; consent-expiry warnings
- Transactions: filters (period, account, card, category, person, tag, text), bulk recategorize, split, notes, ignore
- Categorization: automatic + user rules + merchant memory; transfer detection
- Credit cards: open, closed and future bills; bill breakdown by category; installments in progress; amount already committed for the next months; best purchase day per card
- Imports and manual data: OFX/CSV import, manual accounts (cash), CSV/XLSX export
- Dashboard: income vs expense, by category, person and card, 12-month trend
- Budgets per category with alerts
- Cash flow forecast: balance projection from installments, bills and recurring entries the user marks
- Goals and emergency fund
- Net worth: accounts, investments and loans (depends on what MeuPluggy returns)
- Monthly report: report page + email summary
- Household: shared and private accounts, who spent what
- Brazil-specific: IRPF helper (tag deductible health and education expenses, yearly export), anomaly alerts (duplicate charges, subscription price increases, IOF, interest and late fees from `financeCharges`), AI assistant (opt-in natural-language questions over the household's data, LLM categorization fallback)
- Alerts delivered in-app (socket.io) and by email

### With the mobile app

- Expo app with every screen of the web
- Push alerts (bill due, budget at 80%, unusual spending)

### Later (V2)

- Automatic subscription and recurring-payment detection
- Couple settlement ("acerto de contas"): split rules, who owes whom

### SaaS phase

- Pluggy commercial contract; Pluggy Connect widget on web and mobile with `clientUserId`
- Billing (Stripe or a Brazilian gateway with Pix), plans built around number of connections
- LGPD: consent terms, privacy policy, data export, account deletion that also deletes provider items (Apple requires in-app account deletion)
- Field-level encryption for sensitive data (MFA done, ADR 0015), audit log, Sentry and OpenTelemetry, no personal data in logs
- Admin backoffice
- Backups and a restore runbook (deferred until then, see §9)

## 8. Roadmap

Each phase lands as one or more pull requests to `main`.

| Phase | Name | Deliverable |
| --- | --- | --- |
| 0 | Bootstrap | Repository settings, README, this plan, ADRs, design system reference |
| 1 | Foundation (done) | Monorepo and tooling, docker-compose for local dev, CI (lint, type-check, test, build), `packages/tokens`, `packages/i18n`, deploy skeleton on the VM behind Cloudflare |
| 2 | Auth and workspace (done) | Sign-up and login, sessions, household, invites, roles, RLS, private accounts |
| 3 | Pluggy (MeuPluggy) (done; data check pending) | Data check per bank, connections, accounts, initial and incremental sync, webhooks, BullMQ, live sync status |
| 4 | Transactions (done) | List, filters, bulk edit, split; categorization, rules, merchant memory; transfer matching; OFX/CSV import; manual accounts; export |
| 5 | Credit cards (done) | Bills (provider and derived), installments, projections, best purchase day |
| 6 | Planning (done) | Budgets, goals and emergency fund, recurring entries, cash flow forecast, net worth |
| 7 | Insights (done) | Dashboard, monthly report (page and email), anomaly alerts, IRPF helper, AI assistant |
| 8 | Mobile (done) | Expo app with every screen of the web, push alerts |
| 9 | SaaS hardening | Pluggy Connect in production, billing, LGPD, admin, observability, backups, store release |

How each phase is implemented (branching, worktrees, PR split) is decided per phase; Phases 1 to 7 landed as small commits directly on `main`.

### Phase 1 summary

- pnpm workspaces (pnpm 12 since the upgrade after Phase 1) + Turborepo 2 with `generate`, `lint`, `typecheck`, `test`, `build`, `dev` pipelines; install guards against non-pnpm installs (README, "Why only pnpm").
- Shared packages: `config` (strict tsconfig, ESLint 10 flat config, Prettier), `domain` (integer-cents money), `contracts` (health, error codes, socket events), `tokens` (CSS variables, Tailwind v4 theme, React Native themes), `i18n` (i18next, pt-BR catalogs, Intl formatting, locale key check), `api-client` (typed fetch client, TanStack Query factories).
- `apps/api`: NestJS (11, now 12), `/api` prefix, zod-validated env, Prisma 7 with the pg driver adapter (no models yet), liveness and readiness, contract error bodies, socket.io gateway with the Redis adapter, JSON logs, graceful shutdown.
- `apps/worker`: NestJS standalone + BullMQ, `system` queue with a heartbeat job.
- `apps/web`: Vite + React 19 + TanStack Router/Query + Tailwind v4 on the tokens + react-i18next; home page with the wordmark and the API status.
- Local `compose.yaml` (PostgreSQL 18, Redis 7), GitHub Actions CI, and `deploy/` (Dockerfile, compose file, `deploy.sh`, runbook; the edge moved to the shared host nginx right after, ADR 0012). Tooling choices: [ADR 0011](adr/0011-build-and-test-tooling.md).

### Phases 2–4 summary

- **Prisma moved to `packages/db`**, shared by the api and the worker; the migrate image runs from there.
- **Auth (ADR 0006):** Argon2id and HS256 access tokens from `node:crypto` (no new dependencies); access token in an httpOnly cookie (or `Authorization: Bearer` for native apps), refresh token rotated on every use with reuse detection and a 30 s grace for racing tabs; Redis rate limits on login, sign-up and email endpoints; mutations with a foreign `Origin` refused. Sign-up is invite-only except for the first user (`SIGNUP_MODE`). Emails render from the `emails` catalog and go to Mailpit locally, log-only in production.
- **Tenancy (ADR 0004):** every finance table has a `tenant_isolation` policy. Tenant transactions `SET LOCAL ROLE facilitu_app` (not a superuser, so the policies bind even though the app logs in as the owner) and set `app.workspace_id` / `app.user_id`. Private accounts, and through them their transactions, are filtered by the database itself, totals included. System jobs run without a user.
- **Sync (Phase 3):** `FinancialDataProvider` and a fetch-based `PluggyProvider` (API key cached in Redis, `/v2/transactions` cursor paging). The first sync reads 365 days once; later syncs read the days since the last one plus a 7-day overlap. Webhooks are authenticated, stored once per `eventId` and only queue a BullMQ job; a daily reconcile catches missed ones. The worker pushes `sync:progress` and `transactions:changed` through Redis pub/sub to the api's socket rooms. Connections are registered by MeuPluggy item id (GET /v2/items is not available for MeuPluggy).
- **Transactions (Phase 4):** system category tree seeded per workspace with a Pluggy category map; enrichment order rules, then merchant memory, then provider category; transfer matching between the household's own accounts (card bill payments included); filters, cursor pages and totals that skip transfers and ignored rows; bulk edits, splits, manual entries, OFX/CSV import (UTF-8 or Windows-1252, idempotent) and a pt-BR CSV export.
- **Web:** auth pages, app shell with household switcher and "Ocultar valores", live sync status, accounts, transactions, categories and rules, imports and settings.
- **Still open from these phases:** the per-bank data check with real MeuPluggy data (sign of card amounts, bills, investments). XLSX export and an email provider (Resend) landed with Phase 5.

### Phases 5–7 summary

- **Rename:** the project became **Facilitu** (package scope `@facilitu`, database role `facilitu_app`, host `facilitu.jonasbpa.dev`). Production was redeployed from an empty database, so the first migrations were renamed in place.
- **Leftovers of Phase 4:** XLSX export next to the CSV (exceljs, real dates and numbers, no formulas). Email goes through `packages/mail` (render from the `emails` catalog; log, Mailpit or Resend over plain fetch), shared by the api and the worker.
- **Credit cards (Phase 5):** bills are named by the month they close in; a purchase before the closing date belongs to that bill, one on the closing day or later to the next ("melhor dia de compra" = closing day). Bills are derived from transactions (`packages/domain` cards.ts); provider bills (Pluggy `/bills`, read at most every 20 h per card for the 30-call quota) override the total of the bill with the same due date and add the minimum payment and finance charges. Payments in the next cycle pay a bill; without payment data in the card feed a past bill is never called overdue. Installments carry no purchase id, so purchases are grouped by account, merchant, count, amount and first bill, for both cycle-dated and purchase-dated feeds (to confirm in the data check); installments still to come give the open bill's expected total, six projected bills and the commitments per month.
- **Planning (Phase 6):** budgets per expense category (subcategories count toward the parent; overlapping budgets refused), goals that follow a linked account's balance when the viewer can see it, the emergency fund suggested at six months of average spending, recurring entries, a day-by-day cash flow forecast of checking, savings and cash through recurring entries and unpaid card bills, and net worth from balances with a monthly history. Balance snapshots are stored per account (daily job) so history respects private accounts.
- **Insights (Phase 7):** one definition of income and spending everywhere (`packages/db` spending.ts: no transfers, ignored rows, split originals or transfer-kind categories). Dashboard on the overview (month totals against the previous month, 12-month trend, by category, person and card), the monthly report page and email (1st of the month, 08:00, opt-out per member), and the IRPF helper (health, health insurance and education; never pharmacy; CSV export). Alerts are evaluated per member with that member's view after syncs, edits and imports (30 s debounce) and daily at 07:00: budgets at 80% and past 100%, duplicate charges (R$ 20 or more), subscription price increases, fees (IOF, interest, late, annual, bank), card bills due in three days and consents about to expire. One notification per finding (dedupe key), pushed over the socket; the important ones go out in one digest email.

### AI assistant

- **Per household ([ADR 0013](adr/0013-household-llm-keys.md)):** an admin saves an API key per provider (ChatGPT, Claude or DeepSeek) and turns one on; it stays off by default. The key is checked with the provider's free models list, sealed with `AI_KEY_SECRET` and never returned.
- **Assistant:** members ask in `/assistant`; viewers cannot, since each question spends the household's key. The model calls read-only tools that use the same services as the screens, as the member asking, so RLS keeps other members' private accounts out. Answers stream over SSE and are kept per member (RLS). Limits: 30 questions per hour per member, 6 model turns per question, the last 20 messages as context.
- **Data sent:** tool results carry amounts in reais and names instead of ids. Account numbers, raw descriptions, notes and internal ids are left out, and CPFs, long numbers and emails in descriptions are masked.
- **LLM categorization:** a separate opt-in, step 4 of the enrichment. After syncs and imports, descriptions (one line per merchant, with direction only) of what has no category go out; each row goes once, and only empty categories are written (`CategorySource.LLM`).

### Phase 8 summary

- **App (`apps/mobile`, [ADR 0014](adr/0014-mobile-app-and-push.md)):** Expo SDK 58 and Expo Router. Five tabs (overview, transactions, cards, plan, more) lead to every web screen, assistant and imports included. Same shared packages as the web; pure helpers moved from `apps/web` to `packages/domain`.
- **Sessions:** tokens in secure storage through a `TokenStore` in `packages/api-client`. A refresh that cannot reach the API no longer ends the session, on the web too.
- **Push:** `PushDevice` per session, `notifyByPush` per member, and one generic message per alert evaluation through Expo.
- **Checked on an Android phone (first EAS build, 2026-11-06):** push and opening the alerts screen from it, staying signed in, the assistant's streaming, statement import, export sharing, icon and splash screen.
- **iOS without a paid account ([ADR 0016](adr/0016-installable-web-and-web-push.md)):** the site installs from Safari to the Home Screen and receives alerts through web push.
- **Still open:** `assetlinks.json` for links from emails, the native iOS app, and a store release (Phase 9).

## 9. Infrastructure

- **Host:** Oracle Cloud Always Free ARM VM (Ampere A1), Vinhedo region, pay-as-you-go account. The VM is shared with another of the owner's apps (Ubuntu 22.04, host nginx 1.18). Facilitu runs with Docker Compose in `/srv/facilitu`: web (static build on nginx), api, worker, PostgreSQL, Redis. Runbook: [deploy/README.md](../deploy/README.md).
- **Domain:** `facilitu.jonasbpa.dev`, DNS and TLS on Cloudflare.
- **Routing:** one hostname, path-based: `/` web app, `/api` REST, `/socket.io` realtime, `/api/webhooks/pluggy` webhooks. Same origin means no CORS and simple cookies. Cloudflare Universal SSL covers only one subdomain level under `jonasbpa.dev`, so a host like `api.facilitu.jonasbpa.dev` would need an extra certificate.
- **Ingress:** Cloudflare proxied DNS, SSL/TLS mode Full (strict), with a Cloudflare Origin CA certificate (`/etc/ssl/facilitu/origin.{pem,key}`) on the host nginx, which proxies to the web container (`127.0.0.1:8180`) and the API (`127.0.0.1:3100`). The host already limits 443 to Cloudflare's IP ranges and restores the client IP from `CF-Connecting-IP`; Authenticated Origin Pulls stays off because the shared zone-level certificate adds nothing on top of that filter. The API trusts exactly one proxy hop. See [ADR 0012](adr/0012-shared-host-nginx-and-ci-deploy.md).
- **WebSockets:** proxied by Cloudflare. socket.io's default 25 s ping keeps connections under Cloudflare's 100 s idle timeout.
- **Webhook security behind Cloudflare:** secret header and `clientId` check in the API; Pluggy's source IP comes in `CF-Connecting-IP`, or is enforced by a Cloudflare WAF rule on the webhook path.
- **Images and deploys:** on a push to `main` that can change the server (not only docs, the mobile app or workflows; a manual run always deploys), GitHub Actions runs CI, builds the four images for `linux/arm64` on an arm64 runner, loads them on the VM over SSH (no registry) and runs `deploy.sh <sha>`; `:previous` is kept for rollback.
- **Secrets:** one `/srv/facilitu/.env` on the VM (mode 600), never committed; `deploy/env.production.example` documents the keys. Deploy credentials are GitHub Actions secrets.
- **Mobile builds:** EAS Build and Submit, not on the VM.
- **Backups: deferred by decision.** Risk accepted for the personal phase: losing the VM loses manual data (categories, rules, notes, goals, manual accounts) and anything older than the 12 months Pluggy can return again. Revisit before anyone outside the household uses the product.

## 10. Localization

- No hardcoded user-facing strings in web, mobile, emails or notifications.
- Shared catalogs in `packages/i18n`, pt-BR first, English later.
- The API returns error codes and parameters, not sentences; clients translate them. Emails and push messages are rendered on the server from the same catalogs.
- Numbers, money and dates are formatted with `Intl` for the active locale (`pt-BR`, BRL).
- Library: i18next, with react-i18next on web and mobile and plain i18next on the server ([ADR 0010](adr/0010-i18next.md)). Keys are typed; a check in `pnpm lint` fails when a locale folder differs from pt-BR.

## 11. Design system

See [design-system.md](design-system.md). `packages/tokens` (`tokens.json`) is the source of truth for the tokens since Phase 1. Icons: Lucide. No logo yet: the wordmark is "Facilitu" set in Bricolage Grotesque.

## 12. Security and privacy baseline

- Provider API keys only on the backend; Pluggy stores bank credentials, we store item ids.
- Households' LLM keys sealed with AES-256-GCM, bound to the workspace and provider, never returned; provider error text never logged, since it can quote the key.
- RLS on every finance table; tenant id taken from the session, never from the request body.
- Argon2 password hashing, short-lived access tokens, rotating refresh tokens, per-device sessions.
- Private accounts invisible to other members, including in totals.
- "Ocultar valores" (hide amounts) on every screen that shows money.
- No personal or financial data in logs.

## 13. Open questions

- What MeuPluggy returns per bank (bills, investments, loans, the sign of card amounts): answered by the Phase 3 data check once the Pluggy credentials are in place.
- A per-zone custom Authenticated Origin Pulls certificate, if 443 on the host ever opens beyond Cloudflare (ADR 0012).
- Move to TypeScript 7 once typescript-eslint supports it (ADR 0011).
- Backup strategy (deferred).
