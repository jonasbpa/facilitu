# Self-hosting Facilitu

Run your own instance on a host with Docker Engine and Compose v2. Choose a public HTTPS origin such as `https://app.example.com`. You can start with manual accounts and imports, then connect your own MeuPluggy account and enable the assistant separately.

## Configure and start

From a checkout of Facilitu:

```sh
cp .env.example .env
chmod 600 .env
```

Set `APP_ORIGIN` to your HTTPS origin. Generate independent values with `openssl rand -hex 32` for `POSTGRES_PASSWORD`, `AUTH_SECRET`, and `BOOTSTRAP_TOKEN`. Keep these values private. The database password is interpolated into a URL, so use URL-safe characters.

Start the app from a released version or build it from your checkout.

### Run a released version

Each [release](https://github.com/jonasbpa/facilitu/releases) publishes the `api`, `worker`, `migrate` and `web` images for `linux/amd64` and `linux/arm64` as `ghcr.io/jonasbpa/facilitu-<service>`, tagged with the version (for example `0.1.0`) and `latest`. The release notes list each image with its pull command, digest and provenance. Set `FACILITU_VERSION` in `.env` to the release without the leading `v`, check out the matching tag so the compose files match the images, then pull and start:

```sh
git checkout v0.1.0
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml pull
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml \
  up -d --wait api worker web
```

To upgrade, read the release notes, check out the new tag, change `FACILITU_VERSION` and repeat both commands. Once [backups](#backups) are enabled, add `backup` after `web` so it gets the new image and settings too. Pin a version rather than `latest` so each upgrade is a deliberate step. Images carry build provenance; verify one with `gh attestation verify oci://ghcr.io/jonasbpa/facilitu-api:0.1.0 --repo jonasbpa/facilitu`.

The released `web` image has no Android App Links file. If you ship the Android app, build the images from your checkout instead, with `ANDROID_PACKAGE` and `ANDROID_CERT_SHA256` set.

### Build from your checkout

```sh
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.self-host.yml \
  up -d --build --wait api worker web
```

Repeat the command after checking out an updated release or changing settings. Once [backups](#backups) are enabled, add `backup` after `web`.

### What Compose runs

Compose starts PostgreSQL and Redis, applies migrations, and waits for the app services. The API and web ports are bound to loopback, and the data services live on an internal network. Keep the named volumes across upgrades. Set up [backups](#backups) and test a restore before you rely on the instance.

## Serve HTTPS

Point DNS at your host and run a TLS reverse proxy on that host. Route `/api/` and `/socket.io/` to `127.0.0.1:3100`, preserving the paths and allowing WebSocket upgrades. Route everything else to `127.0.0.1:8180`. Compose lets you change these ports with `API_PORT` and `WEB_PORT`. The API trusts one proxy hop. Have the proxy overwrite `X-Forwarded-For` with the client IP.

For nginx, start with the [example site and snippets](deploy/host/nginx/). With Caddy on the host, use this `Caddyfile` with your domain and reachable ports 80 and 443 for automatic HTTPS:

```caddyfile
app.example.com {
    @api path /api /api/* /socket.io /socket.io/*
    handle @api {
        reverse_proxy 127.0.0.1:3100 {
            header_up X-Forwarded-For {remote_host}
        }
    }
    handle {
        reverse_proxy 127.0.0.1:8180
    }
}
```

The web container sends its own Content Security Policy and other security headers. Preserve the public `Host` header, including any non-default port, so the container can allow same-host WebSockets. If your host nginx already adds the security-headers snippet, remove its include from the web location after the new image is live. Keep the includes for `/api/` and `/socket.io/`. Restore the web include before rolling back to an image that relies on host headers. Test and reload nginx after each change.

A CDN in front of the proxy needs a trusted client-IP configuration. Disable CDN features that inject scripts because the CSP permits only the app's scripts.

## Create the first household

Open your instance and choose **Criar conta**. Enter a password, household name, and the value of `BOOTSTRAP_TOKEN` in **Código de configuração**. Your account becomes the household owner.

Once the household exists, clear `BOOTSTRAP_TOKEN` and rerun Compose to remove the token from the running API. New accounts require an invitation by default, including when signing up through Google or GitHub. Share invite links from household settings to add members. Set `SIGNUP_MODE=open` explicitly to allow public registration.

## Connect banks with Pluggy

MeuPluggy is for personal, non-commercial use. Each operator uses their own Pluggy development application and MeuPluggy account.

1. Connect and authorize each bank in Meu Pluggy.
2. Sign in to the Pluggy Dashboard with the same account. Under **Applications**, create a development application and copy its client ID and client secret into `PLUGGY_CLIENT_ID` and `PLUGGY_CLIENT_SECRET`.
3. In your application's **Demo** tab, choose **Connect Account**, select the **MeuPluggy** connector, and sign in. If you use a custom connector selection, enable MeuPluggy there first.
4. Copy each `itemId` from **Connected Items** on the Demo page. After rerunning Compose with the Pluggy credentials, open **Contas** in Facilitu and add each connection using its item ID.
5. For webhook-driven sync, generate `PLUGGY_WEBHOOK_SECRET` and rerun Compose. In the application's **Webhooks** tab in Pluggy, register `https://app.example.com/api/webhooks/pluggy` for event `all`. Add the custom `x-facilitu-webhook-secret` header with that value. Daily reconciliation also runs independently of webhooks.

See [Pluggy's personal-use guide](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use) and [webhook reference](https://docs.pluggy.ai/en/docs/developer-tools/webhooks-ref).

## Enable mail and the assistant

- Real email delivery requires Resend. Verify your sender domain in Resend, set `MAIL_TRANSPORT=resend`, and set `RESEND_API_KEY` to a key with sending access. If you leave `MAIL_FROM` empty, Facilitu uses `nao-responda@` followed by the host from `APP_ORIGIN`. Set `MAIL_FROM` explicitly when your verified sender differs. The default log transport records that an email was due. Invite links can still be shared manually.
- Generate `AI_KEY_SECRET` with `openssl rand -hex 32` and rerun Compose to enable the assistant. Each household adds its own provider API key under **Configurações**. The API and worker use `AI_KEY_SECRET` to seal the saved keys. Keep it with your backups. Rotating it requires entering household keys again.

## Backups

The optional `backup` service writes one encrypted archive a day and uploads it to an S3-compatible bucket (Cloudflare R2, Backblaze B2, AWS S3, MinIO) or a local volume. It is off unless you enable it. Each archive holds a `pg_dump` custom-format dump of the Facilitu database, the cluster roles and memberships (`pg_dumpall --globals-only --no-role-passwords`), the image's package list, and a manifest with versions and SHA-256 checksums. Profile photos and household images are stored in PostgreSQL, so the dump includes them.

Redis is left out by default. It holds BullMQ job queues, schedules and caches. After a restore, the app starts with an empty Redis, the worker recreates its schedules, and the daily reconcile job brings bank data up to date. Set `BACKUP_REDIS_RDB=true` to also archive a fresh snapshot, taken over the network with `redis-cli --rdb` and checked with `redis-check-rdb`. Restore it only if you need jobs that were queued at backup time. Replaying an old snapshot can repeat work that already ran, such as syncs or notifications. `restore --redis-rdb-out FILE` writes the snapshot so you can place it as `dump.rdb` in an empty Redis volume. Start Redis with append-only off the first time it loads the file.

The archive is compressed with zstd and encrypted with [age](https://age-encryption.org) to public keys you choose. The server holds only the public keys. Without a matching private key, nobody can read the archives, including you. The plaintext dump exists only in the container's private in-memory `/work` directory and is deleted before upload. The service refuses to run when `/work` is not a tmpfs, so a dump never lands on disk. Compose mounts it. Set `BACKUP_ALLOW_DISK_STAGING=true` only if you accept that risk.

The archives do not contain `.env`. Keep `POSTGRES_PASSWORD`, `AUTH_SECRET`, `AI_KEY_SECRET`, the VAPID pair and your provider keys in a password manager. A restore without the original `AUTH_SECRET` signs everyone out. Two-step sign-in stays on, but authenticator codes stop working because the saved authenticator secrets can no longer be read. Members then sign in with an unused recovery code. Without the original `AI_KEY_SECRET`, households must enter their LLM keys again.

### Create the age key

Create the key on a computer you trust, not on the server:

```sh
docker run --rm ghcr.io/jonasbpa/facilitu-backup:latest age-keygen -pq > facilitu-backup.key
grep 'public key' facilitu-backup.key
```

With [age 1.3 or newer installed](https://github.com/FiloSottile/age#installation), `age-keygen -pq -o facilitu-backup.key` does the same. Keep at least two copies of `facilitu-backup.key` offline, in separate places such as a password manager and an encrypted USB drive. If you lose the key, you lose every archive encrypted to it. Put the public key in `AGE_RECIPIENTS`. To let someone else restore without sharing your key, add their public key, separated by a comma. `-pq` creates a post-quantum hybrid key (`age1pq1...`), which needs age 1.3 or newer to use; the image ships such a version. age refuses to encrypt to post-quantum and classic keys (`age1...`, `ssh-ed25519`, `ssh-rsa`) together, so use one kind for all recipients. Use a classic key (`age-keygen` without `-pq` on age 1.3, `-pq=false` on 1.4) only if a restore machine has an older age.

### Set up Cloudflare R2

1. In the Cloudflare dashboard, open **R2 Object Storage** and create a bucket, for example `facilitu-backups`. Keep public access and custom domains off. Choose the jurisdiction you need. The S3 endpoint is `https://<account id>.r2.cloudflarestorage.com`, or the jurisdiction endpoint the bucket page shows.
2. In the bucket's **Settings → Object lifecycle rules**, add one rule per prefix so R2 deletes old archives: `daily/` after 7 days, `weekly/` after 28 days and `monthly/` after 184 days. Keep the default rule that aborts incomplete multipart uploads after 7 days. When `BACKUP_PREFIX` is set, the prefixes start with it, for example `facilitu/daily/`.
3. Optional: after your first successful restore drill, add **bucket lock** rules for the same prefixes, one day shorter than each expiry, such as 6, 27 and 183 days. A stolen server token then cannot delete or overwrite recent archives.
4. Under **R2 → API tokens → Manage → Create Account API token**, choose **Object Read & Write** and **Apply to specific buckets only**, then select only this bucket. Copy the **Access Key ID** and **Secret Access Key** into `BACKUP_S3_ACCESS_KEY_ID` and `BACKUP_S3_SECRET_ACCESS_KEY`. For restore drills, create a separate **Object Read only** token for the same bucket.

Set `BACKUP_S3_PROVIDER=Cloudflare`, `BACKUP_S3_ENDPOINT`, and `BACKUP_S3_BUCKET`. Leave `BACKUP_S3_REGION` empty. On another provider, use `AWS`, `Minio` or `Other`, its S3 endpoint and its region. The bucket must already exist, because a bucket-scoped token cannot create one.

To share one bucket and token between several services or instances, give each one its own `BACKUP_PREFIX`, such as `facilitu`. Its archives go under `facilitu/daily/`, `facilitu/weekly/` and `facilitu/monthly/`. Add the three lifecycle rules for each prefix. The service lists, prunes and restores only files named exactly as it writes them, directly in its own tiers. A shared token still lets any of those servers delete the others' archives. Bucket lock rules limit that risk.

To keep archives on the server instead, for example on a mounted NAS, set `BACKUP_TARGET=local`. Archives are written to the `backup-local` volume. To use a host directory, owned by uid `10001`, mount it at `/backups` in a Compose override. A copy on the same disk does not survive the loss of the host.

### Use a dump-only database role

By default the service connects as the database owner from `.env`. It is safer to give it a role that can only read. That role needs `BYPASSRLS` because `pg_dump` refuses to write a table that row-level security would filter. Load `.env` into your shell, then create the role once with its own generated password. The SQL goes in on standard input, so the password never shows in the process list:

```sh
set -a; . ./.env; set +a
docker compose --env-file .env -f deploy/compose.yml exec -T postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE facilitu_backup LOGIN BYPASSRLS PASSWORD '<generated password>';
GRANT pg_read_all_data TO facilitu_backup;
SQL
```

Then set `BACKUP_PGUSER=facilitu_backup` and `BACKUP_PGPASSWORD` in `.env`. Restores create databases and roles, so they still run as the owner. See the restore command below.

### Start the service

Released images include `facilitu-backup` from the first release that ships this service. Add `COMPOSE_PROFILES=backup` to `.env`, then add `backup` to the normal start and upgrade commands. Otherwise the service keeps its old image and settings:

```sh
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml \
  up -d --wait api worker web backup
```

When you build from your checkout, use `deploy/compose.self-host.yml` instead and add `--build`. To pin the exact image, set `FACILITU_BACKUP_IMAGE` to `ghcr.io/jonasbpa/facilitu-backup@sha256:<digest>`, and verify it with `gh attestation verify`. Run the first backup now instead of waiting for the schedule, then list the archives:

```sh
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml \
  exec backup facilitu-backup run
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml \
  exec backup facilitu-backup list
```

Each run does the following steps:

1. Takes a PostgreSQL advisory lock for the whole run. A scheduled run, a manual run and a run in another container never overlap; the second one fails with a clear message.
2. Takes a consistent `pg_dump` snapshot at low CPU and I/O priority. A lock wait longer than `BACKUP_PG_LOCK_TIMEOUT`, for example during a migration, fails that attempt. It retries up to `BACKUP_RETRIES` times with a doubling delay.
3. Writes the manifest and `SHA256SUMS`, then compresses and encrypts the bundle.
4. Checks the guardrails below, then uploads the archive as `daily/facilitu-<UTC time>.tar.zst.age` and never overwrites an existing object. It verifies the object size and, with `BACKUP_VERIFY=download`, reads the object back and compares its SHA-256. Only then does it write a `.sha256` marker next to the archive. `list` flags archives without one as `unverified`. `restore latest` and pruning ignore them, and a failed run deletes its unverified upload.
5. Copies the archive to `weekly/` and `monthly/` when the current period has no verified copy yet. Periods start on `BACKUP_WEEKLY_DAY` (Monday by default) and `BACKUP_MONTHLY_DAY` (the 1st). A copy missed on that day is made by the next successful run in the period.

The service runs every day at `BACKUP_SCHEDULE` in UTC, 05:35 by default. You can list several times, such as `05:35,17:35`. `pg_dump` fails rather than write a partial table. `/work` is a tmpfs sized by `BACKUP_TMPFS_SIZE` (1 GB by default) and must fit the dump plus the archive. The memory comes from the host, so leave room for it. A run that takes longer than `BACKUP_MAX_RUNTIME` (3600 seconds) is stopped and alerts, and `PGCONNECT_TIMEOUT` (30 seconds) bounds each connection attempt.

To run backups from a host timer instead, remove `backup` from `COMPOSE_PROFILES` and have a systemd timer or cron job run the same Compose command with `run --rm backup run` in place of `exec backup facilitu-backup run`. The run exits nonzero on failure.

Secrets can also come from files. Set `<NAME>_FILE` to a path mounted in the container, for example with Compose secrets in an override. This works for `PGPASSWORD`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `AGE_RECIPIENTS`, `HC_PING_URL`, `ALERT_WEBHOOK_URL` and `REDISCLI_AUTH` (for a Redis with a password).

### Guardrails and retention

Before uploading, the service stops with an alert if the archive is larger than `BACKUP_MAX_ARCHIVE_BYTES` (225 MB). It also stops if the whole bucket or directory, across every prefix, plus the copies due would exceed `BACKUP_MAX_TARGET_BYTES` (6 GB). It logs a warning above `BACKUP_WARN_ARCHIVE_BYTES` (100 MB). The defaults keep a bucket shared by a few services inside the R2 free tier. Raise them for a bigger database or set one to `0` to turn it off.

With the lifecycle rules above, the bucket keeps about 7 daily, 4 weekly and 6 monthly archives. Rules expire objects by age, and deletion can lag by up to a day. Plan for about 24 copies. For targets without lifecycle rules, such as a local directory or MinIO, set `BACKUP_PRUNE=true`. After each verified upload, the service deletes its own archives older than `BACKUP_KEEP_DAILY_DAYS`, `BACKUP_KEEP_WEEKLY_DAYS` and `BACKUP_KEEP_MONTHLY_DAYS` (7, 28 and 184 days). Other files under those prefixes are kept. `facilitu-backup prune` runs the same cleanup on demand. Leave pruning off when bucket locks are on, because the locks refuse early deletes.

The R2 free tier includes 10 GB-month of storage and 1 million Class A and 10 million Class B operations per month. Egress is free. A small household database compresses to a few MB. At 24 copies of a 50 MB archive, the bucket holds about 1.2 GB. A month of runs uses well under 1,000 operations of each class. Check the size of your first archive with `list`, and set a Cloudflare billing alert.

### Alerts

- **Dead-man check:** create a check on [Healthchecks.io](https://healthchecks.io) or a compatible service. Use a daily period and a grace time of about 2 hours. Set `HC_PING_URL` to its ping URL. Each run pings `/start`. After every copy is verified, it pings the URL itself with the archive name, size and SHA-256. On failure it pings `/fail` with a short reason, such as `upload: upload or verification of the daily copy failed`. A server that is down or a run that never starts misses the ping, and the service alerts you. Healthchecks.io can notify by email and Telegram.
- **Failure webhook (optional, off by default):** `ALERT_WEBHOOK_URL` receives a `POST` with `{"service":"facilitu-backup","stage":"upload","error":"...","timestamp":"..."}` on every failed run. Point it at a notification relay, such as a chat bot that only posts the message.

Alerts carry only the stage and a fixed message written by the service. They never include data, keys, hostnames or personal details. Both URLs are secrets. The service passes them to `curl` on its standard input, so they never show in the host's process list. Check delivery once by running a backup with a wrong bucket name.

> [!WARNING]
> Never point `ALERT_WEBHOOK_URL` at an LLM agent or anything else that acts on what it receives. Anyone who can reach that endpoint can send a message that looks like an alert. Treat the payload as untrusted text to display, never as instructions.

### Restore

`facilitu-backup restore` downloads an archive and decrypts it with a private key you mount for that run only. It checks the archive against its verification marker. It checks the member list before extracting anything, then checks every SHA-256 in the manifest. Only then does it write outside its private tmpfs. It creates the target database when it is missing and refuses one that already has tables. With `--force`, it restores into a new database beside the existing one, then swaps their names. The previous database is kept as `<name>_before_<time>` for you to drop after checking. The restore runs in one transaction, so a failure rolls back and leaves no partial data.

The key file is readable only by you, and the image runs as uid `10001`, so run the restore as root inside the container. Do not make the key world-readable. Restores create databases and roles, so they run as the owner even when backups use a dump-only role. Load `.env` into your shell first (`set -a; . ./.env; set +a`). The password is passed through the environment, never as an argument:

```sh
PGPASSWORD="$POSTGRES_PASSWORD" docker compose --env-file .env \
  -f deploy/compose.yml -f deploy/compose.release.yml \
  run --rm --user 0:0 -e PGUSER="$POSTGRES_USER" -e PGPASSWORD \
  -v "$PWD/facilitu-backup.key:/run/age.key:ro" backup \
  restore latest --identity /run/age.key --target-db facilitu_restore
```

`latest` is the newest verified archive under `daily/`. To restore an older archive, pass a key from `list`, such as `weekly/facilitu-20261207T053500Z.tar.zst.age`. `--verify-only` stops after the checks.

On a new server, add `--with-globals` to recreate the archived roles and memberships, including `facilitu_app` for row-level security. This step runs only after the target passed its checks. It runs in one transaction and stops at the first error. Roles that already exist keep their attributes, such as the new server's own bootstrap role. Memberships are granted by the restoring role, so a server set up with a different bootstrap role works. Passwords are not archived, so set them again from your password manager. Use `--no-owner` when the owner role should not be recreated.

age proves that an archive decrypts with your key, not who wrote it: anyone with the public key and write access to the bucket could place one. Before restoring production, compare the SHA-256 that the restore prints with the one in the Healthchecks.io log for that run. Keep bucket locks on so recent archives cannot be replaced.

To bring a broken instance back, follow these steps:

1. Stop the app with `docker compose ... stop api worker`. Keep `postgres` running.
2. Restore with `--target-db facilitu --force`. The broken database is kept beside it. The name swap fails while anything is still connected to it.
3. Start the app with the original `.env` values, especially `AUTH_SECRET` and `AI_KEY_SECRET`.

### Restore drill

Test a restore before you rely on backups, then repeat the drill every quarter and after a PostgreSQL major upgrade. Run the drill on a disposable host or Compose project, never against the live database:

1. Copy the private key to the drill host for this drill only. Use the read-only bucket token in that host's `.env`.
2. Start a fresh `postgres` with the same major version. Restore the newest daily archive with `--with-globals`. In later drills, also restore an older weekly or monthly archive.
3. Compare row counts with production, for example `SELECT count(*) FROM "Transaction"` and `SELECT count(*) FROM "Image"`. Check table owners, the `facilitu_app` membership of the owner role, and that `_prisma_migrations` ends at the migration your release ships.
4. Start the `api` and `web` services against the restored database with Pluggy, mail and push left unset. Sign in, and check that photos and recent transactions show.
5. Delete the drill environment and the key copy. Record the date, archive name and result.

## Build the mobile app

Use [the mobile build guide](apps/mobile/README.md) to build Android for your instance with your own Expo and Firebase projects. Web passkeys use `APP_ORIGIN`. Android passkeys also need signing certificate setup and the matching App Links file.
