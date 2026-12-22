# Architecture decision records

One file per decision: context, decision, consequences. A decision that changes later gets a new record that supersedes the old one; old records are not rewritten.

| # | Title | Status |
| --- | --- | --- |
| [0001](0001-monorepo-pnpm-turborepo.md) | Monorepo with pnpm workspaces and Turborepo | Accepted |
| [0002](0002-postgresql-prisma.md) | PostgreSQL with Prisma | Accepted |
| [0003](0003-pluggy-behind-provider-abstraction.md) | Pluggy behind a provider abstraction | Accepted; interface refined by 0018 |
| [0004](0004-household-workspace-tenancy.md) | Household workspace as tenant | Accepted |
| [0005](0005-money-as-integer-cents.md) | Money as integer cents | Accepted |
| [0006](0006-auth-in-nestjs.md) | Authentication built in NestJS | Accepted |
| [0007](0007-i18n-from-day-one.md) | i18n from day one | Accepted |
| [0008](0008-web-first-then-expo.md) | Web first, then Expo | Accepted |
| [0009](0009-self-hosting-oracle-cloudflare.md) | Single-origin HTTPS deployment | Accepted; edge and deploy superseded by 0012 |
| [0010](0010-i18next.md) | i18next for translations | Accepted |
| [0011](0011-build-and-test-tooling.md) | Build and test tooling | Accepted |
| [0012](0012-shared-host-nginx-and-ci-deploy.md) | Shared host nginx edge and CI-built image deploys | Accepted |
| [0013](0013-household-llm-keys.md) | The household brings its LLM key | Accepted |
| [0014](0014-mobile-app-and-push.md) | The mobile app and push alerts | Accepted |
| [0015](0015-sign-in-methods-and-photos.md) | Sign-in methods, the second step and photos | Accepted |
| [0016](0016-installable-web-and-web-push.md) | The installable site and web push | Accepted |
| [0017](0017-assistant-proposes-member-confirms.md) | The assistant proposes, the member confirms | Accepted |
| [0018](0018-connector-registry.md) | Bank connectors behind a registry | Accepted |
| [0019](0019-encrypted-backups.md) | Optional encrypted backups with the shared db-backup image | Accepted |
| [0020](0020-instance-owner-and-host-updater.md) | An instance owner and a host-side updater | Accepted |
