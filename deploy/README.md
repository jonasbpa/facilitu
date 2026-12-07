# Example CI deployment

Use this example to ship images from GitHub Actions to a Docker host over SSH. To build directly on the host, follow the [self-hosting guide](../SELF_HOSTING.md).

## Host

Create a dedicated SSH user with permission to run Docker and write to the deployment directory. The workflow defaults to user `deploy` and directory `/srv/facilitu`. Set `DEPLOY_USER` and `DEPLOY_PATH` to override them. Use an absolute directory path with no spaces.

Copy the repository's [environment template](../.env.example) to `.env` in the deployment directory. Set permissions to `600` and fill in your instance's settings.

[The nginx example](host/nginx/) routes `/api/` and `/socket.io/` to the API and forwards everything else to the web container. Place the two snippet files under `/etc/nginx/snippets/`. Install the site in your nginx configuration, set the hostname and certificates for your instance, and match the upstream ports to your Compose bindings. Test it with `nginx -t` and reload nginx.

The web container sends the web security headers. Once the new web image is active, remove the security-headers snippet from the host's web location to avoid duplicate headers. Keep the includes for the API and socket locations. If rolling back to a web image that predates this change, restore the host include for the web location first.

## GitHub Actions

Create a `production` environment and allow only the `main` deployment branch. Add these secrets to the environment:

| Secret | Value |
| --- | --- |
| `DEPLOY_HOST` | Server hostname or address |
| `DEPLOY_SSH_KEY` | Private key for the dedicated deploy user |
| `DEPLOY_KNOWN_HOSTS` | SSH host key verified against the server |

Set the repository variable `DEPLOY_ENABLED` to `true` when the host is ready. Set `DEPLOY_USER` and `DEPLOY_PATH` as environment or repository variables if you use custom values. For Android links, set `ANDROID_PACKAGE` and `ANDROID_CERT_SHA256` together in the environment. The upstream repository uses its official EAS signing settings when both variables are unset. Forks supply their own signing settings.

The workflow runs CI, builds the four image targets natively on arm64, and streams them to the server. It copies `compose.yml` and `deploy.sh`, runs database migrations, and waits for the app services to become healthy.

## Verify and roll back

After a server change on `main` or a manual workflow run on `main`, check the workflow and health endpoints:

```sh
curl -fsS https://app.example.com/api/health
curl -fsS https://app.example.com/api/health/ready
```

From the deployment directory, `docker compose ps` shows service health and `docker compose logs -f api worker web` shows app logs. `bash deploy.sh --rollback` swaps the current and previous image tags. Keep database migrations compatible with both releases because a rollback only changes the images.
