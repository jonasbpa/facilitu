# 0009 — Self-hosting on an Oracle ARM VM behind Cloudflare

- Status: Accepted. Edge server (Caddy) and deploy (images built on the VM) superseded by [0012](0012-shared-host-nginx-and-ci-deploy.md).
- Date: 2026-11-05 (ingress and routing accepted in Phase 1, replacing the earlier Cloudflare Tunnel proposal)

## Context

An Oracle Cloud Always Free ARM VM (Ampere A1) in the Vinhedo region, on a pay-as-you-go account, is already available. The domain is `facilitoo.jonasbpa.dev`, managed on Cloudflare. Pluggy webhooks need a public HTTPS endpoint, and the app uses WebSockets.

Two ingress options were considered:

| Option | For | Against |
| --- | --- | --- |
| Cloudflare Tunnel (`cloudflared`) | No inbound port on the VM | Another long-running container and Cloudflare account dependency in the data path; the origin can no longer be reached or debugged without the tunnel |
| Proxied DNS + Origin CA certificate | Plain HTTPS origin, standard tooling (Caddy), works the same if the proxy is ever turned off | Port 443 must be opened, and limited to Cloudflare's IP ranges |

## Decision

- Run everything on the VM with Docker Compose: Caddy (serving the web build), api, worker, PostgreSQL and Redis. Images are built natively on the VM (`linux/arm64`, no QEMU).
- **Ingress: Cloudflare proxied DNS** (orange cloud) with SSL/TLS mode **Full (strict)**. Caddy terminates TLS with a **Cloudflare Origin CA certificate** mounted from a gitignored path; no ACME.
- **Port 443 is open only to Cloudflare's IP ranges**, in the OCI security list and in the host firewall (Docker's `DOCKER-USER` chain). Port 80 is not published. Caddy trusts `CF-Connecting-IP` only from Cloudflare's ranges.
- Optional hardening: Cloudflare Authenticated Origin Pulls (mTLS), prepared in the Caddyfile.
- **One hostname with path routing** (`/`, `/api`, `/socket.io`, `/api/webhooks/pluggy`): everything is same-origin (no CORS, simple cookies), and Cloudflare Universal SSL does not cover a second subdomain level such as `api.facilitoo.jonasbpa.dev`.
- Backups are deferred by decision.

## Consequences

- Near-zero hosting cost and data stored in Brazil.
- Cloudflare's IP ranges must be refreshed occasionally in three places (OCI rules, firewall script, Caddyfile); `deploy/scripts/cloudflare-ips.sh` prints the current list.
- Single point of failure: no redundancy and, for now, no backups. Losing the VM loses manual data and anything older than what Pluggy can return again. Revisit before anyone outside the household uses the product.
- Webhook IP allowlisting reads `CF-Connecting-IP` (resolved by Caddy) or uses a Cloudflare WAF rule, since the origin only sees Cloudflare.
- Mobile builds run on EAS, not on the VM.
- Runbook: [deploy/README.md](../../deploy/README.md).
