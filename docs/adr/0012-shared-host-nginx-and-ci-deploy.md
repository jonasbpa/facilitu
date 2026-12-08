# 0012 — Shared host nginx edge and CI-built image deploys

- Status: Accepted
- Date: 2026-11-05
- Supersedes the edge server and deploy decisions of [0009](0009-self-hosting-oracle-cloudflare.md) for CI deploys.

## Context

A host can already have nginx terminating TLS for multiple sites. Reusing that proxy lets Facilitu share the public port. Building images in CI keeps the build toolchain and registry credentials off the deployment host.

## Decision

- **Edge:** The [nginx example](../../deploy/host/nginx/) uses a dedicated virtual host. It proxies `/api/` and `/socket.io/` to the loopback API port and everything else to the loopback web port. The host config is installed separately from image deployments.
- **Trust proxy:** nginx overwrites `X-Forwarded-For` with the client address, so the API trusts one proxy hop. Configure real client IP handling at the edge if it sits behind a CDN.
- **Web container:** Unprivileged nginx serves the SPA, cache headers, CSP and other web security headers. The edge can set security headers for API responses independently.
- **CI deployment:** When `DEPLOY_ENABLED` is set, GitHub Actions builds four arm64 images and uses credentials from the `production` environment to ship them over SSH. The rollout promotes the new images after upload checks. Compose applies migrations and waits for the app services.
- **Configuration:** Use a private `.env` in the deployment directory. Compose passes each service the variables it needs.

## Consequences

- Facilitu shares the host's TLS entry point. The data services remain on an internal Docker network.
- Host nginx changes need `nginx -t` and a reload.
- The server keeps two image generations. `deploy.sh --rollback` switches images, and database migrations stay applied.
- See the [example CI deployment](../../deploy/README.md).
