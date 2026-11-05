# Deploy runbook

Facilitoo runs on one Oracle Cloud Always Free **ARM (Ampere A1)** VM in the Vinhedo region, behind
Cloudflare (ADR 0009). Everything runs with Docker Compose and images are **built on the VM**
(native arm64, no QEMU).

```
browser ──HTTPS──► Cloudflare (proxied DNS, Full (strict)) ──HTTPS:443──► VM
                                                                         │
                                       caddy (Origin CA cert, web build, path routing)
                                         ├─ /api/*, /socket.io/* ──► api ──┬─► postgres
                                         └─ everything else: SPA          └─► redis ◄── worker
```

| File | Purpose |
| --- | --- |
| `Dockerfile` | Multi-stage, arch-agnostic. Targets `api`, `worker`, `migrate`, `web` (Caddy + static build). |
| `compose.prod.yml` | Production stack. Only Caddy publishes a port (443). PostgreSQL and Redis sit on an internal network. |
| `Caddyfile` | TLS with the Origin CA certificate, security headers, SPA fallback, proxy to the API, real client IP from `CF-Connecting-IP`. |
| `deploy.sh` | Pull, build, migrate, restart, prune. |
| `env/*.env.example` | Templates for the gitignored env files on the VM. |
| `certs/` | Gitignored home of the Origin CA certificate and key. |
| `scripts/cloudflare-ips.sh` | Prints Cloudflare's current IP ranges. |
| `scripts/firewall-cloudflare.sh` | Limits port 443 to Cloudflare ranges in the host firewall. |

## 1. VM prerequisites

- Ubuntu 24.04 (aarch64) image, 4 OCPU / 24 GB is the Always Free maximum; 2 OCPU / 12 GB is plenty.
- Docker Engine and the Compose plugin from Docker's apt repository (it ships `arm64` packages):
  follow <https://docs.docker.com/engine/install/ubuntu/>, then `sudo usermod -aG docker $USER`
  and log in again. Check with `docker compose version` and `docker info --format '{{.Architecture}}'`
  (expect `aarch64`).
- `git` and a deploy key with read access to `jonasbpa/facilitoo` (the repository is private):
  `ssh-keygen -t ed25519 -f ~/.ssh/facilitoo_deploy`, add the public key under
  GitHub → Settings → Deploy keys (read-only), then clone with that key.
- `iptables-persistent` for the firewall rules below: `sudo apt install iptables-persistent`.

## 2. Network: only Cloudflare reaches 443

Cloudflare proxies every request, so the origin should accept HTTPS from Cloudflare's ranges only
(<https://www.cloudflare.com/ips-v4>, <https://www.cloudflare.com/ips-v6>). Port 80 is not used:
Cloudflare talks HTTPS to the origin in Full (strict) mode. Keep SSH (22) restricted to your own IP.

**OCI security list (or NSG) of the VM's subnet** (primary control, enforced outside the VM):

1. Remove any ingress rule that allows `0.0.0.0/0` on 80 or 443.
2. Add one stateful ingress rule per Cloudflare IPv4 range: source CIDR = the range, TCP,
   destination port 443. Add the IPv6 ranges too if the VCN has IPv6 enabled.
3. Run `deploy/scripts/cloudflare-ips.sh` to get the current list.

**Host firewall** (defense in depth). Oracle's Ubuntu images ship restrictive iptables rules in
`/etc/iptables/rules.v4`. Docker-published ports do not pass through the `INPUT` chain, so an
`INPUT` rule would not protect them; the script filters in Docker's `DOCKER-USER` chain instead:

```sh
# after the stack is up once (Docker creates DOCKER-USER)
sudo deploy/scripts/firewall-cloudflare.sh
sudo netfilter-persistent save
```

Cloudflare's ranges change rarely but they do change. Re-run `scripts/cloudflare-ips.sh` every few
months; when it differs, update the OCI rules, re-run the firewall script, and update
`trusted_proxies` in `Caddyfile` (then redeploy).

## 3. Cloudflare

1. **DNS**: an `A` record `facilitoo` → the VM's public IPv4, **Proxied** (orange cloud). Add an
   `AAAA` only if the VM has IPv6.
2. **SSL/TLS → Overview**: encryption mode **Full (strict)**.
3. **SSL/TLS → Edge Certificates**: Always Use HTTPS on; minimum TLS 1.2. Universal SSL covers
   `facilitoo.jonasbpa.dev` (one level under the zone), which is why everything stays on one host.
4. **SSL/TLS → Origin Server → Create Certificate**: RSA or ECDSA, hostnames
   `facilitoo.jonasbpa.dev`, validity up to 15 years. Save the certificate as
   `deploy/certs/origin.pem` and the private key as `deploy/certs/origin.key` on the VM. Caddy runs
   as uid 10001 in its container, so give it the key and nobody else:
   `sudo chown 10001:10001 deploy/certs/origin.key && sudo chmod 600 deploy/certs/origin.key`
   (`origin.pem` can stay `644`). The key is shown only once and must never be committed.
5. **Network**: WebSockets on (default). socket.io's 25 s ping keeps connections under
   Cloudflare's 100 s idle timeout.
6. Turn off features that inject scripts into pages (Rocket Loader, Email Address Obfuscation,
   automatic Web Analytics injection): the Content-Security-Policy only allows the app's own scripts.

### Optional: Authenticated Origin Pulls (mTLS)

With it, Caddy accepts TLS only from clients presenting Cloudflare's certificate, so the origin
stays closed even if a firewall rule is wrong.

1. Download Cloudflare's origin-pull CA certificate (see Cloudflare docs, "Authenticated Origin
   Pulls", zone-level) to `deploy/certs/authenticated_origin_pull_ca.pem`.
2. In `Caddyfile`, replace the `tls` line with the commented `client_auth` block.
3. Redeploy, then enable **SSL/TLS → Origin Server → Authenticated Origin Pulls** in Cloudflare.
   Enabling it in that order avoids a window where Cloudflare's requests are refused.

## 4. Configuration

```sh
cp deploy/env/postgres.env.example deploy/env/postgres.env
cp deploy/env/api.env.example deploy/env/api.env
cp deploy/env/worker.env.example deploy/env/worker.env
chmod 600 deploy/env/*.env
```

Set a long random `POSTGRES_PASSWORD` (`openssl rand -base64 32 | tr -d '/+='`) and use the same
value in `DATABASE_URL` in `api.env`. Every file in `deploy/env/` and `deploy/certs/` except the
templates is gitignored.

## 5. First deploy

```sh
git clone git@github.com:jonasbpa/facilitoo.git ~/facilitoo && cd ~/facilitoo
# env files and certificates as above
deploy/deploy.sh --no-pull
sudo deploy/scripts/firewall-cloudflare.sh && sudo netfilter-persistent save
```

`deploy.sh` builds the images on the VM, starts PostgreSQL and Redis, runs
`prisma migrate deploy` in the one-off `migrate` container, starts the stack and waits for the
healthchecks. Check:

```sh
docker compose -f deploy/compose.prod.yml ps
curl -fsS https://facilitoo.jonasbpa.dev/api/health
curl -fsS https://facilitoo.jonasbpa.dev/api/health/ready
```

## 6. Updates

```sh
cd ~/facilitoo && deploy/deploy.sh
```

Logs: `docker compose -f deploy/compose.prod.yml logs -f api worker caddy` (JSON lines, rotated at
10 MB × 5 files per container).

Rollback: `git checkout <previous commit>` then `deploy/deploy.sh --no-pull`. Migrations are not
rolled back automatically; write them to be backwards compatible.

## 7. Backups

Deliberately deferred (PLAN §9): losing the VM loses manual data and anything older than what
Pluggy can return again. The `postgres-data` volume is the only state worth backing up when this
is revisited before anyone outside the household uses the product.
