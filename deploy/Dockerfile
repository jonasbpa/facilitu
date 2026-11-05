# syntax=docker/dockerfile:1.7
#
# One multi-stage Dockerfile for every Facilitoo image. Build targets:
#   api      NestJS API (node dist/main.js)
#   worker   NestJS BullMQ worker
#   migrate  one-off `prisma migrate deploy` (full toolchain, run with `compose run`)
#   web      Caddy serving the web build and proxying /api and /socket.io
#
# Arch-agnostic: no platform pins, so it builds natively on the arm64 VM (and on amd64 CI).
# Build from the repository root: docker build -f deploy/Dockerfile --target api .

ARG NODE_IMAGE=node:24-alpine
ARG CADDY_IMAGE=caddy:2-alpine

# ---------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS base
# OpenSSL lets the Prisma schema engine (used by migrate) detect its platform on musl.
RUN apk add --no-cache openssl
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    TURBO_TELEMETRY_DISABLED=1 \
    CI=1
WORKDIR /repo
# pnpm comes from corepack at the exact version pinned in package.json#packageManager.
COPY package.json ./
RUN corepack enable pnpm && pnpm --version

# ---------------------------------------------------------------------------------------------
FROM base AS deps
# Download every package from the lockfile into the store once; source changes keep this layer.
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=facilitoo-pnpm-store,target=/pnpm/store \
    pnpm fetch --frozen-lockfile

# ---------------------------------------------------------------------------------------------
FROM deps AS build
COPY . .
RUN --mount=type=cache,id=facilitoo-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --offline
# Generates the Prisma client and design tokens, then builds the three apps and their packages.
RUN pnpm turbo run build --filter=@facilitoo/api --filter=@facilitoo/worker --filter=@facilitoo/web
# Self-contained folders with production dependencies only (workspace packages copied in).
RUN --mount=type=cache,id=facilitoo-pnpm-store,target=/pnpm/store \
    pnpm --filter=@facilitoo/api deploy --prod --legacy /out/api \
 && pnpm --filter=@facilitoo/worker deploy --prod --legacy /out/worker

# ---------------------------------------------------------------------------------------------
FROM build AS migrate
WORKDIR /repo/apps/api
# No update or telemetry checks: the container has no internet access.
ENV CHECKPOINT_DISABLE=1
USER node
# Call the Prisma CLI directly: corepack would try to download pnpm for this user, and the
# container runs on the internal network without internet access.
CMD ["./node_modules/.bin/prisma", "migrate", "deploy"]

# ---------------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS node-runtime
ENV NODE_ENV=production
WORKDIR /app
STOPSIGNAL SIGTERM

FROM node-runtime AS api
# Files stay owned by root and read-only for the unprivileged runtime user.
COPY --from=build /out/api ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/main.js"]

FROM node-runtime AS worker
COPY --from=build /out/worker ./
USER node
CMD ["node", "dist/main.js"]

# ---------------------------------------------------------------------------------------------
FROM ${CADDY_IMAGE} AS web
# Run Caddy unprivileged: it listens on 8443 (HTTPS) and 8081 (local health) inside the
# container, and compose publishes 443 -> 8443.
# Fixed uid/gid 10001 so the origin key on the host can be owned by it (see README).
RUN addgroup -S -g 10001 caddy && adduser -S -D -H -u 10001 -G caddy caddy \
 && chown -R caddy:caddy /data /config
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
USER caddy
EXPOSE 8443
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8081/healthz"]
