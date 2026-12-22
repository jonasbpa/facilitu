# Self-hosting Facilitu

Run your own instance on a Linux host (amd64 or arm64) with Docker Engine and Compose v2 (including `--wait`). Choose an HTTPS origin such as `https://app.example.com`. Manual accounts and OFX/CSV imports work immediately. You can configure bank sync, the assistant, mail and push separately.

## Ubuntu installer and instance settings

For a dedicated Ubuntu 24.04 server (amd64 or arm64), follow the [step-by-step guide](docs/ubuntu-server-setup.md) (in Portuguese) and the [checklist](docs/ubuntu-server-checklist.md). The guide uses an OCI Pay As You Go tenancy with a Brazilian home region as its example: an A1 Flex VM with 2 OCPUs, 12 GB RAM and a 50 GB boot volume. OCI bills usage above the free allowance. Any other Ubuntu VPS runs the same stack. The installer has not been tested on a real OCI ARM64 server yet.

Run the installer from a published release that includes `deploy/self-host/install.sh`. It installs Docker, Caddy and GitHub CLI from their package sources, configures the [host firewall](#host-firewall), and generates secrets on the server, including the Web Push key pair and passwords for PostgreSQL and Redis. Until the first install finishes, a rerun uses the arguments you give it and keeps the secrets. Allow SSH in the provider firewall from the same administration address.

```sh
sudo bash deploy/self-host/install.sh app.example.com X.Y.Z ADMIN_IPV4_CIDR America/Sao_Paulo
```

Read the setup code privately on the server from `/var/lib/facilitu/bootstrap-token` and use **Criar conta**. The first account established with the setup code becomes the **instance owner**, separate from roles in any household. After signing in, run `sudo facilitu-host finish-setup`. The installer installs no native mobile app. Use the installable web app on desktop, Android or iPhone. On iPhone add the app to the Home Screen before enabling Web Push. Use **Configurações → Notificações** to enable and test each browser separately. A push provider accepting the test confirms submission. Check the device's system notification center for delivery.

In **Configurações → Instância**, enter Pluggy and optionally Resend credentials. The complete saved credentials override the corresponding environment settings. Selecting **Usar configuração do servidor** removes the saved override. Secrets are write-only and use the dedicated `INSTANCE_CONFIG_KEY` shared by the API and worker. Lose this key and you must re-enter Pluggy and Resend credentials. Financial data remains intact. The household's assistant settings are separate and use `AI_KEY_SECRET`, which the installer also generates. Preserve the instance configuration securely along with backup recovery material.

An existing installation has no instance owner until its operator assigns one, once, after deploying a version with the panel. On the server, in the directory with `compose.yml` and `.env`, replace the email and `RELEASE_DIR`, the folder that holds the release's source:

```sh
docker compose exec -T postgres sh -c 'exec psql -X -v owner_email="$1" -U "$POSTGRES_USER" -d "$POSTGRES_DB"' sh 'person@example.com' < RELEASE_DIR/deploy/self-host/assign-owner.sql
```

It refuses an unknown email and an instance that already has an owner. Saving credentials in the panel also needs `INSTANCE_CONFIG_KEY` in `.env` (`openssl rand -hex 32`). Without it, the environment values keep working and the panel is read-only for credentials. Deployments without the host updater show no update controls.

### Updates

The Ubuntu installer creates a host-only updater. The web panel requests an update and shows its status when the host agent is present. Instances deployed by another method use their existing deployment workflow. The updater uses the official release, verifies the four image attestations anonymously using GitHub CLI and pulls by verified digest. It stages its own next version, the host commands, the firewall script and the Compose files from the same attested release commit. Automatic updates are on by default at 03:00 in the chosen timezone, three days after a release. Choose a different time or turn them off in the panel. To mark an urgent release, maintainers can include `deploy/self-host/urgent-security-release` containing that release's exact version in the attested source commit.

To enable scheduled encrypted database backups on an installed host, fill `/var/lib/facilitu/backup.env` following [Backups](#backups), using a private store and an age recipient you control. Keep your age identity offline. Run `sudo facilitu-host backup` to start the backup service and verify the first backup. The service begins with a run of its own, and the command waits for it. Securely keep `/var/lib/facilitu/instance.env` and the backup configuration, and test [restore](#restore) on an isolated host.

Changing the update time or switching automatic updates back on takes effect at the next local time, never right away. If the server was off at that time, the update runs when it comes back. Automatic updates install the newest release that is at least three days old. When a release turns out to be bad, maintainers should mark it as a pre-release so hosts skip it.

What an update does:

1. Verifies the origin of the release and starts its updater once as a check.
2. Checks disk space and writes a fresh backup to your storage, reading it back. Without a recent verified backup nothing is updated, and the panel says so.
3. Downloads the images, closes the site and stops everything that writes.
4. Copies the PostgreSQL and Redis volumes, then migrates and starts **the copy**. The volumes in use are only read.
5. Checks health and reopens the site. The worker then reads every bank connection again, because webhooks sent during the update were refused. Check Pluggy's delivery history for deletion events from that window.

If any step fails, the previous version starts again on its untouched volumes. A release that failed is never retried automatically; a newer one is. **Atualizar agora** can retry it.

The update history lives on the host as well, so it survives a restored database. It holds steps, versions and results, never credentials or financial data.

#### Data copies on the host

`sudo facilitu-host copies` and the panel list what the host keeps besides the data in use:

| Copy       | Holds                                           | Deleted                                             |
| ---------- | ----------------------------------------------- | --------------------------------------------------- |
| `previous` | the data as it was before the last update       | by the next successful update                       |
| `failed`   | the copy a failed update was working on         | by the next successful update or a later failed one |
| `replaced` | data that a restore or `use-copy` took out of use | **only by `discard-copy`**                          |

Replaced data can hold entries that exist nowhere else, so automatic updates pause while any is kept, and the panel says so. **Atualizar agora** still works and keeps it.

- `sudo facilitu-host use-copy ID` puts a copy back in use. The data in use becomes a `replaced` copy, so you can go back.
- `sudo facilitu-host discard-copy ID` says what the copy holds. Adding `--confirm` deletes it for good.

#### Host files

The `facilitu-host` launcher and the systemd units are the only parts an update cannot change. The updater writes files only in its own directory, although its access to Docker still makes it as powerful as root. These parts only start the active release's code and carry a version. When a release brings newer ones, the panel shows one command, `sudo facilitu-host install-files`, which installs them from the release the updater has already verified. An update that cannot work without them does not start until you run it.

#### If recovery fails

When the previous version cannot start again, the site stays closed with a message that asks for attention, and nothing is deleted. With `HC_PING_URL` in `backup.env`, the host also reports a failure there once. On the server:

1. Check free space and Docker with `df -h` and `systemctl status docker`.
2. Run `sudo facilitu-host recover`. It removes and recreates the containers, never the data volumes.
3. If it fails again, restart Docker with `sudo systemctl restart docker` and run `recover` once more. A disk that was completely full can leave Docker with a wrong record of what is running.
4. If it still fails, download the latest archive on the computer that holds your age identity and open it with [db-backup restore](https://github.com/jonasbpa/db-backup#restore). Copy only `postgres/facilitu.dump` to the server and run:

   ```sh
   sudo facilitu-host restore facilitu.dump
   ```

`restore` checks the free space first, loads the dump into new volumes, migrates them and reopens the site. The data it replaces stays as a `replaced` copy, so anything written after the backup is still there. If the dump does not load, the data in use comes back. Delete `facilitu.dump` from the server afterwards.

After losing the whole server, install on the new one with your saved `instance.env` placed in `/var/lib/facilitu/` first (owned by root, mode `0600`), then run the same `restore`. Losing `INSTANCE_CONFIG_KEY` only means entering the Pluggy and Resend credentials again. Losing the VAPID pair means enabling alerts again on each device. Losing `AUTH_SECRET` signs everyone out and disables authenticator codes.

### Host firewall

The host accepts HTTP and HTTPS from anywhere and SSH only from the administration address, on every port the running `sshd` configuration names. The rules cover IPv4 and IPv6, load at boot before the network and Docker, and change together or not at all. When they cannot be applied, the previous ones stay and the history records it. Connections already open are kept. The installer never edits your SSH settings, but it warns at the end when SSH accepts passwords. Other firewall rules stay in place after its own.

At boot there are no previous rules to keep. If the rules cannot load then, the host closes what it can: the website stays open and SSH accepts only the saved administration address, or no address when that cannot be read. The provider's console is then the way in. If one address family takes no rules at all, SSH still starts and only the provider's firewall limits it there. Either way the history shows **Regras de firewall não aplicadas**, the host tries again every minute, and with `HC_PING_URL` in `backup.env` a failed retry is reported there once. `sudo systemctl status facilitu-firewall` shows the reason.

The address and the other settings of the installer are in `/var/lib/facilitu/config.json`. Each time the rules load, the host keeps a copy in `config.last.json`. If the file is damaged or missing, SSH stays with the address in the copy, and the updater puts the copy in its place and keeps what was there as `config.damaged.json`. If the copy cannot be read either, SSH closes to everyone and the updater stops, so the panel shows no updater and the history gets no new entries. From the provider's console, write the file again with your values and run `sudo facilitu-host firewall`:

```json
{
  "host": "app.example.com",
  "project": "facilitu",
  "adminNetwork": "203.0.113.7/32",
  "timezone": "America/Sao_Paulo",
  "backupEnabled": false
}
```

If backups were on, run `sudo facilitu-host backup` afterwards.

SSH cannot share ports 80 and 443 with the website. The installer refuses such a server. If SSH moves to one of them later, the firewall keeps that port for the administration address and closes it to everyone else. A port that the SSH settings only name, while the website is what answers there, stays open. Remove it from the SSH settings, because SSH could take it after a restart.

- After changing the SSH port, run `sudo facilitu-host firewall` before closing your session.
- `sudo facilitu-host set-admin-network CIDR` changes the administration address. It refuses an address that would lock out the SSH session it runs in. If your address already changed, run it from the provider's console, where there is no SSH session, and update the provider's firewall too.

### Support access

`sudo facilitu-host grant-support <public-key-file> <source-ipv4-cidr>` opens the `facilitu-support` account for one hour. Open SSH for the same address in the provider firewall. The account has no `sudo`, cannot read the secrets, and cannot start any network connection, including to Redis, PostgreSQL, the app ports and the container networks. It can look at the system as any local user can, so it helps with diagnosis and not with repairs.

Access ends after one hour or at the next reboot. To end it sooner, run `sudo facilitu-host revoke-support`. Revoking ends every process, removes the key, scheduled jobs, account and home, and reports anything it could not remove. Remove the provider rule yourself.

The time limit covers only this account. A key you add to an administrator account stays valid until you remove it.

## Configure

Download or clone a [release](https://github.com/jonasbpa/facilitu/releases/latest). Use that release's Compose files and environment template. From its directory, run:

```sh
cp .env.example .env
chmod 600 .env
```

Set `APP_ORIGIN` to your HTTPS origin. Generate separate `POSTGRES_PASSWORD`, `AUTH_SECRET` and `BOOTSTRAP_TOKEN` values with `openssl rand -hex 32`. The database password is interpolated into a URL, so use URL-safe characters.

### Run a released version

Each [release](https://github.com/jonasbpa/facilitu/releases) publishes the `api`, `worker`, `migrate` and `web` images for `linux/amd64` and `linux/arm64`. The packages are public. Use their version tags (for example `0.3.0`), which match the Git tag without the leading `v`. After image publishing finishes, the **Container images** section of the release notes lists pull commands, digests, platforms and build provenance. [API](https://github.com/jonasbpa/facilitu/pkgs/container/facilitu-api) · [Worker](https://github.com/jonasbpa/facilitu/pkgs/container/facilitu-worker) · [Migrate](https://github.com/jonasbpa/facilitu/pkgs/container/facilitu-migrate) · [Web](https://github.com/jonasbpa/facilitu/pkgs/container/facilitu-web)

For v0.3.0, set `FACILITU_VERSION=0.3.0` in `.env`. Use the v0.3.0 source archive or matching Git tag, then pull and start:

```sh
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml pull
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml up -d --wait api worker web
```

You can verify image provenance with `gh attestation verify oci://ghcr.io/jonasbpa/facilitu-api:0.3.0 --repo jonasbpa/facilitu`. If GHCR returns `denied` on public packages, try again with a clean Docker CLI config or fix stale credentials for `ghcr.io`.

### Build from your checkout

Use this path to build a modified version or add the Android App Links file, which requires your `ANDROID_PACKAGE` and `ANDROID_CERT_SHA256`. The build uses Docker for the toolchain.

```sh
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.self-host.yml up -d --build --wait api worker web
```

### What Compose runs

Compose starts PostgreSQL and Redis, runs migrations, and waits for the API, worker and web services. The API and web ports bind to loopback, and the data services live on an internal network. Redis has no password by default, because that network is not exposed outside the host. Any local user on the host can still connect to it. The Ubuntu installer sets a password on new servers through `deploy/self-host/compose.host.yml`.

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

The web container sends its own Content Security Policy and other security headers. Preserve the public `Host` header, including any non-default port, so the container can allow same-host WebSockets. If your host nginx already adds the security-headers snippet, remove its include from the web location after the new image is live. Keep the includes for `/api/` and `/socket.io/`. Restore the web include before rolling back to an image that relies on host headers.

A CDN in front of the proxy needs a trusted client-IP configuration. Disable CDN features that inject scripts because the CSP permits only the app's scripts.

## Create the first household

Open your instance and choose **Criar conta**. Enter your name, email, password, household name and the value of `BOOTSTRAP_TOKEN` in **Código de configuração**. Your account becomes the household owner.

Once the household exists, clear `BOOTSTRAP_TOKEN` in `.env` and recreate the API. For a released install, run:

```sh
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml up -d --wait api
```

For a source install, use `deploy/compose.self-host.yml` in place of `deploy/compose.release.yml`. New accounts require an invitation by default, including when signing up through Google or GitHub. Share invite links from household settings. Set `SIGNUP_MODE=open` explicitly to allow public registration.

## Connect banks with Pluggy

Meu Pluggy's free API path is for reading your own banking data, with up to five connections for personal, non-commercial use. Each operator uses their own Pluggy development application and Meu Pluggy account. Meu Pluggy refreshes the data every 24 hours. For unsupported banks or additional accounts, use manual accounts and imports.

[Back up PostgreSQL](#back-up) before reconnecting, replacing an item or removing a connection. Removing a connection in Facilitu deletes its linked accounts, all transactions on those accounts and their stored credit card bills. Facilitu deletes the same records when it processes Pluggy's `item/deleted` webhook. You can also export the transactions as CSV or XLSX for a separate copy.

1. Connect and authorize each bank in Meu Pluggy. Enable **Acesso à API** in Pluggy Passport and select the connections to share. Passport supplies the client ID, client secret and each selected connection's `itemId`. If you already use a Dashboard application, follow the separate MeuPluggy connector flow described in [Pluggy's personal-use guide](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use).
2. In **Configurações → Instância**, save the client ID and secret and test the connection. For environment-based installs, set `PLUGGY_CLIENT_ID` and `PLUGGY_CLIENT_SECRET` on the server and recreate the app containers.
3. In **Contas**, add each connection with its item ID. Daily reconciliation runs without webhooks.
4. If the application has Dashboard webhook settings, configure the `all` event with the endpoint copied from **Instância**. Set the custom `x-facilitu-webhook-secret` header to the secret you saved in the panel (or supplied via `PLUGGY_WEBHOOK_SECRET` on an environment-based install). Verify delivery before depending on webhooks. [Pluggy webhook reference](https://docs.pluggy.ai/en/docs/developer-tools/webhooks-ref)

The app warns before authorization expires. Renew bank consent in Meu Pluggy and, for a Dashboard application, repeat its connector authorization if needed. Check the resulting item ID before resuming sync. If the item ID changes, check your options in [Discussions Q&A](https://github.com/jonasbpa/facilitu/discussions/categories/q-a) before removing the old connection. [Pluggy consent renewal](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use#how-to-renew-it)

## Optional integrations

### Mail

Real email delivery requires Resend. Verify your sender domain, set `MAIL_TRANSPORT=resend`, and set `RESEND_API_KEY` to a key with sending access. If `MAIL_FROM` is empty, Facilitu uses `nao-responda@` followed by the host from `APP_ORIGIN`. Set `MAIL_FROM` explicitly when your verified sender differs. The default log transport records that an email was due. You can still share invite links manually. Monthly report emails go to members who have verified their address and enabled the preference.

### Assistant

Generate `AI_KEY_SECRET` with `openssl rand -hex 32` and rerun Compose to enable the assistant. Each household adds its own OpenAI, Anthropic or DeepSeek API key under **Configurações**. The API and worker use `AI_KEY_SECRET` to seal saved keys. Preserve it with your backups. Rotating it requires re-entering household keys.

### Web Push

Generate a VAPID key pair with `node scripts/generate-vapid-keys.mjs`. Run the helper wherever Node.js is available. Set `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` in `.env`, rerun Compose, and enable alerts in the app on each browser. On iOS, open the installed web app from the Home Screen. Browsers sometimes replace a subscription. Those that announce it to the app register the new one right away. In the others, alerts return the next time the app is opened. [Web Push design notes](docs/adr/0016-installable-web-and-web-push.md)

If you rotate the key pair, update both values and rerun Compose to recreate the API and worker. In each previously subscribed browser, reload Facilitu and open **Configurações**. The old subscription can leave **Receber avisos neste aparelho** switched on. Turn it off if it is on, then turn it on to subscribe with the new key.

### Android

Use the [mobile build guide](apps/mobile/README.md) to build and install an APK for your instance with your Expo project. For push alerts, configure Firebase. Verified Android App Links and passkeys need the signing certificate and the corresponding App Links file. The stock released web image omits that file. Build your own web image for those features and configure `PASSKEY_ANDROID_ORIGINS` for Android passkeys.

## Data and privacy

Financial data, imported transactions and assistant conversations live in your instance's PostgreSQL database. Household member permissions apply to shared and private accounts.

- **Bank sync** contacts Pluggy. Pluggy handles bank authorization and credentials. Facilitu stores the connection's item ID and the data it retrieves.
- **Assistant and optional categorization** contact the configured LLM provider. Assistant requests include prompts and selected financial context. Tool results omit some identifiers and notes and mask some transaction text. Automatic categorization can send masked descriptions and other categorization input. Review your provider's data terms before enabling these features.
- **Email and push** use Resend, Expo or the browser's push service when configured. Optional Google and GitHub sign-in use those providers. Email content can include financial summaries. [Architecture privacy baseline](docs/architecture.md#security-and-privacy-baseline)

## Backup, restore and upgrade

### Back up

Keep an encrypted off-host PostgreSQL backup, plus a protected copy of `.env`, reverse-proxy configuration and any custom Compose files. Preserve `AUTH_SECRET` for sessions and authenticator configuration, and `AI_KEY_SECRET` if households use saved LLM keys. Keep the same Compose project name and preserve the PostgreSQL and Redis volumes during normal upgrades. PostgreSQL holds durable application data. Redis holds queue and scheduling state. If you need to preserve pending jobs, plan a coordinated backup of Redis as well.

From the release directory, make a custom-format database dump with a POSIX shell. Use the source override in place of the release override for a source install.

```sh
umask 077
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml exec -T postgres \
  sh -c 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > facilitu.dump
```

For scheduled, encrypted off-host copies, use the optional [backup service](#backups). A transaction CSV or XLSX export is useful for portability. Use the database dump for a full restore.

### Test a restore

1. On an isolated host or project, use the same release and database owner as the backup. Restore the operator configuration securely, set a separate `APP_ORIGIN`, and keep outbound integrations and the app services stopped while restoring. On the same host as production, use a distinct Compose project name, set unused `API_PORT` and `WEB_PORT` values in the copied `.env`, and point the reverse proxy for the restore origin at those ports. Provision a fresh PostgreSQL volume and start only `postgres`.
2. In the target database, create the `facilitu_app` role and grant it to the database owner before restoring. Use `CREATE ROLE facilitu_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE; GRANT facilitu_app TO CURRENT_USER;` on a fresh server. Preserve any additional roles your installation uses. Restore the dump into the empty database with `pg_restore --exit-on-error`, preserving ownership and privileges.
3. Start the matching stack on the isolated origin with external integrations disabled at the network boundary. Check `/api/health/ready`, sign-in, household membership and private-account visibility. If you use LLM keys, verify their sealing secret is available for recovery. Reopen integrations only on the intended instance.

### Upgrade

1. Read the [release notes](https://github.com/jonasbpa/facilitu/releases) and [changelog](CHANGELOG.md), take a backup, and compare the new `.env.example` with your configuration.
2. Get the new release's files. With a Git checkout, use `git fetch origin tag vX.Y.Z` and `git checkout vX.Y.Z` with the actual tag. If you extract a release archive into a new directory, copy your existing `.env` there, and `deploy/backup.env` if you use [backups](#backups), and restrict access to both with `chmod 600`. Change `FACILITU_VERSION` to match without the leading `v`. Keep the same Compose project name and volumes.
3. Repeat the [pull and start commands](#run-a-released-version), or rebuild with the [source override](#build-from-your-checkout). If backups are on, add `backup` to the `up` command. Confirm that Compose finished migrations and services are healthy. Check `/api/health/ready` on your HTTPS origin, then sign in and check your data.
4. For rollback, check schema compatibility before using older images. Image rollbacks leave migrated database schemas in place. If a migration prevents rollback, restore the pre-upgrade database and configuration with the matching older release. Writes made after that backup need separate recovery.

## Backups

The optional `backup` service runs [db-backup](https://github.com/jonasbpa/db-backup), a shared public image (`ghcr.io/jonasbpa/db-backup`, amd64 and arm64). Once a day it dumps the PostgreSQL databases and cluster roles, encrypts the archive with [age](https://age-encryption.org) to public keys you choose, uploads it to Cloudflare R2, another S3-compatible store or a local directory, and reads every copy back. It keeps `daily/`, `weekly/` and `monthly/` copies and pings [Healthchecks.io](https://healthchecks.io). The server holds only public keys, so it cannot read its own archives. Profile photos and household images are stored in PostgreSQL, so the dump includes them. Compose pins the release by digest; you can check its build provenance with `gh attestation verify oci://<image from deploy/compose.yml> --repo jonasbpa/db-backup`. The [db-backup README](https://github.com/jonasbpa/db-backup#readme) documents every setting, the archive layout and restores.

The service is off until you configure it. Compose sets the archive name (`facilitu`) and the PostgreSQL connection from `.env`. Everything else goes in `deploy/backup.env`, which only this service reads.

1. On a computer you trust, not the server, create the age identity. Keep two offline copies in separate places, because losing it makes every archive unreadable. Put the printed public key in `AGE_RECIPIENTS`. db-backup supports post-quantum keys (`age1pq1...`), which need age 1.3 or newer to restore:

   ```sh
   age-keygen -pq -o facilitu-backup.key
   age-keygen -y facilitu-backup.key
   ```

   Without age installed, the image can create the key. The subshell makes the file readable only by you and refuses to replace an existing key:

   ```sh
   (umask 077 && set -o noclobber &&
     docker run --rm --entrypoint age-keygen ghcr.io/jonasbpa/db-backup:0.1.0 -pq > facilitu-backup.key)
   docker run --rm -i --entrypoint age-keygen ghcr.io/jonasbpa/db-backup:0.1.0 -y < facilitu-backup.key
   ```

2. Create the bucket and a token. In Cloudflare R2, create a private bucket and an **Object Read & Write** API token limited to it. Add lifecycle rules for each tier: `<prefix>/daily/` after 7 days, `<prefix>/weekly/` after 28 days and `<prefix>/monthly/` after 184 days. Without lifecycle rules, for example on MinIO or a local directory, set `BACKUP_PRUNE=true` instead. [R2 setup](https://github.com/jonasbpa/db-backup#s3-compatible-target-cloudflare-r2)
3. Create a Healthchecks.io check with a daily period and about two hours of grace, and copy its ping URL into `HC_PING_URL`. A failed or missed run then alerts you.
4. Copy the template and fill in the target, recipient and ping URL:

   ```sh
   cp deploy/backup.env.example deploy/backup.env
   chmod 600 deploy/backup.env
   ```

5. Add `COMPOSE_PROFILES=backup` to `.env`, then add `backup` to the [start command](#run-a-released-version). The image comes from GHCR in both the release and the source setup:

   ```sh
   docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml \
     up -d --wait api worker web backup
   ```

6. Run the first backup now instead of waiting for the schedule (05:35 UTC by default, `BACKUP_SCHEDULE`), then list the archives:

   ```sh
   docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml \
     exec backup db-backup backup
   docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.release.yml \
     exec backup db-backup list daily
   ```

Plaintext dumps stay in the service's 1 GB in-memory `/tmp` while a run lasts. If your dump grows past that, replace the `tmpfs` entry in a Compose override (`tmpfs: !override [/tmp:size=2g,mode=1777]`). Keep host swap off or encrypted, because tmpfs pages can be swapped out. To store archives in a host directory, mount it at `/backups` in an override, make it writable by uid `10001`, and set `BACKUP_TARGET=/backups`.

The archives do not contain `.env` or `deploy/backup.env`. Keep `POSTGRES_PASSWORD`, `AUTH_SECRET`, `AI_KEY_SECRET`, the VAPID pair and your provider keys in a password manager. A restore without the original `AUTH_SECRET` signs everyone out and stops authenticator codes from working. Without the original `AI_KEY_SECRET`, households must enter their LLM keys again.

Redis is left out by default. It holds BullMQ queues, schedules and caches. After a restore the worker recreates its schedules and the daily reconcile job brings bank data up to date. Set `BACKUP_REDIS_RDB=true` only if you need queued jobs back, because replaying them can repeat syncs or notifications.

Never point the optional `ALERT_WEBHOOK_URL` at an LLM agent or anything else that acts on what it receives. Treat its payload as text to display.

### Use a dump-only database role

By default the service connects as the database owner from `.env`. A role that can only read limits what a compromised backup container can do. It needs `BYPASSRLS`, because `pg_dump` refuses to dump tables whose row-level security would filter rows. Load `.env` into your shell, then create the role once with a generated password:

```sh
set -a; . ./.env; set +a
docker compose --env-file .env -f deploy/compose.yml exec -T postgres \
  psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 <<'SQL'
CREATE ROLE facilitu_backup LOGIN BYPASSRLS PASSWORD '<generated password>';
GRANT pg_read_all_data TO facilitu_backup;
SQL
```

Then set `BACKUP_PGUSER=facilitu_backup` and `BACKUP_PGPASSWORD` in `.env` and recreate the service. The owner's password then stays out of the backup container. Restores still run as the owner.

### Restore

Restores run on a machine that holds the age identity, never on the backup host. Follow [Restore in the db-backup README](https://github.com/jonasbpa/db-backup#restore). It downloads and verifies an archive, then loads it into a fresh cluster or beside the live database. Then start Facilitu with the original `.env` values. Practice a restore on a disposable host before you rely on the backups, and again after a PostgreSQL major upgrade.
