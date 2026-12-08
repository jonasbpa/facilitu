# Changelog

## [0.1.1](https://github.com/jonasbpa/facilitu/compare/v0.1.0...v0.1.1) (2026-12-08)


### Bug Fixes

* **api-client:** strip base URL trailing slashes without a regex ([cffaa02](https://github.com/jonasbpa/facilitu/commit/cffaa02ef3fa71dbb6fbb486474c29fdd0cc55a1))
* **deps:** patch vulnerable transitive dependencies ([bfd1e65](https://github.com/jonasbpa/facilitu/commit/bfd1e651e5126171f6c332632eba4d14868b3ebb))
* **llm:** mask emails in linear time ([46a5218](https://github.com/jonasbpa/facilitu/commit/46a521833e05777358e9c5e0fe131379dfcba75c))
* **security:** resolve CodeQL ReDoS and auth naming alerts ([c510f1e](https://github.com/jonasbpa/facilitu/commit/c510f1ea3b59f117012da945929cd032be66e14c))

## 0.1.0 (2026-12-08)


### Features

* add releases, GHCR images and community files ([2493cb8](https://github.com/jonasbpa/facilitu/commit/2493cb89b9a2c7152c3dfa972d5156d2bf1c70af))
* **deploy:** let self-hosters run released GHCR images ([1ac5cd0](https://github.com/jonasbpa/facilitu/commit/1ac5cd0940f8d253bb00ae765238d67c6384b3d8))


### Documentation

* add Code of Conduct, funding and README community sections ([69322bf](https://github.com/jonasbpa/facilitu/commit/69322bfc0fa1cd6ca3bd9ee03c00b895099aa1b1))
* document the release GitHub App setup ([7e219cb](https://github.com/jonasbpa/facilitu/commit/7e219cb8ba42e3a465397b93050b18a44ff6159f))
* drop the plan and keep its lasting context in architecture notes ([acae5e5](https://github.com/jonasbpa/facilitu/commit/acae5e51fa5701caca4454eabd8cde8bf9789fe8))
* move agent instructions to AGENTS.md ([eb04c34](https://github.com/jonasbpa/facilitu/commit/eb04c3411de31ae44343326b6d09fccfc7250c63))
* **readme:** replace the phase status with a features list ([8acebfa](https://github.com/jonasbpa/facilitu/commit/8acebfa4fffca5f6dcd3e38fc9be14e97ab60e22))
* replace the phase status with features and drop the plan ([71c6937](https://github.com/jonasbpa/facilitu/commit/71c6937b7a9caef7956939f291bba2de8972553e))
* seed CHANGELOG.md with the history before 0.1.0 ([ca64c1d](https://github.com/jonasbpa/facilitu/commit/ca64c1d4ac0aea02e1928245436f70154ef21391))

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
