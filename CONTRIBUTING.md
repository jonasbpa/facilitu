# Contributing to Facilitu

Everyone taking part in the project follows the [Code of Conduct](CODE_OF_CONDUCT.md).

Use Node.js 24 and the pnpm version pinned in `package.json`. Follow the [local setup](README.md#setup). Install through Corepack with `corepack pnpm install`.

Run these from the repository root before opening a pull request:

```sh
pnpm generate
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

For PostgreSQL and Redis tests, set `TEST_DATABASE_URL` and `TEST_REDIS_URL` in gitignored `.env.test` files in `apps/api`, `apps/worker`, and `packages/db`, as described in the README. Use disposable services. Tests truncate database tables and flush the test Redis database.

- Keep commits atomic and use [Conventional Commits](https://www.conventionalcommits.org/). Releases are versioned from them: `feat` bumps the minor version, `fix` the patch version, and before 1.0 a breaking change bumps the minor version. See [Releasing](docs/releasing.md) for how releases and images are published.
- Put UI, email, and notification text in the pt-BR catalogs in `packages/i18n`. APIs return translatable error codes.
- Use synthetic data in fixtures and reproduction steps. Keep financial records and credentials out of issues and pull requests.
- Describe what changed and how you tested it in the pull request.

Contributions are licensed under [AGPL-3.0-or-later](LICENSE). Report vulnerabilities through the [private reporting process](SECURITY.md).
