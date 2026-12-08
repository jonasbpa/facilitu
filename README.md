# Facilitu

Household finance planner for Brazilian families. It aggregates bank accounts and credit cards through Open Finance (Pluggy), reads every card bill, categorizes transactions and adds the usual planning tools: budgets, goals, cash flow forecast, net worth and monthly reports, shared inside a household.

Facilitu is open source and self-hosted. Run your own instance with your own Pluggy development application and MeuPluggy account for bank sync. MeuPluggy is for personal, non-commercial use. To enable the assistant, bring your own LLM API key. An optional backup service writes daily age-encrypted database archives to R2, any S3-compatible bucket or a local volume ([Backups](SELF_HOSTING.md#backups)).

## Features

- **Bank sync:** accounts and credit cards through Open Finance with Pluggy (MeuPluggy), with a first sync of 12 months, incremental syncs, webhooks, a daily reconcile, live sync status and a warning before a bank consent expires.
- **Transactions:** filters, bulk edits, splits, notes, manual accounts and entries, OFX and CSV import, and CSV and XLSX export.
- **Categorization:** household rules, merchant memory and the Pluggy category map, with an optional LLM fallback; transfers between the household's own accounts are matched, so a card bill payment is not counted twice.
- **Credit cards:** open, closed and projected bills, installments in progress, commitments for the coming months and the best purchase day per card.
- **Planning:** budgets per category, goals and an emergency fund, recurring entries, a day-by-day cash flow forecast and net worth with monthly history.
- **Insights:** a dashboard and a monthly report (also sent by email), alerts for budgets, duplicate charges, subscription price increases, fees, bills due soon and expiring consents, and an IRPF helper for deductible health and education expenses.
- **AI assistant:** answers questions about the household's finances with the household's own OpenAI, Anthropic or DeepSeek key, and proposes changes that a member confirms.
- **Households:** members with roles and invites, shared and private accounts (private ones stay out of other members' views and totals), who spent what, and "Ocultar valores" to hide amounts on every money screen.
- **Apps:** an installable web app with Web Push, and an Android app with every screen of the web and push alerts.
- **Sign-in:** email and password, passkeys, an authenticator app as a second step, and Google or GitHub.

## Documentation

- [Self-hosting guide](SELF_HOSTING.md)
- [Build the Android app for your instance](apps/mobile/README.md)
- [Architecture notes](docs/architecture.md)
- [Bank connectors](docs/connectors.md)
- [Architecture decision records](docs/adr/)
- [Design system](docs/design-system.md)
- [Example CI deployment](deploy/README.md)
- [Changelog](CHANGELOG.md) and [releases](https://github.com/jonasbpa/facilitu/releases)
- [Contributing](CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Private vulnerability reporting](SECURITY.md)

## Built with

| Layer | Technology |
| --- | --- |
| Monorepo | [pnpm](https://pnpm.io) workspaces + [Turborepo](https://turborepo.com) |
| API | [NestJS](https://nestjs.com) 12, ESM (REST under `/api`, [Socket.IO](https://socket.io) at `/socket.io`) |
| Background jobs | NestJS standalone worker + [BullMQ](https://bullmq.io) ([Redis](https://redis.io)) |
| Database | [PostgreSQL](https://www.postgresql.org) 18 + [Prisma](https://www.prisma.io) 7 (driver adapter `@prisma/adapter-pg`) |
| Web | [React](https://react.dev) 19 + [Vite](https://vite.dev) + [TanStack](https://tanstack.com) Router/Query + [Tailwind CSS](https://tailwindcss.com) v4 |
| Mobile | [Expo](https://expo.dev) SDK 58 ([React Native](https://reactnative.dev)) + [Expo Router](https://docs.expo.dev/router/introduction/) |
| Contracts | [Zod](https://zod.dev) schemas shared by the API, worker and clients |
| Localization | [i18next](https://www.i18next.com), pt-BR catalogs in `packages/i18n` |
| Tests | [Vitest](https://vitest.dev) everywhere ([SWC](https://swc.rs) transform for NestJS) |
| Hosting | [Docker](https://www.docker.com) Compose behind a reverse proxy with HTTPS |
| Bank sync | [Pluggy](https://www.pluggy.ai) Open Finance (MeuPluggy) |

## Layout

```
apps/
  api/          NestJS: REST, socket.io gateway
  worker/       NestJS standalone: BullMQ consumers
  web/          React web app
  mobile/       Expo (React Native) app
packages/
  db/           Prisma schema, migrations, tenant-scoped client (api and worker)
  contracts/    zod schemas: REST payloads, error codes, socket events
  domain/       pure TypeScript finance logic (money in integer cents)
  api-client/   typed fetch client and TanStack Query factories
  tokens/       design tokens → CSS variables, Tailwind theme, React Native themes
  i18n/         i18next catalogs (pt-BR) and Intl formatting
  llm/          OpenAI, Anthropic and DeepSeek behind one interface, sealing of API keys (server only)
  mail/         email rendering and delivery (api and worker)
  config/       shared tsconfig, ESLint and Prettier presets
deploy/         Dockerfile, production compose, deploy script, host nginx site, runbook
```

Shared packages are platform-neutral (no DOM or Node APIs) so the Expo app can use them; `db` and `llm` are server-only.

## Prerequisites

- Node.js 24 (`.nvmrc`)
- pnpm through Corepack: `corepack enable pnpm` (or prefix commands with `corepack pnpm`). The exact version comes from `packageManager` in `package.json`.
- Docker with Compose v2 for PostgreSQL and Redis

## Setup

```sh
corepack pnpm install
cp apps/api/.env.example apps/api/.env
cp apps/worker/.env.example apps/worker/.env
cp packages/db/.env.example packages/db/.env
docker compose up -d          # PostgreSQL 18, Redis 7 and Mailpit on 127.0.0.1
pnpm db:migrate               # prisma migrate dev
pnpm dev                      # api :3000, worker, web :5173
```

Open <http://localhost:5173>. The Vite dev server proxies `/api` and `/socket.io` to the API, so the app is same-origin as in production.

Emails (verification, password reset, invites) land in Mailpit at <http://localhost:8025>.

Before creating the first account, set `BOOTSTRAP_TOKEN` in `apps/api/.env` to a value generated with `openssl rand -hex 32`. Restart the API if it is running. Enter the token in **Código de configuração** on the sign-up page.

After the first account, new accounts require an invitation by default, including when signing up through Google or GitHub. Set `SIGNUP_MODE=open` explicitly to allow public registration.

The tests that need real services (row-level security, auth, sync) run when `TEST_DATABASE_URL` and `TEST_REDIS_URL` are set, as CI does. Locally, put them in a gitignored `.env.test` in `apps/api`, `apps/worker` and `packages/db`, pointing at a database you do not mind truncating (the db and worker tests append their own suffix to the database name):

```sh
TEST_DATABASE_URL=postgresql://facilitu:facilitu@127.0.0.1:5432/facilitu_test
TEST_REDIS_URL=redis://127.0.0.1:6379/15
```

If ports 5432, 6379 or 3000 are taken on your machine, set `FACILITU_POSTGRES_PORT` / `FACILITU_REDIS_PORT` / `FACILITU_MAILPIT_PORT` for `docker compose`, `PORT` in `apps/api/.env`, and `API_PROXY_TARGET` for the web dev server, and keep the URLs in the `.env` files in sync.

## Scripts

Run from the repository root; Turborepo runs each task in dependency order and caches the results.

| Script | What it does |
| --- | --- |
| `pnpm dev` | API and worker in watch mode (tsc + `node --watch`), web on Vite |
| `pnpm build` | Builds every package and app |
| `pnpm lint` | Workspace guard, then ESLint and the locale key check |
| `pnpm typecheck` | `tsc --noEmit` everywhere |
| `pnpm test` | Vitest everywhere |
| `pnpm generate` | Prisma client and design token outputs (also run automatically before other tasks) |
| `pnpm format` / `pnpm format:check` | Prettier |
| `pnpm db:migrate` / `db:deploy` / `db:studio` | Prisma migrate dev, migrate deploy, Studio (`packages/db`) |
| `pnpm check:workspace` | Only the workspace guard (see below) |

## Why only pnpm

A previous Turborepo project hit an `npm install` that never finished and filled the disk with billions of files. This repository is set up so that cannot happen:

- `packageManager` pins pnpm, and a dependency-free `preinstall` guard stops `npm install` and `yarn` before they write anything.
- Internal dependencies use `workspace:*`, which npm and yarn reject instead of resolving recursively; there are no `file:` or `link:` dependencies.
- Workspace globs are exactly `apps/*` and `packages/*`.
- No package runs an install, a build or `turbo` from a lifecycle script; Prisma generate is a Turborepo task. Dependency install scripts are blocked except the explicit `allowBuilds` list in `pnpm-workspace.yaml`, and an unlisted build script fails the install.
- `scripts/check-workspace.mjs` enforces all of the above in `pnpm lint` and CI.

If something went wrong anyway (for example someone ran `npm install`): delete every `node_modules` folder and any `package-lock.json` / `yarn.lock`, then reinstall with pnpm.

```sh
find . -name node_modules -type d -prune -exec rm -rf {} +
rm -f package-lock.json yarn.lock
corepack pnpm install
```

## Contributing

Issues and pull requests are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md) for the local setup, the checks to run and the commit style, and follow the [Code of Conduct](CODE_OF_CONDUCT.md) in every project space.

Thank you to everyone who has contributed to Facilitu:

[![Contributors](https://contrib.rocks/image?repo=jonasbpa/facilitu&max=100)](https://github.com/jonasbpa/facilitu/graphs/contributors)

Not ready to contribute code? Star the repo and share it with people who might use it.

## Security

Please report vulnerabilities privately through [GitHub Security Advisories](https://github.com/jonasbpa/facilitu/security/advisories/new), not in a public issue. See [SECURITY.md](SECURITY.md) for what to include.

## License

Facilitu is licensed under the [GNU Affero General Public License, version 3 or later](LICENSE).

## Support the project

[Sponsor Facilitu on GitHub Sponsors](https://github.com/sponsors/jonasbpa).
