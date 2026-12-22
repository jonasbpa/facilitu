# syntax=docker/dockerfile:1.7
#
# One multi-stage Dockerfile for every Facilitu image. Build targets:
#   api      NestJS API (node dist/main.js)
#   worker   NestJS BullMQ worker
#   migrate  `prisma migrate deploy`, run by compose before the api starts
#   web      unprivileged nginx serving the static web build (behind the host nginx)
#
# Arch-agnostic: no platform pins. CI builds linux/arm64 natively on an arm64 runner.
# Build from the repository root: docker build -f deploy/Dockerfile --target api .

ARG NODE_IMAGE=node:24-alpine
ARG WEB_IMAGE=nginxinc/nginx-unprivileged:1.30-alpine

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
RUN --mount=type=cache,id=facilitu-pnpm-store,target=/pnpm/store \
    pnpm fetch --frozen-lockfile

# ---------------------------------------------------------------------------------------------
FROM deps AS build
COPY . .
RUN --mount=type=cache,id=facilitu-pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --offline --filter '!@facilitu/mobile'
# Generates the Prisma client and design tokens, then builds the three apps and their packages.
RUN pnpm turbo run build --filter=@facilitu/api --filter=@facilitu/worker --filter=@facilitu/web
# Self-contained folders with production dependencies only (workspace packages copied in).
RUN --mount=type=cache,id=facilitu-pnpm-store,target=/pnpm/store \
    pnpm --filter=@facilitu/api deploy --prod --legacy /out/api \
 && pnpm --filter=@facilitu/worker deploy --prod --legacy /out/worker
RUN node -e 'const fs = require("node:fs"); fs.writeFileSync("/out/api/release-version", JSON.parse(fs.readFileSync(".release-please-manifest.json", "utf8"))["."])'
# Only PostgreSQL is used: drop the other databases' query compilers and the source maps from the
# Prisma runtime (about half of the api's and the worker's node_modules).
RUN find /out/api/node_modules/.pnpm /out/worker/node_modules/.pnpm -path '*/@prisma/client/runtime/*' -type f \
      \( -name '*.sqlite.*' -o -name '*.mysql.*' -o -name '*.sqlserver.*' \
         -o -name '*.cockroachdb.*' -o -name '*.map' \) -delete

# ---------------------------------------------------------------------------------------------
FROM build AS migrate
WORKDIR /repo/packages/db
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
# Healthy while the heartbeat job keeps being processed (see apps/worker/src/healthcheck.ts).
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD ["node", "dist/healthcheck.js"]
CMD ["node", "dist/main.js"]

# ---------------------------------------------------------------------------------------------
FROM build AS web-assets
ARG ANDROID_PACKAGE
ARG ANDROID_CERT_SHA256
RUN node deploy/web/write-assetlinks.mjs

# Runs as the image's unprivileged nginx user on port 8080.
FROM ${WEB_IMAGE} AS web
COPY deploy/web/default.conf /etc/nginx/conf.d/default.conf
COPY --from=web-assets /repo/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/"]
