# Facilitu

**Open-source, self-hosted household finance for Brazilian families.** Track spending, credit card bills and budgets together, with optional Open Finance sync through Pluggy.

[Português (Brasil)](README.pt-BR.md) · The app is in Brazilian Portuguese (pt-BR).

[![Latest release](https://img.shields.io/github/v/release/jonasbpa/facilitu)](https://github.com/jonasbpa/facilitu/releases/latest)
[![AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)
[![PR CI](https://github.com/jonasbpa/facilitu/actions/workflows/ci.yml/badge.svg?event=pull_request)](https://github.com/jonasbpa/facilitu/actions/workflows/ci.yml?query=event%3Apull_request)
[![CodeQL](https://github.com/jonasbpa/facilitu/actions/workflows/github-code-scanning/codeql/badge.svg?branch=main)](https://github.com/jonasbpa/facilitu/actions/workflows/github-code-scanning/codeql)

[Install on Ubuntu](#install-on-an-ubuntu-server) · [Install with Docker Compose](#self-host-with-docker-compose) · [Android](#android-and-installable-web-app) · [Get help](https://github.com/jonasbpa/facilitu/discussions/categories/q-a) · [Contribute](CONTRIBUTING.md)

![Household overview in pt-BR showing income, spending by category and monthly trends in Brazilian reais](docs/screenshots/overview.webp)

All screenshots use a fictional household and fictional amounts.

<details>
<summary>See a card bill and cash-flow forecast</summary>

![Open credit card bill showing its total, categorized purchases, active installments and projected bills in reais](docs/screenshots/card-bills.webp)

![90-day cash-flow forecast with a projected balance chart, upcoming bills and recurring income and expenses](docs/screenshots/planning.webp)

</details>

## Install on an Ubuntu server

Use this path for a server that will run only Facilitu. The installer needs Ubuntu 24.04 (amd64 or arm64) and a domain name that points to the server. It installs Docker, sets up HTTPS with Caddy, configures the firewall and generates the secrets on the server. If you have never run a server, follow the [step-by-step guide in Portuguese](docs/friend-setup.md), which starts with creating one.

```sh
curl -fL https://github.com/jonasbpa/facilitu/archive/refs/tags/v0.3.0.tar.gz | tar xz
cd facilitu-0.3.0
sudo bash deploy/self-host/install.sh app.example.com 0.3.0 203.0.113.7/32 America/Sao_Paulo
```

Replace the four values: your hostname, the [release](https://github.com/jonasbpa/facilitu/releases/latest) without the `v`, the IPv4 address you administer the server from followed by `/32`, and your time zone. After the install, the server accepts SSH only from that address.

Show the setup code with `sudo cat /var/lib/facilitu/bootstrap-token`. Open your HTTPS URL, choose **Criar conta**, and enter it in **Código de configuração**. Then run `sudo facilitu-host finish-setup` to delete the code. [Installer details](SELF_HOSTING.md#ubuntu-installer-and-instance-settings)

v0.3.0 is the first release with the installer and its updater. They were tested on a disposable Ubuntu 24.04 amd64 system. A real Oracle Cloud ARM64 server and an update between two published releases have not been tested yet.

## Self-host with Docker Compose

Use this path to run Facilitu next to other services or behind your own proxy. You need a Linux host (amd64 or arm64), Docker Engine with Compose v2 (including `--wait`), and a hostname with an HTTPS reverse proxy. Use Git to clone the release or download its source archive. Compose supplies PostgreSQL and Redis. You can start with manual accounts and OFX or CSV imports.

Choose a [release](https://github.com/jonasbpa/facilitu/releases/latest) and start from its matching tag. This example uses v0.3.0.

```sh
git clone --depth 1 --branch v0.3.0 https://github.com/jonasbpa/facilitu.git
cd facilitu
cp .env.example .env
chmod 600 .env
```

Set `APP_ORIGIN` to your HTTPS origin and `FACILITU_VERSION=0.3.0` in `.env`. Generate separate `POSTGRES_PASSWORD`, `AUTH_SECRET`, `BOOTSTRAP_TOKEN` and `INSTANCE_CONFIG_KEY` values with `openssl rand -hex 32`. Follow the [HTTPS setup](SELF_HOSTING.md#serve-https) for the API and web ports.

```sh
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml pull
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml up -d --wait api worker web
```

Compose pulls the four [GHCR images](SELF_HOSTING.md#run-a-released-version) and runs database migrations. Open your HTTPS URL, choose **Criar conta**, and enter the bootstrap token in **Código de configuração**. Then remove the token and recreate the API. Signups after the first household require an invitation by default.

[Self-hosting guide](SELF_HOSTING.md) · [Build images from source](SELF_HOSTING.md#build-from-your-checkout) · [Back up and upgrade](SELF_HOSTING.md#backup-restore-and-upgrade)

## Run your instance

- **Instance owner.** The account created with the setup code owns the instance, whatever its role in a household. Only this person sees **Configurações → Instância**, which stores the Pluggy and Resend credentials and shows the version, last sync, last verified backup, free space and operation history. An instance created before v0.3.0 [assigns its owner once](SELF_HOSTING.md#ubuntu-installer-and-instance-settings) on the server.
- **Encrypted backups.** An optional service writes daily [age](https://age-encryption.org)-encrypted database archives to Cloudflare R2, another S3-compatible bucket or a local directory. It is off until you configure it. The server cannot open its own archives, so losing your key makes them unreadable. [Set up backups](SELF_HOSTING.md#backups)
- **Automatic updates.** Servers set up with the Ubuntu installer install new releases at 03:00, three days after publication. You can change the time, turn this off or update on demand. Each update checks where the release came from, writes a backup and migrates a copy of the data, and the site closes while it runs. If a step fails, the previous version starts again with its data. If that also fails, the site stays closed until you [recover it on the server](SELF_HOSTING.md#if-recovery-fails). Updates do not run without configured backups. Docker Compose installs [upgrade by hand](SELF_HOSTING.md#upgrade). [How updates work](SELF_HOSTING.md#updates)
- **Support access.** On servers set up with the installer, you can give a helper a one-hour SSH account without administrator rights. It is enough to look at the system, not to repair it. Anyone you give full administrator access can read all your data. [Support access](SELF_HOSTING.md#support-access)

## Features

- **Accounts and transactions** with manual entries, OFX/CSV imports, filtered CSV/XLSX transaction exports, splits, notes and bulk edits. Categorization uses household rules, merchant memory and Pluggy categories. Transfer matching helps keep card payments from counting as spending twice.
- **Credit cards** with open and closed bills, installment tracking, estimated future bills and the best purchase day when cycle dates are available. Facilitu derives bills from transactions and uses provider bill data where available. A past-due bill without clear evidence of payment is marked as unconfirmed.
- **Household planning** with budgets, goals, an emergency fund suggestion, recurring entries, cash-flow forecasts and net worth history. Dashboards and monthly reports summarize spending. Alerts flag possible duplicate charges, price increases, fees, budgets near their limit, bills due and expiring consents. The IRPF view organizes relevant expenses for review.
- **Optional Open Finance** via your own Pluggy development application and Meu Pluggy account. The first sync requests up to 365 days, subject to provider data availability. Facilitu then syncs incrementally, using daily reconciliation and optional webhooks.
- **Shared and private finances** with household roles, invites and spending attribution. Private accounts stay out of other members' views and totals. Use **Ocultar valores** to hide amounts.
- **Optional AI assistant** using your household's OpenAI, Anthropic or DeepSeek key. The assistant answers questions and proposes changes you can confirm. LLM fallback for categorization is a separate opt-in.

## Android and installable web app

Install the web app from your browser. It can send alerts to desktop browsers, Android and iPhone. On iPhone, this needs iOS 16.4 or later and only works after you add the app to the Home Screen and open it from there. Turn on alerts in **Configurações → Notificações** on each device, then send a test. The test confirms that the push service accepted the message, not that the device showed it. Delivery to physical phones has not been verified for v0.3.0. The Ubuntu installer creates the required VAPID key pair. With Docker Compose, [generate it yourself](SELF_HOSTING.md#web-push).

Sign in with email and password or a passkey. An authenticator app can provide a second step. Configure Google or GitHub on your server to offer those sign-in options.

There is also a native Android app, which you build yourself. iPhones use the web app. Build the APK with Expo EAS for your own server. Set up your Expo project, server host, package name and project ID, then run `pnpm dlx eas-cli build --platform android --profile preview` from `apps/mobile`. Android push uses Firebase. Verified Android App Links and passkeys require your signing certificate and a matching `assetlinks.json` on your server. Use the source web image build for those features. [Android build guide](apps/mobile/README.md)

## FAQ

**Can I start without Pluggy or an LLM?** Yes. Create manual accounts, enter transactions or import OFX/CSV files. Try the [fictional sample statement](docs/examples/sample-statement.csv) in a test account. Pluggy and LLM providers have their own terms and pricing.

**Which banks work, and how often do they update?** Bank coverage depends on Meu Pluggy. Its free personal-use route reads your own data, allows up to five connections and excludes commercial use. Meu Pluggy refreshes every 24 hours. You renew expired authorization through Pluggy. [Pluggy personal-use guide](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use) · [Setup and renewal](SELF_HOSTING.md#connect-banks-with-pluggy)

**Where is my data?** Your instance stores financial records in PostgreSQL on your server. Whoever administers the server can read them. Optional integrations contact their respective providers. [Data and privacy](SELF_HOSTING.md#data-and-privacy) · [Backup and restore](SELF_HOSTING.md#backup-restore-and-upgrade)

**Where can I get help?** Ask in [Discussions Q&A](https://github.com/jonasbpa/facilitu/discussions/categories/q-a). Describe your setup and use fictional data in examples.

## Community and contributing

- [Ask a question](https://github.com/jonasbpa/facilitu/discussions/categories/q-a) or [suggest an idea](https://github.com/jonasbpa/facilitu/discussions/categories/ideas).
- [Report a bug](https://github.com/jonasbpa/facilitu/issues/new/choose), browse [open work](https://github.com/jonasbpa/facilitu/issues), or start with the [contributor guide](CONTRIBUTING.md) and [Code of Conduct](CODE_OF_CONDUCT.md).
- [Architecture and repository layout](docs/architecture.md) · [Bank connectors](docs/connectors.md) · [Architecture decisions](docs/adr/) · [Design system](docs/design-system.md)
- [Releases](https://github.com/jonasbpa/facilitu/releases) · [Changelog](CHANGELOG.md)

Report vulnerabilities through the [private reporting process](SECURITY.md). Facilitu is licensed under [AGPL-3.0-or-later](LICENSE).
