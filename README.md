# Facilitu

**Open-source, self-hosted household finance for Brazilian families.** Track spending, credit card bills and budgets together, with optional Open Finance sync through Pluggy.

[Português (Brasil)](README.pt-BR.md) · The app is in Brazilian Portuguese (pt-BR).

[![Latest release](https://img.shields.io/github/v/release/jonasbpa/facilitu)](https://github.com/jonasbpa/facilitu/releases/latest)
[![AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)
[![PR CI](https://github.com/jonasbpa/facilitu/actions/workflows/ci.yml/badge.svg?event=pull_request)](https://github.com/jonasbpa/facilitu/actions/workflows/ci.yml?query=event%3Apull_request)
[![CodeQL](https://github.com/jonasbpa/facilitu/actions/workflows/github-code-scanning/codeql/badge.svg?branch=main)](https://github.com/jonasbpa/facilitu/actions/workflows/github-code-scanning/codeql)

[Install with Docker Compose](#self-host-with-docker-compose) · [Android](#android-and-installable-web-app) · [Get help](https://github.com/jonasbpa/facilitu/discussions/categories/q-a) · [Contribute](CONTRIBUTING.md)

![Household overview in pt-BR showing income, spending by category and monthly trends in Brazilian reais](docs/screenshots/overview.webp)

All screenshots use a fictional household and fictional amounts.

<details>
<summary>See a card bill and cash-flow forecast</summary>

![Open credit card bill showing its total, categorized purchases, active installments and projected bills in reais](docs/screenshots/card-bills.webp)

![90-day cash-flow forecast with a projected balance chart, upcoming bills and recurring income and expenses](docs/screenshots/planning.webp)

</details>

## Self-host with Docker Compose

Use a Linux host (amd64 or arm64), Docker Engine with Compose v2 (including `--wait`), and a hostname with an HTTPS reverse proxy. Use Git to clone the release or download its source archive. Compose supplies PostgreSQL and Redis. You can start with manual accounts and OFX or CSV imports.

Choose a [release](https://github.com/jonasbpa/facilitu/releases/latest) and start from its matching tag. This example uses v0.1.1.

```sh
git clone --depth 1 --branch v0.1.1 https://github.com/jonasbpa/facilitu.git
cd facilitu
cp .env.example .env
chmod 600 .env
```

Set `APP_ORIGIN` to your HTTPS origin and `FACILITU_VERSION=0.1.1` in `.env`. Generate separate `POSTGRES_PASSWORD`, `AUTH_SECRET` and `BOOTSTRAP_TOKEN` values with `openssl rand -hex 32`. Follow the [HTTPS setup](SELF_HOSTING.md#serve-https) for the API and web ports.

```sh
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml pull
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml up -d --wait api worker web
```

Compose pulls the four [GHCR images](SELF_HOSTING.md#run-a-released-version) and runs database migrations. Open your HTTPS URL, choose **Criar conta**, and enter the bootstrap token in **Código de configuração**. Then remove the token and recreate the API. Signups after the first household require an invitation by default.

An optional backup service writes daily age-encrypted database archives to Cloudflare R2, any S3-compatible bucket or a local directory. [Encrypted backups](SELF_HOSTING.md#backups)

[Self-hosting guide](SELF_HOSTING.md) · [Build images from source](SELF_HOSTING.md#build-from-your-checkout) · [Back up and upgrade](SELF_HOSTING.md#backup-restore-and-upgrade)

## Features

- **Accounts and transactions** with manual entries, OFX/CSV imports, filtered CSV/XLSX transaction exports, splits, notes and bulk edits. Categorization uses household rules, merchant memory and Pluggy categories. Transfer matching helps keep card payments from counting as spending twice.
- **Credit cards** with open and closed bills, installment tracking, estimated future bills and the best purchase day when cycle dates are available. Facilitu derives bills from transactions and uses provider bill data where available.
- **Household planning** with budgets, goals, an emergency fund suggestion, recurring entries, cash-flow forecasts and net worth history. Dashboards and monthly reports summarize spending. Alerts flag possible duplicate charges, price increases, fees, approaching limits, bills due and expiring consents. The IRPF view organizes relevant expenses for review.
- **Optional Open Finance** via your own Pluggy development application and Meu Pluggy account. The first sync requests up to 365 days, subject to provider data availability. Facilitu then syncs incrementally, using daily reconciliation and optional webhooks.
- **Shared and private finances** with household roles, invites and spending attribution. Private accounts stay out of other members' views and totals. Use **Ocultar valores** to hide amounts.
- **Optional AI assistant** using your household's OpenAI, Anthropic or DeepSeek key. The assistant answers questions and proposes changes you can confirm. LLM fallback for categorization is a separate opt-in.

## Android and installable web app

Install the web app from your browser. Web Push requires a VAPID key pair. Sign in with email and password or a passkey. An authenticator app can provide a second step. Configure Google or GitHub on your server to offer those sign-in options.

Build the Android APK with Expo EAS for your own server. Set up your Expo project, server host, package name and project ID, then run `pnpm dlx eas-cli build --platform android --profile preview` from `apps/mobile`. Android push uses Firebase. Verified Android App Links and passkeys require your signing certificate and a matching `assetlinks.json` on your server. Use the source web image build for those features. [Android build guide](apps/mobile/README.md) · [Web Push setup](SELF_HOSTING.md#web-push)

## FAQ

**Can I start without Pluggy or an LLM?** Yes. Create manual accounts, enter transactions or import OFX/CSV files. Try the [fictional sample statement](docs/examples/sample-statement.csv) in a test account. Pluggy and LLM providers have their own terms and pricing.

**Which banks work, and how often do they update?** Bank coverage depends on Meu Pluggy. Its free personal-use route reads your own data, allows up to five connections and excludes commercial use. Meu Pluggy refreshes every 24 hours. You renew expired authorization through Pluggy. [Pluggy personal-use guide](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use) · [Setup and renewal](SELF_HOSTING.md#connect-banks-with-pluggy)

**Where is my data?** Your instance stores financial records in PostgreSQL. Optional integrations contact their respective providers. [Data and privacy](SELF_HOSTING.md#data-and-privacy) · [Backup and restore](SELF_HOSTING.md#backup-restore-and-upgrade)

**Where can I get help?** Ask in [Discussions Q&A](https://github.com/jonasbpa/facilitu/discussions/categories/q-a). Describe your setup and use fictional data in examples.

## Community and contributing

- [Ask a question](https://github.com/jonasbpa/facilitu/discussions/categories/q-a) or [suggest an idea](https://github.com/jonasbpa/facilitu/discussions/categories/ideas).
- [Report a bug](https://github.com/jonasbpa/facilitu/issues/new/choose), browse [open work](https://github.com/jonasbpa/facilitu/issues), or start with the [contributor guide](CONTRIBUTING.md) and [Code of Conduct](CODE_OF_CONDUCT.md).
- [Architecture and repository layout](docs/architecture.md) · [Bank connectors](docs/connectors.md) · [Architecture decisions](docs/adr/) · [Design system](docs/design-system.md)
- [Releases](https://github.com/jonasbpa/facilitu/releases) · [Changelog](CHANGELOG.md)

Report vulnerabilities through the [private reporting process](SECURITY.md). Facilitu is licensed under [AGPL-3.0-or-later](LICENSE).
