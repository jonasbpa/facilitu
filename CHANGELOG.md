# Changelog

## [0.3.1](https://github.com/jonasbpa/facilitu/compare/v0.3.0...v0.3.1) (2026-12-22)


### Bug Fixes

* resolve the minor points from the self-host review ([#39](https://github.com/jonasbpa/facilitu/issues/39)) ([354246e](https://github.com/jonasbpa/facilitu/commit/354246e1d00075b02b3a21d0c1b915d6756973c6))


### Documentation

* **readme:** update for v0.3.0 ([#37](https://github.com/jonasbpa/facilitu/issues/37)) ([044b88c](https://github.com/jonasbpa/facilitu/commit/044b88cc813cb94f143333d7b302494f667b633a))

## [0.3.0](https://github.com/jonasbpa/facilitu/compare/v0.2.1...v0.3.0) (2026-12-22)


### Features

* **deploy:** add the self-host install and administration flow ([#33](https://github.com/jonasbpa/facilitu/issues/33)) ([82179d5](https://github.com/jonasbpa/facilitu/commit/82179d50fca8c92e598048f4765a615f8fcf79c1))


### Bug Fixes

* **deps:** clear the open dependency alerts ([#36](https://github.com/jonasbpa/facilitu/issues/36)) ([f9f0bc5](https://github.com/jonasbpa/facilitu/commit/f9f0bc54ce58d0c3c5e29fdcee9262e0da695073))

## [0.2.1](https://github.com/jonasbpa/facilitu/compare/v0.2.0...v0.2.1) (2026-12-14)


### Bug Fixes

* **cards:** close the remaining refund and description gaps from [#22](https://github.com/jonasbpa/facilitu/issues/22) ([#29](https://github.com/jonasbpa/facilitu/issues/29)) ([613fb3c](https://github.com/jonasbpa/facilitu/commit/613fb3c3c545d55404f2ddb6b4bca9191c4b7173))

## [0.2.0](https://github.com/jonasbpa/facilitu/compare/v0.1.1...v0.2.0) (2026-12-09)


### Features

* **deploy:** add an optional encrypted database backup image ([9747620](https://github.com/jonasbpa/facilitu/commit/9747620791225fac9f01fb76ab168ceb3dd52f6f))
* **deploy:** add optional encrypted database backups for self-hosters ([05f0b71](https://github.com/jonasbpa/facilitu/commit/05f0b7194c21c9b35ff0e803e024998fbd0f0529))
* **deploy:** keep Redis out of backups for now ([27132a2](https://github.com/jonasbpa/facilitu/commit/27132a2a367987a2f6fcf2a557e0053fd3593017))
* **deploy:** let backups use a dump-only role and a pinned image ([f98f2e0](https://github.com/jonasbpa/facilitu/commit/f98f2e069233dd0b9712c2b946620ea9036d136b))
* **deploy:** run the backup service behind a Compose profile ([d3a45bf](https://github.com/jonasbpa/facilitu/commit/d3a45bf41e4ec8faba80d0576ca33233168b81ca))
* **deploy:** snapshot Redis on request and share buckets by prefix ([f64bed4](https://github.com/jonasbpa/facilitu/commit/f64bed47c331c9cd9375670433843ac5556b8544))


### Bug Fixes

* **cards:** settle card bills only on strong payment evidence ([#22](https://github.com/jonasbpa/facilitu/issues/22)) ([c3be51f](https://github.com/jonasbpa/facilitu/commit/c3be51f10a0cc30064175ce31b07ab6e40e94ae3))
* **deploy:** address review of the backup scripts ([4fee78a](https://github.com/jonasbpa/facilitu/commit/4fee78afa06d31db0381e67b19fdc6d95542d088))
* **deploy:** harden backup runs, restores and alerts after review ([7c673d9](https://github.com/jonasbpa/facilitu/commit/7c673d9ac2cc5af0899f64ef3f6b27d294493f33))
* **deploy:** make backup verification, retention and restore safe ([5ae22de](https://github.com/jonasbpa/facilitu/commit/5ae22de26e2e611ad90a3a7bfa7f7ea04af07d75))
* **overview:** count uncategorized entries of the selected period ([#27](https://github.com/jonasbpa/facilitu/issues/27)) ([5f65061](https://github.com/jonasbpa/facilitu/commit/5f65061e218f40409dea473ffb026b3bc909ed52))
* **worker:** finish the rest of a sync when one account read is refused ([90ca36b](https://github.com/jonasbpa/facilitu/commit/90ca36b53ec77fa2e1173edab28cd1d5547f6ce8))
* **worker:** stop transaction paging whose cursor does not advance ([85538b8](https://github.com/jonasbpa/facilitu/commit/85538b89dc311360358bc692f1936c3b927aba43))


### Documentation

* clarify self-hosting maintenance steps ([83b0566](https://github.com/jonasbpa/facilitu/commit/83b056604a174c59e5ec855e5a257c5576e56a08))
* document bank connectors and the registry decision ([1829eba](https://github.com/jonasbpa/facilitu/commit/1829ebac3ee7289516a30b2df8c3b4fb043021d5))
* document encrypted backups for self-hosters ([3a6da0b](https://github.com/jonasbpa/facilitu/commit/3a6da0ba777cad0173807711e367ab93bd81969d))
* explain bank data deletion and restore ports ([4a920f5](https://github.com/jonasbpa/facilitu/commit/4a920f593970fb5f8e7966d384693e7988fa8623))
* explain the container images section in release notes ([3df0d9e](https://github.com/jonasbpa/facilitu/commit/3df0d9e00e4b67b29e8ee36250b45d1bf8762f3a))
* guide bug reports and contributions ([44fb61f](https://github.com/jonasbpa/facilitu/commit/44fb61f155b23577a3feac6081dc08a46fc39706))
* improve Facilitu onboarding ([ef21184](https://github.com/jonasbpa/facilitu/commit/ef21184c640d8995e2022a398d3dfd05f250ee24))
* keep Portuguese setup in the configured directory ([ee55647](https://github.com/jonasbpa/facilitu/commit/ee55647965681825eeacb8ae2cfce8d4c101ba95))
* make self-hosting easy to find ([fc4d97b](https://github.com/jonasbpa/facilitu/commit/fc4d97ba6a8a3211bc22c606ae744bd414225f09))
* point self-hosted backups at db-backup ([d3ef4e8](https://github.com/jonasbpa/facilitu/commit/d3ef4e80704d30b0a952a3a80c2ded2b794f591e))
* preserve release image notes when syncing main ([d84b306](https://github.com/jonasbpa/facilitu/commit/d84b3069c8b0eb33e144f7a56da8d734e87cf085))
* retain the bank connectors guide when syncing main ([8f97b0a](https://github.com/jonasbpa/facilitu/commit/8f97b0a294af6d63b8577f1788b2b9501f6ff037))
* update backup docs after review ([85d20d9](https://github.com/jonasbpa/facilitu/commit/85d20d955a42df61bfcd5a442c0250d4ba520e45))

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
