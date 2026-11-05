# 0012 — Shared host nginx edge and CI-built image deploys

- Status: Accepted
- Date: 2026-11-05
- Supersedes: the edge server (Caddy) and deploy (build on the VM) parts of [0009](0009-self-hosting-oracle-cloudflare.md)

## Context

ADR 0009 planned a Caddy container as the edge and images built on the VM from a git clone. The VM turned out to be shared: it already runs another of the user's apps, which established how that host works.

- Ubuntu 22.04 arm64 with the distribution's nginx 1.18 as the single public entry point; sites in `sites-available` with a `sites-enabled` symlink, snippets in `/etc/nginx/snippets/`.
- A systemd timer keeps an iptables chain that admits TCP/443 from Cloudflare's ranges only, and regenerates `/etc/nginx/conf.d/cloudflare-realip.conf` (`set_real_ip_from`, `real_ip_header CF-Connecting-IP`, `server_tokens off`) at http level.
- A catch-all `default_server` answers unknown hostnames with 444.
- Cloudflare proxies every site with SSL "Full (strict)" and Origin CA certificates in `/etc/ssl/<app>/origin.{pem,key}`.
- Loopback ports 3000, 3001, 8080 and 9000 are taken.
- Deploys are built by GitHub Actions on a native arm64 runner, streamed over SSH with `docker load` (no registry, no repository clone, no registry credentials on the server), and rolled out by a `deploy.sh <sha>` that retags `:current` and keeps `:previous` for rollback.

A second edge (Caddy) would need 443 for itself, and duplicating the real-IP config or the firewall would break `nginx -t` or fight the existing timer.

## Decision

- **Edge: the host nginx.** Facilitoo ships `deploy/host/nginx/facilitoo.conf` (server block for `facilitoo.jonasbpa.dev`, `listen 443 ssl http2`, no `default_server`, TLS 1.2/1.3, Origin CA certificate at `/etc/ssl/facilitoo/origin.{pem,key}`) and two snippets: `facilitoo-proxy.conf` (overwrites `X-Forwarded-For` with `$remote_addr`, `X-Forwarded-Proto https`, keep-alive) and `facilitoo-security-headers.conf` (HSTS, CSP and the other headers, included in every location so `add_header` inheritance cannot drop them). They are installed by hand; CI never touches nginx.
- **Real IP and firewall are the host's.** Facilitoo ships no realip config and no firewall script.
- **Routing stays one hostname** (ADR 0009): `/` to the web container on `127.0.0.1:8180`, `/api/` and `/socket.io/` to the API on `127.0.0.1:3100`.
- **Web is a container too**: a small unprivileged nginx image serves the static build with SPA fallback, immutable `/assets/` and `no-cache` HTML, so a deploy or rollback is only image tags.
- **Trust proxy: one hop.** Through the Docker port publish the API sees the bridge gateway, not loopback. nginx overwrites `X-Forwarded-For` with the single client address and the port is published on loopback only, so the API trusts exactly one hop (`TRUST_PROXY=1`).
- **Authenticated Origin Pulls: off.** 443 is already limited to Cloudflare's ranges by the host firewall, and the zone-level origin-pull certificate is the same for every Cloudflare customer, so requiring it proves only "some Cloudflare zone", which the IP filter already guarantees. A per-zone custom certificate would add real value and can be revisited if 443 ever opens to non-Cloudflare traffic.
- **Deploy pipeline as on that host:** `ci.yml` is reusable; `deploy.yml` (push to `main`) calls it, builds `facilitoo-{api,worker,migrate,web}` for `linux/arm64` on `ubuntu-24.04-arm` with a shared gha cache, ships them with `gzip | ssh 'gunzip | docker load'`, copies `compose.yml` and `deploy.sh` to `/srv/facilitoo/`, and runs `deploy.sh <sha>`. Compose runs `migrate` as a `service_completed_successfully` dependency of the API. The job is gated by the `DEPLOY_ENABLED` repository variable.
- **One `/srv/facilitoo/.env`** (template `deploy/env.production.example`) feeds compose interpolation; each service gets only the variables it needs.

## Consequences

- No extra public port, no duplicated Cloudflare logic, and the same operational habits for both apps on the host.
- nginx changes are manual (copy, `install`, `nginx -t`, reload); the runbook lists the commands.
- Facilitoo depends on the host's Cloudflare sync timer for both the firewall and the real client IP; if that timer is removed, both must come back (see ADR 0009's original options).
- The server keeps two image generations per service; rollback is `deploy.sh --rollback`. Migrations are not rolled back.
- Runbook: [deploy/README.md](../../deploy/README.md).
