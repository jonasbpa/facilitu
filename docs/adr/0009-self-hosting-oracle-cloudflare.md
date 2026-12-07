# 0009 — Single-origin HTTPS deployment

- Status: Accepted. The Caddy edge and build-on-host decisions were superseded by [0012](0012-shared-host-nginx-and-ci-deploy.md) for CI deploys.
- Date: 2026-11-05

## Context

Pluggy webhooks need a public HTTPS endpoint, and the app uses WebSockets. Deploying behind a reverse proxy keeps public TLS separate from the app services.

## Decision

- Deploy the web, API, worker, PostgreSQL, and Redis with Docker Compose.
- Serve the web app, `/api/`, `/socket.io/`, and Pluggy webhooks through one HTTPS hostname. This keeps browser requests same-origin and simplifies cookie configuration.
- If a CDN proxies the public hostname, use verified TLS to the origin and trust client IP headers only from the CDN's proxies.

## Consequences

- The server needs one hostname and a TLS reverse proxy.
- The operator manages PostgreSQL backups and the proxy configuration.
- [Self-hosting](../../SELF_HOSTING.md) documents the Compose builds and TLS setup.
