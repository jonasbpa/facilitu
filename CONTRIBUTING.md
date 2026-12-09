# Contributing to Facilitu

Everyone taking part in the project follows the [Code of Conduct](CODE_OF_CONDUCT.md). Use [GitHub Discussions Q&A](https://github.com/jonasbpa/facilitu/discussions/categories/q-a) for help and [Ideas](https://github.com/jonasbpa/facilitu/discussions/categories/ideas) to propose changes. Use [Issues](https://github.com/jonasbpa/facilitu/issues) for bugs and accepted work.

## Local setup

Use Node.js 24, Docker with Compose v2, and the pnpm version pinned in `package.json` through Corepack. The workspace guard rejects npm and Yarn installs.

```sh
corepack pnpm install
cp apps/api/.env.example apps/api/.env
cp apps/worker/.env.example apps/worker/.env
cp packages/db/.env.example packages/db/.env
docker compose up -d
corepack pnpm db:migrate
corepack pnpm dev
```

Open <http://localhost:5173>. Vite proxies `/api` and `/socket.io` to the API. Verification, password reset and invite emails are available in Mailpit at <http://localhost:8025>.

Before creating the first account, set `BOOTSTRAP_TOKEN` in `apps/api/.env` to a value generated with `openssl rand -hex 32`. Restart the API if it is already running and enter the value in **Código de configuração** on the signup page.

For port conflicts, set `FACILITU_POSTGRES_PORT`, `FACILITU_REDIS_PORT` and `FACILITU_MAILPIT_PORT` for Compose and update the matching development URLs. To move the API off port 3000, set `PORT` in `apps/api/.env` and `API_PROXY_TARGET` for Vite.

## Checks

Run these from the repository root before opening a pull request. You can prefix `pnpm` commands with `corepack`.

```sh
pnpm generate
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

For PostgreSQL and Redis tests, set `TEST_DATABASE_URL` and `TEST_REDIS_URL` in gitignored `.env.test` files in `apps/api`, `apps/worker`, and `packages/db`. Use disposable services. Tests truncate tables and flush the test Redis database. The database and worker tests append their own suffix to the database name.

```dotenv
TEST_DATABASE_URL=postgresql://facilitu:facilitu@127.0.0.1:5432/facilitu_test
TEST_REDIS_URL=redis://127.0.0.1:6379/15
```

Use `pnpm --filter @facilitu/api test` to run one package. `pnpm check:workspace` runs the workspace guard, and `pnpm db:deploy` and `pnpm db:studio` run Prisma migration deployment and Studio, respectively.

## Pull requests

- Keep commits atomic and use [Conventional Commits](https://www.conventionalcommits.org/). Releases follow these commits. `feat` bumps the minor version, `fix` the patch, and before 1.0 a breaking change bumps the minor version. [Release process](docs/releasing.md)
- Put UI, email and notification text in the pt-BR catalogs in `packages/i18n`. APIs return translatable error codes.
- Use synthetic data in fixtures and reproduction steps. Keep financial records and credentials out of issues and pull requests.
- Describe what changed and how you tested it. See the [architecture and repository layout](docs/architecture.md) for background.

Contributions are licensed under [AGPL-3.0-or-later](LICENSE). Report vulnerabilities through the [private reporting process](SECURITY.md).
