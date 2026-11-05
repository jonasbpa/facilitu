# 0009 — Self-hosting on an Oracle ARM VM behind Cloudflare

- Status: Accepted (host, domain and Cloudflare). Tunnel and path routing: Proposed.
- Date: 2026-11-05

## Context

An Oracle Cloud Always Free ARM VM (Ampere A1) in the Vinhedo region, on a pay-as-you-go account, is already available. The domain is `facilitoo.jonasbpa.dev`, managed on Cloudflare. Pluggy webhooks need a public HTTPS endpoint, and the app uses WebSockets.

## Decision

- Run everything on the VM with Docker Compose: api, worker, web (static files), PostgreSQL, Redis and cloudflared.
- Cloudflare provides DNS, TLS and proxying.
- Proposed: Cloudflare Tunnel for ingress, so the VM exposes no inbound ports.
- Proposed: one hostname with path-based routing (`/`, `/api`, `/socket.io`, `/api/webhooks/pluggy`). This keeps everything same-origin, and Cloudflare Universal SSL does not cover a second subdomain level such as `api.facilitoo.jonasbpa.dev`.
- Build container images for `linux/arm64`.
- Backups are deferred by decision.

## Consequences

- Near-zero hosting cost and data stored in Brazil.
- Single point of failure: no redundancy and, for now, no backups. Losing the VM loses manual data and anything older than what Pluggy can return again. Revisit before anyone outside the household uses the product.
- Webhook IP allowlisting has to read `CF-Connecting-IP` or be done with a Cloudflare WAF rule, since the origin sees Cloudflare.
- Mobile builds run on EAS, not on the VM.
