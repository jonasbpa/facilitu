# Deploy runbook

Facilitoo runs on a shared Oracle Cloud ARM VM (Ubuntu 22.04, arm64) that already hosts another app behind the host nginx and Cloudflare. The decisions are in [ADR 0012](../docs/adr/0012-shared-host-nginx-and-ci-deploy.md), which supersedes the edge and deploy parts of ADR 0009.

```
Cloudflare (proxied, Full strict) ──443──▶ host nginx (facilitoo.jonasbpa.dev)
  443 open to Cloudflare ranges only        ├─ /             → 127.0.0.1:8180  facilitoo-web (static build)
  (host firewall, not managed here)         ├─ /api/         → 127.0.0.1:3100  facilitoo-api
                                            └─ /socket.io/   → 127.0.0.1:3100  facilitoo-api (WebSocket)
                                                               facilitoo-worker, postgres, redis: not published
```

## Files

| Repository | Server | Purpose |
| --- | --- | --- |
| `deploy/Dockerfile` | — | Targets `api`, `worker`, `migrate`, `web`, built by CI for `linux/arm64`. |
| `deploy/compose.yml` | `/srv/facilitoo/compose.yml` | The stack; copied by CI on every deploy. |
| `deploy/deploy.sh` | `/srv/facilitoo/deploy.sh` | Promotes `:<sha>` to `:current`, keeps `:previous`, rolls out; copied by CI. |
| `deploy/env.production.example` | `/srv/facilitoo/.env` | Settings and secrets (owner `deploy`, mode 600). Written by hand once. |
| `deploy/host/nginx/facilitoo.conf` | `/etc/nginx/sites-available/facilitoo.conf` | Site, enabled by a `sites-enabled` symlink. Installed by hand. |
| `deploy/host/nginx/facilitoo-proxy.conf` | `/etc/nginx/snippets/facilitoo-proxy.conf` | Proxy headers. Installed by hand. |
| `deploy/host/nginx/facilitoo-security-headers.conf` | `/etc/nginx/snippets/facilitoo-security-headers.conf` | HSTS, CSP and other headers. Installed by hand. |
| — | `/etc/ssl/facilitoo/origin.{pem,key}` | Cloudflare Origin CA certificate for `facilitoo.jonasbpa.dev`. |

The host already provides, and Facilitoo relies on: the Cloudflare-only firewall on 443, `/etc/nginx/conf.d/cloudflare-realip.conf` (real client IP from `CF-Connecting-IP`, `server_tokens off`), and the 444 catch-all `default_server`. Do not add a second `real_ip_header`, `server_tokens` or `default_server`: `nginx -t` would fail.

## Pipeline

Push to `main` runs `.github/workflows/deploy.yml`:

1. The reusable CI workflow (format, workspace guard, lint, type-check, tests, build).
2. On an `ubuntu-24.04-arm` runner: build `facilitoo-{api,worker,migrate,web}:<sha>` for `linux/arm64`, export each as a tarball, stream it with `gzip -c … | ssh prod 'gunzip | docker load'`, copy `compose.yml` and `deploy.sh` to `/srv/facilitoo/`.
3. `ssh prod 'bash /srv/facilitoo/deploy.sh <sha>'`: retag, then `docker compose up -d --remove-orphans --wait`, which starts PostgreSQL and Redis, runs `migrate` (a failed migration stops the rollout), and waits for the api, worker and web healthchecks.

The deploy job runs only when the repository variable `DEPLOY_ENABLED` is `true`, so CI stays green until the server is ready.

## One-time setup: server

As an admin user on the VM (the `deploy` user and Docker already exist for the other app):

```sh
sudo install -d -o deploy -g deploy -m 750 /srv/facilitoo

# Settings and secrets: copy the template, then fill POSTGRES_PASSWORD (URL-safe:
# `openssl rand -hex 32`) and check APP_ORIGIN.
sudo -u deploy install -m 600 /dev/null /srv/facilitoo/.env
sudo -u deploy editor /srv/facilitoo/.env

# Origin CA certificate (created in Cloudflare for facilitoo.jonasbpa.dev).
sudo install -d -m 755 /etc/ssl/facilitoo
sudo install -m 644 origin.pem /etc/ssl/facilitoo/origin.pem
sudo install -m 600 origin.key /etc/ssl/facilitoo/origin.key   # root-only; nginx reads it as root
```

nginx site and snippets, from a checkout on your machine:

```sh
scp deploy/host/nginx/facilitoo.conf deploy/host/nginx/facilitoo-proxy.conf \
    deploy/host/nginx/facilitoo-security-headers.conf prod:/tmp/
ssh prod 'sudo install -m 644 /tmp/facilitoo.conf /etc/nginx/sites-available/facilitoo.conf \
  && sudo install -m 644 /tmp/facilitoo-proxy.conf /etc/nginx/snippets/facilitoo-proxy.conf \
  && sudo install -m 644 /tmp/facilitoo-security-headers.conf /etc/nginx/snippets/facilitoo-security-headers.conf \
  && sudo ln -sfn /etc/nginx/sites-available/facilitoo.conf /etc/nginx/sites-enabled/facilitoo.conf \
  && sudo nginx -t && sudo systemctl reload nginx'
```

Repeat the copy, `install`, `nginx -t` and reload whenever a file under `deploy/host/nginx/` changes; CI does not deploy them. Until the first rollout, nginx answers 502 for the site, which is expected.

Cloudflare (handled by the lead): proxied DNS record for `facilitoo`, SSL/TLS mode Full (strict), and the Origin CA certificate above. Turn off features that inject scripts (Rocket Loader, Email Address Obfuscation, automatic Web Analytics): the CSP only allows the app's own scripts.

### Secrets added in Phases 2 and 3

`/srv/facilitoo/.env` also needs (template: `deploy/env.production.example`):

- `AUTH_SECRET`: required, `openssl rand -hex 32`. Changing it signs everyone out within 15 minutes.
- `SIGNUP_MODE`: `invite` (default). The first person to sign up creates the household; everyone else needs an invite link.
- `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET`: the Pluggy application (dashboard, Applications). Without them, connections show "not configured" and nothing syncs.
- `PLUGGY_WEBHOOK_SECRET`: `openssl rand -hex 32`. Without it, `/api/webhooks/pluggy` answers 404 and connections only sync in the daily reconcile.

Register the webhook once with the Pluggy API (`POST https://api.pluggy.ai/webhooks` with the API key): `url` `https://facilitoo.jonasbpa.dev/api/webhooks/pluggy`, `event` `all`, and `headers` `{ "x-facilitoo-webhook-secret": "<PLUGGY_WEBHOOK_SECRET>" }`. The Pluggy source IP (52.67.145.81) can also be enforced with a Cloudflare WAF rule on that path.

Email is log-only in production until a provider is chosen: invites are shared through the link the settings page shows, and password resets are not delivered yet.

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
ssh prod 'cd /srv/facilitoo && docker compose ps'
curl -fsS https://facilitoo.jonasbpa.dev/api/health
curl -fsS https://facilitoo.jonasbpa.dev/api/health/ready
```

## Rollback

```sh
ssh prod 'bash /srv/facilitoo/deploy.sh --rollback'
```

It swaps `:current` and `:previous` for all four images and rolls out again. Migrations are not reverted, so write them to be backwards compatible with the previous release.

## Operations

- Logs: `docker compose logs -f api worker web` in `/srv/facilitoo` (JSON lines, rotated at 10 MB × 5). `LOG_LEVEL=debug` adds one access line per request with the client IP; use it only while diagnosing.
- Health: all containers have healthchecks; the worker's is healthy while its heartbeat job keeps being processed.
- Backups are deliberately deferred (PLAN §9). The `postgres-data` volume is the state to back up when this is revisited.
