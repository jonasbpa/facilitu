# 0019 — Optional encrypted backups with age and rclone

- Status: Accepted
- Date: 2026-12-08

## Context

Self-hosters had no backup path beyond "run `pg_dump`". Household finance data, profile photos and household images all live in PostgreSQL (`Image.bytes`), so one database dump covers them. A server that writes backups should not be able to read old ones if it is compromised. Operators use different stores (Cloudflare R2, B2, S3, MinIO, a NAS), and the service must stay optional.

## Decision

- **A separate, optional image.** `deploy/backup` builds `facilitu-backup` (Alpine, `pg_dump` 18, zstd, age 1.3 or newer for post-quantum recipients, rclone, redis-cli), released with the other images for amd64 and arm64. It runs as an unprivileged user with a read-only root and a private tmpfs. Compose starts it only with the `backup` profile.
- **One self-contained archive per run.** Each archive contains a custom-format `pg_dump`, `pg_dumpall --globals-only --no-role-passwords`, a manifest with versions and `SHA256SUMS`, compressed with zstd and encrypted with age to public recipients. The private key stays offline and is mounted only for a restore. We chose this over restic because an unattended restic writer needs the repository password on the server.
- **Redis is optional.** BullMQ state is rebuilt by the worker and the daily reconcile, and replaying old jobs can repeat work, so Redis is left out by default. `BACKUP_REDIS_RDB=true` adds a fresh snapshot from `redis-cli --rdb`, checked with `redis-check-rdb`. Reading the volume's `dump.rdb` directly is not possible because Redis writes it with mode 0600 for its own user.
- **rclone for transport.** Any S3-compatible store or a local directory, with S3 settings passed through the environment. An optional `BACKUP_PREFIX` lets several services share one bucket and token. Uploads never overwrite and are verified by size and read-back SHA-256. The service writes `daily/`, `weekly/` and `monthly/` prefixes. Retention uses bucket lifecycle rules (7/28/184 days), with an opt-in prune for targets without them.
- **Verified publication.** Every upload is read back and compared with the local ciphertext's SHA-256 before a `.sha256` marker is written next to it. `restore latest` and pruning trust only marked archives, and a failed run deletes its unverified upload. Weekly and monthly copies are made when their period has no verified copy yet, so a missed day is caught up.
- **One run at a time, bounded.** A PostgreSQL advisory lock held for the whole run serializes every container that backs up the same database. A watchdog stops runs longer than `BACKUP_MAX_RUNTIME`. Archive size and whole-bucket usage guardrails stop a run before it uploads.
- **A built-in schedule.** A daily loop in the container, 05:35 UTC by default, so no host cron is required. A host timer can call `run` instead.
- **Alerts without data.** Healthchecks.io-style pings and an optional JSON failure webhook carry only a stage and a fixed message.

## Consequences

- Every archive restores on its own, with no repository state. Storage grows with full copies, which is cheap at household sizes.
- age does not authenticate the producer: anyone with the public key and bucket write access can place an archive. The success ping records each archive's SHA-256 in the monitor, apart from the storage, so an operator can check an archive before restoring it. Bucket locks protect recent archives.
- Losing every copy of the age key makes the archives unreadable, so the docs require two offline copies and a restore drill.
- Secrets in `.env` (`AUTH_SECRET`, `AI_KEY_SECRET`) are not in the archives. Operators keep them separately.
- The production deployment ships `compose.yml` with the profiled service. Nothing starts until an operator enables the profile.
