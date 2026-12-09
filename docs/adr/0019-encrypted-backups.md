# 0019 — Optional encrypted backups with the shared db-backup image

- Status: Accepted
- Date: 2026-12-08

## Context

Self-hosters had no backup path beyond "run `pg_dump`". Household finance data, profile photos and household images all live in PostgreSQL (`Image.bytes`), so one database dump covers them. A server that writes backups should not be able to read old ones if it is compromised. Operators use different stores (Cloudflare R2, B2, S3, MinIO, a NAS), and the service must stay optional. The owner runs other services with the same needs, and a backup tool maintained once is safer than several copies.

## Decision

- **The shared [db-backup](https://github.com/jonasbpa/db-backup) image, not our own.** `deploy/compose.yml` runs the public `ghcr.io/jonasbpa/db-backup` release (amd64 and arm64), pinned to a version and, once published, its digest. Its README is the reference for settings, archive layout and restores. Facilitu ships no backup scripts or image of its own.
- **Off unless configured.** The service sits behind the `backup` Compose profile. Operators enable it with `COMPOSE_PROFILES=backup` in `.env`. There are no other switches.
- **Settings in their own file.** Compose sets the archive name and the PostgreSQL connection from `.env`. The target, age recipients and alert URLs go in `deploy/backup.env` in db-backup's documented variables, so no other service sees them.
- **What it does.** Each run dumps the databases and cluster roles, encrypts the archive with age to public recipients, uploads it to `daily/`, `weekly/` and `monthly/` and reads it back before trusting it. The private key stays offline. Healthchecks.io pings alert on failed or missed runs. Redis is left out by default because the worker and the daily reconcile rebuild BullMQ state, and replaying old jobs can repeat work.
- **Hardened container.** Read-only root, no capabilities, `no-new-privileges`, and plaintext only in a tmpfs while a run lasts. It joins the internal backend network and the egress network for uploads and pings.
- **Production deploy.** `deploy.sh` asks Compose, with the server's `.env`, whether the service is enabled. Only then does it pull the pinned public image and start or update the service after the app rollout. The server needs no registry credentials.

## Consequences

- Backup fixes and features land in db-backup and reach Facilitu by bumping the pinned release.
- Every archive restores on its own, with no repository state. Storage grows with full copies, which is cheap at household sizes.
- Losing every copy of the age key makes the archives unreadable, so the docs require two offline copies and a restore drill.
- Secrets in `.env` and `deploy/backup.env` are not in the archives. Operators keep them separately.
