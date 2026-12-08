# Example CI deployment

Use this example to ship images from GitHub Actions to a Docker host over SSH. To build directly on the host, follow the [self-hosting guide](../SELF_HOSTING.md).

## Host

Create a dedicated SSH user with permission to run Docker and write to the deployment directory. The workflow defaults to user `deploy` and directory `/srv/facilitu`. Set `DEPLOY_USER` and `DEPLOY_PATH` to override them. Use an absolute directory path with no spaces.

Copy the repository's [environment template](../.env.example) to `.env` in the deployment directory. Set permissions to `600` and fill in your instance's settings.

[The nginx example](host/nginx/) routes `/api/` and `/socket.io/` to the API and forwards everything else to the web container. Place the two snippet files under `/etc/nginx/snippets/`. Install the site in your nginx configuration, set the hostname and certificates for your instance, and match the upstream ports to your Compose bindings. Test it with `nginx -t` and reload nginx.

After the new web image is live, remove the `facilitu-security-headers.conf` include from the host nginx web location so the container's WebSocket policy takes effect. Keep the include in `/api/` and `/socket.io/`. Run `nginx -t` and reload nginx.

## GitHub Actions

Create a `production` environment and allow only the `main` deployment branch. Add these secrets to the environment:

| Secret | Value |
| --- | --- |
| `DEPLOY_HOST` | Server hostname or address |
| `DEPLOY_SSH_KEY` | Private key for the dedicated deploy user |
| `DEPLOY_KNOWN_HOSTS` | SSH host key verified against the server |

Set the repository variable `DEPLOY_ENABLED` to `true` when the host is ready. Set `DEPLOY_USER` and `DEPLOY_PATH` as environment or repository variables if you use custom values. For Android links, set `ANDROID_PACKAGE` and `ANDROID_CERT_SHA256` together in the environment. The upstream repository uses its official EAS signing settings when both variables are unset. Forks supply their own signing settings.

The workflow runs CI, builds the four image targets natively on arm64, and streams them to the server. It copies `compose.yml` and `deploy.sh`, runs database migrations, and waits for the app services to become healthy.

## Optional backups

The workflow ships only the `api`, `worker`, `migrate` and `web` images and restarts only those services. It copies `compose.yml` with the `backup` service, which stays off until you enable its profile. To enable backups on this host, first get the image: pull a released `ghcr.io/jonasbpa/facilitu-backup` by digest and tag it `facilitu-backup:current`, or build it with `docker build -t facilitu-backup:current deploy/backup`. Then add `COMPOSE_PROFILES=backup` and the backup settings to `.env`, and start it with `docker compose up -d backup`. Rebuild or pull it again when the backup scripts change. See [Backups](../SELF_HOSTING.md#backups).

## Verify and roll back

After a server change on `main` or a manual workflow run on `main`, check the workflow and health endpoints:

```sh
curl -fsS https://app.example.com/api/health
curl -fsS https://app.example.com/api/health/ready
```

From the deployment directory, `docker compose ps` shows service health and `docker compose logs -f api worker web` shows app logs. Before rolling back to an older web image that relies on host security headers, restore the include in the web location, run `nginx -t`, and reload nginx. `bash deploy.sh --rollback` swaps the current and previous image tags. Keep database migrations compatible with both releases because a rollback only changes the images.
