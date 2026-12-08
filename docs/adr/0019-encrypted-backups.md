# 0019 — Optional encrypted backups with age and rclone

- Status: Accepted
- Date: 2026-12-08

## Context

Self-hosters had no backup path beyond "run `pg_dump`". Household finance data, profile photos and household images all live in PostgreSQL (`Image.bytes`), so one database dump covers them. A server that writes backups should not be able to read old ones if it is compromised. Operators use different stores (Cloudflare R2, B2, S3, MinIO, a NAS), and the service must stay optional.

## Decision

- **A separate, optional image.** `deploy/backup` builds `facilitu-backup` (Alpine, `pg_dump` 18, zstd, age, rclone), released with the other images for amd64 and arm64. It runs as an unprivileged user with a read-only root and a private tmpfs. Compose starts it only with the `backup` profile.
- **One self-contained archive per run.** Each archive contains a custom-format `pg_dump`, `pg_dumpall --globals-only --no-role-passwords`, a manifest with versions and `SHA256SUMS`, compressed with zstd and encrypted with age to public recipients. The private key stays offline and is mounted only for a restore. We chose this over restic because an unattended restic writer needs the repository password on the server.
- **rclone for transport.** Any S3-compatible store or a local directory, with S3 settings passed through the environment. Uploads never overwrite and are verified by size and read-back SHA-256. The service writes `daily/`, `weekly/` and `monthly/` prefixes. Retention uses bucket lifecycle rules (7/28/184 days), with an opt-in prune for targets without them.
- **A built-in schedule.** A daily loop in the container, 05:35 UTC by default, so no host cron is required. A host timer can call `run` instead.
- **Alerts without data.** Healthchecks.io-style pings and an optional JSON failure webhook carry only a stage and a fixed message.

## Consequences

- Every archive restores on its own, with no repository state. Storage grows with full copies, which is cheap at household sizes.
- Losing every copy of the age key makes the archives unreadable, so the docs require two offline copies and a restore drill.
- Secrets in `.env` (`AUTH_SECRET`, `AI_KEY_SECRET`) are not in the archives. Operators keep them separately.
- The production deployment ships `compose.yml` with the profiled service. Nothing starts until an operator enables the profile.
