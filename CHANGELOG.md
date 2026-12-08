# Changelog

## [Before 0.1.0](https://github.com/jonasbpa/facilitu/commits/5f6948ff21cad76c06840e47271e58819a2e0f5d) (2026-12-08)

Everything built before versioned releases started. Release entries are added above this one from the conventional commits on `main`. The [commit history](https://github.com/jonasbpa/facilitu/commits/5f6948ff21cad76c06840e47271e58819a2e0f5d) has the details.

### Foundation

* pnpm and Turborepo monorepo with guards against non-pnpm installs, CI for lint, type-check, tests and build, and Docker Compose for local development.
* Design tokens shared by the web and Android apps, and pt-BR catalogs for every screen, email and notification.

### Accounts and households

* Sign-up, sign-in and sessions, households with invites and roles, and private accounts hidden from other members by row-level security in PostgreSQL.
* Two-step sign-in with an authenticator app, passkeys, and sign-in with Google or GitHub.
* Profile and household photos, name and email changes confirmed by email.

### Bank sync

* MeuPluggy connections through Pluggy: first sync of 365 days, incremental syncs, authenticated webhooks, a daily reconcile and live sync status.

### Transactions

* Statement with filters, bulk edits, splits and manual entries.
* Categorization by household rules, merchant memory and the Pluggy category map, with optional categorization by the household's own LLM.
* Transfer matching between the household's accounts, so card bill payments are not counted twice.
* OFX and CSV import, and CSV and XLSX export.
* Money out never takes an income category; refunds may keep an expense category.

### Credit cards

* Bills named by their closing month, derived from transactions and completed with the provider's bills when available.
* Installment grouping, six projected bills, monthly commitments, the best purchase day and installment simulation.

### Planning

* Budgets per category, goals, an emergency fund suggestion and recurring entries.
* Day-by-day cash flow forecast and net worth with monthly history.

### Insights

* Dashboard and monthly report for any month, year or date range, with the monthly summary also sent by email.
* Alerts for budgets, duplicate charges, subscription price increases, fees, card bills due soon and expiring consents.
* IRPF helper for health and education expenses.
* Assistant that answers questions about the household's finances with the household's own OpenAI, Anthropic or DeepSeek key, and proposes changes that a member confirms.

### Apps

* Android app built with Expo with every screen of the web, push alerts and passkeys.
* Installable web app with Web Push, including on iPhone from the Home Screen.

### Open source and self-hosting

* Licensed under AGPL-3.0-or-later, with a self-hosting guide, an invite-only signup default after the first account and a hardened production Compose stack.
* Contributing guide, security policy and Code of Conduct.
