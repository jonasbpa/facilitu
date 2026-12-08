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

To upgrade, read the release notes, check out the new tag, change `FACILITU_VERSION` and repeat both commands. Pin a version rather than `latest` so each upgrade is a deliberate step. Images carry build provenance; verify one with `gh attestation verify oci://ghcr.io/jonasbpa/facilitu-api:0.1.0 --repo jonasbpa/facilitu`.

The released `web` image has no Android App Links file. If you ship the Android app, build the images from your checkout instead, with `ANDROID_PACKAGE` and `ANDROID_CERT_SHA256` set.

### Build from your checkout

```sh
docker compose --env-file .env -f deploy/compose.yml -f deploy/compose.self-host.yml \
  up -d --build --wait api worker web
```

Repeat the command after checking out an updated release or changing settings.

### What Compose runs

Compose starts PostgreSQL and Redis, applies migrations, and waits for the app services. The API and web ports are bound to loopback, and the data services live on an internal network. Keep the named volumes across upgrades and back up PostgreSQL with `pg_dump` and a restore process you have tested.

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

## Build the mobile app

Use [the mobile build guide](apps/mobile/README.md) to build Android for your instance with your own Expo and Firebase projects. Web passkeys use `APP_ORIGIN`. Android passkeys also need signing certificate setup and the matching App Links file.
