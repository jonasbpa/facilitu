# facilitu-backup: optional encrypted PostgreSQL backups for self-hosted instances
# (SELF_HOSTING.md#backups). pg_dump, zstd, age and rclone on Alpine, run as an unprivileged user.
# Build from the repository root: docker build -t facilitu-backup deploy/backup
#
# The base is pinned by digest (Dependabot or a manual bump updates it). Alpine serves one
# version of each package per release branch; the installed versions are recorded in the image
# at /usr/local/share/facilitu-backup/packages.txt and in every archive's manifest.

FROM alpine:3.25@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc

SHELL ["/bin/ash", "-eo", "pipefail", "-c"]

# The client major version must be at least the server's (postgres:18 in deploy/compose.yml).
# age 1.3.0 or newer is required for post-quantum (age1pq1...) recipients; the build fails on an
# older package. redis provides redis-cli --rdb and redis-check-rdb for the optional Redis
# snapshot. curl sends alerts with the secret URL on stdin (curl --config -), out of the process
# list.
# hadolint ignore=DL3018
RUN apk add --no-cache age ca-certificates curl postgresql18-client rclone redis zstd \
  && age --version | awk -F '[v.]' '{ exit !($2 > 1 || ($2 == 1 && $3 >= 3)) }' \
  && install -d /usr/local/share/facilitu-backup \
  && apk info -v 2>/dev/null | sort > /usr/local/share/facilitu-backup/packages.txt \
  && addgroup -S -g 10001 backup \
  && adduser -S -D -H -u 10001 -G backup -h /work -s /sbin/nologin backup \
  && install -d -o backup -g backup -m 0700 /work /backups

COPY --chmod=0755 bin/facilitu-backup /usr/local/bin/facilitu-backup
COPY --chmod=0644 lib/ /usr/local/lib/facilitu-backup/

ARG VERSION=dev
ENV FACILITU_BACKUP_VERSION=${VERSION} \
    HOME=/work

USER 10001:10001
WORKDIR /work
ENTRYPOINT ["/usr/local/bin/facilitu-backup"]
CMD ["schedule"]
