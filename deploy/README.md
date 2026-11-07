# Deploy runbook

Facilitu runs on a shared Oracle Cloud ARM VM (Ubuntu 22.04, arm64) that already hosts another app behind the host nginx and Cloudflare. The decisions are in [ADR 0012](../docs/adr/0012-shared-host-nginx-and-ci-deploy.md), which supersedes the edge and deploy parts of ADR 0009.

```
Cloudflare (proxied, Full strict) ──443──▶ host nginx (facilitu.jonasbpa.dev)
  443 open to Cloudflare ranges only        ├─ /             → 127.0.0.1:8180  facilitu-web (static build)
  (host firewall, not managed here)         ├─ /api/         → 127.0.0.1:3100  facilitu-api
                                            └─ /socket.io/   → 127.0.0.1:3100  facilitu-api (WebSocket)
                                                               facilitu-worker, postgres, redis: not published
```

## Files

| Repository | Server | Purpose |
| --- | --- | --- |
| `deploy/Dockerfile` | — | Targets `api`, `worker`, `migrate`, `web`, built by CI for `linux/arm64`. |
| `deploy/compose.yml` | `/srv/facilitu/compose.yml` | The stack; copied by CI on every deploy. |
| `deploy/deploy.sh` | `/srv/facilitu/deploy.sh` | Promotes `:<sha>` to `:current`, keeps `:previous`, rolls out; copied by CI. |
| `deploy/env.production.example` | `/srv/facilitu/.env` | Settings and secrets (owner `deploy`, mode 600). Written by hand once. |
| `deploy/host/nginx/facilitu.conf` | `/etc/nginx/sites-available/facilitu.conf` | Site, enabled by a `sites-enabled` symlink. Installed by hand. |
| `deploy/host/nginx/facilitu-proxy.conf` | `/etc/nginx/snippets/facilitu-proxy.conf` | Proxy headers. Installed by hand. |
| `deploy/host/nginx/facilitu-security-headers.conf` | `/etc/nginx/snippets/facilitu-security-headers.conf` | HSTS, CSP and other headers. Installed by hand. |
| — | `/etc/ssl/facilitu/origin.{pem,key}` | Cloudflare Origin CA certificate for `facilitu.jonasbpa.dev`. |

The host already provides, and Facilitu relies on: the Cloudflare-only firewall on 443, `/etc/nginx/conf.d/cloudflare-realip.conf` (real client IP from `CF-Connecting-IP`, `server_tokens off`), and the 444 catch-all `default_server`. Do not add a second `real_ip_header`, `server_tokens` or `default_server`: `nginx -t` would fail.

## Pipeline

Push to `main` runs `.github/workflows/deploy.yml`:

1. The reusable CI workflow (format, workspace guard, lint, type-check, tests, build).
2. On an `ubuntu-24.04-arm` runner: build `facilitu-{api,worker,migrate,web}:<sha>` for `linux/arm64`, export each as a tarball, stream it with `gzip -c … | ssh prod 'gunzip | docker load'`, copy `compose.yml` and `deploy.sh` to `/srv/facilitu/`.
3. `ssh prod 'bash /srv/facilitu/deploy.sh <sha>'`: retag, then `docker compose up -d --remove-orphans --wait`, which starts PostgreSQL and Redis, runs `migrate` (a failed migration stops the rollout), and waits for the api, worker and web healthchecks.

The deploy job runs only when the repository variable `DEPLOY_ENABLED` is `true`, so CI stays green until the server is ready.

## One-time setup: server

As an admin user on the VM (the `deploy` user and Docker already exist for the other app):

```sh
sudo install -d -o deploy -g deploy -m 750 /srv/facilitu

# Settings and secrets: copy the template, then fill POSTGRES_PASSWORD (URL-safe:
# `openssl rand -hex 32`) and check APP_ORIGIN.
sudo -u deploy install -m 600 /dev/null /srv/facilitu/.env
sudo -u deploy editor /srv/facilitu/.env

# Origin CA certificate (created in Cloudflare for facilitu.jonasbpa.dev).
sudo install -d -m 755 /etc/ssl/facilitu
sudo install -m 644 origin.pem /etc/ssl/facilitu/origin.pem
sudo install -m 600 origin.key /etc/ssl/facilitu/origin.key   # root-only; nginx reads it as root
```

nginx site and snippets, from a checkout on your machine:

```sh
scp deploy/host/nginx/facilitu.conf deploy/host/nginx/facilitu-proxy.conf \
    deploy/host/nginx/facilitu-security-headers.conf prod:/tmp/
ssh prod 'sudo install -m 644 /tmp/facilitu.conf /etc/nginx/sites-available/facilitu.conf \
  && sudo install -m 644 /tmp/facilitu-proxy.conf /etc/nginx/snippets/facilitu-proxy.conf \
  && sudo install -m 644 /tmp/facilitu-security-headers.conf /etc/nginx/snippets/facilitu-security-headers.conf \
  && sudo ln -sfn /etc/nginx/sites-available/facilitu.conf /etc/nginx/sites-enabled/facilitu.conf \
  && sudo nginx -t && sudo systemctl reload nginx'
```

Repeat the copy, `install`, `nginx -t` and reload whenever a file under `deploy/host/nginx/` changes; CI does not deploy them. Until the first rollout, nginx answers 502 for the site, which is expected.

Cloudflare (handled by the lead): proxied DNS record for `facilitu`, SSL/TLS mode Full (strict), and the Origin CA certificate above. Turn off features that inject scripts (Rocket Loader, Email Address Obfuscation, automatic Web Analytics): the CSP only allows the app's own scripts.

### Secrets added in Phases 2 and 3

`/srv/facilitu/.env` also needs (template: `deploy/env.production.example`):

- `AUTH_SECRET`: required, `openssl rand -hex 32`. Changing it signs everyone out within 15 minutes.
- `SIGNUP_MODE`: `invite` (default). The first person to sign up creates the household; everyone else needs an invite link.
- `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET`: the Pluggy application (dashboard, Applications). Without them, connections show "not configured" and nothing syncs.
- `PLUGGY_WEBHOOK_SECRET`: `openssl rand -hex 32`. Without it, `/api/webhooks/pluggy` answers 404 and connections only sync in the daily reconcile.

Register the webhook once with the Pluggy API (`POST https://api.pluggy.ai/webhooks` with the API key): `url` `https://facilitu.jonasbpa.dev/api/webhooks/pluggy`, `event` `all`, and `headers` `{ "x-facilitu-webhook-secret": "<PLUGGY_WEBHOOK_SECRET>" }`. The Pluggy source IP (52.67.145.81) can also be enforced with a Cloudflare WAF rule on that path.

### Email (Resend)

Email stays log-only (`MAIL_TRANSPORT=log`) until Resend is set up; invites can always be shared through the link the settings page shows. To send for real:

1. In Resend, add the domain `facilitu.jonasbpa.dev` (or `jonasbpa.dev`) and create the DNS records it lists on Cloudflare (SPF, DKIM, and optionally DMARC), all DNS-only.
2. Create an API key with sending access only.
3. In `/srv/facilitu/.env`: `MAIL_TRANSPORT=resend`, `RESEND_API_KEY=<key>`, and `MAIL_FROM` on the verified domain.
4. Run `deploy.sh` again (or wait for the next deploy). The api and the worker refuse to start with `resend` and no key.

### AI assistant

Set `AI_KEY_SECRET` once in `/srv/facilitu/.env` (`openssl rand -hex 32`), then recreate the api and the worker. It seals the LLM keys households save in Configurações ([ADR 0013](../docs/adr/0013-household-llm-keys.md)); nothing else is configured on the server. Without it the assistant shows as unavailable. Changing it makes saved keys unreadable, so households enter them again.

### Web push

Alerts reach browsers and the site installed on an iPhone once `/srv/facilitu/.env` has `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` (`node scripts/generate-vapid-keys.mjs`), and the api and the worker are recreated. Without them the option stays hidden. Changing them stops delivery until each browser turns alerts on again ([ADR 0016](../docs/adr/0016-installable-web-and-web-push.md)).

The api sends account emails (verification, password reset, invites); the worker sends alert digests and the monthly summary on the 1st at 08:00 (America/Sao_Paulo), with links to `APP_ORIGIN`.

## One-time setup: GitHub

Repository settings → Secrets and variables → Actions:

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `DEPLOY_SSH_KEY` | Private key of a key pair whose public key is in `~deploy/.ssh/authorized_keys` on the VM (a dedicated key for this repository is best). |
| Secret | `DEPLOY_KNOWN_HOSTS` | Output of `ssh-keyscan -t ed25519 <host>` for the VM, checked against the host key. |
| Secret | `DEPLOY_HOST` | The VM's address (never committed). |
| Variable | `DEPLOY_ENABLED` | `true` once the server setup above is done. |

## First deploy

After the setup above, push to `main` or run the Deploy workflow by hand (Actions → Deploy → Run workflow). Then:

```sh
ssh prod 'cd /srv/facilitu && docker compose ps'
curl -fsS https://facilitu.jonasbpa.dev/api/health
curl -fsS https://facilitu.jonasbpa.dev/api/health/ready
```

## Rollback

```sh
ssh prod 'bash /srv/facilitu/deploy.sh --rollback'
```

It swaps `:current` and `:previous` for all four images and rolls out again. Migrations are not reverted, so write them to be backwards compatible with the previous release.

## Operations

- Logs: `docker compose logs -f api worker web` in `/srv/facilitu` (JSON lines, rotated at 10 MB × 5). `LOG_LEVEL=debug` adds one access line per request with the client IP; use it only while diagnosing.
- Health: all containers have healthchecks; the worker's is healthy while its heartbeat job keeps being processed.
- Backups are deliberately deferred (PLAN §9). The `postgres-data` volume is the state to back up when this is revisited.
