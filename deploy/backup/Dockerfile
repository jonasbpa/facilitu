# syntax=docker/dockerfile:1.7
#
# facilitu-backup: optional encrypted PostgreSQL backups for self-hosted instances
# (SELF_HOSTING.md#backups). pg_dump, zstd, age and rclone on Alpine, run as an unprivileged user.
# Build from the repository root: docker build -t facilitu-backup deploy/backup

FROM alpine:3.25

SHELL ["/bin/ash", "-eo", "pipefail", "-c"]

# The client major version must be at least the server's (postgres:18 in deploy/compose.yml).
# Alpine pins one version per release branch, so the packages follow the base image tag.
# age 1.3.0 or newer is required for post-quantum (age1pq1...) recipients; the build fails on an
# older package. redis provides redis-cli --rdb and redis-check-rdb for the optional Redis snapshot.
# hadolint ignore=DL3018
RUN apk add --no-cache age ca-certificates postgresql18-client rclone redis zstd \
  && age --version | awk -F '[v.]' '{ exit !($2 > 1 || ($2 == 1 && $3 >= 3)) }' \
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
