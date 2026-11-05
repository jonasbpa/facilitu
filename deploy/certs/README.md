# Origin certificate (not committed)

Place the Cloudflare Origin CA certificate for `facilitoo.jonasbpa.dev` here on the VM:

- `origin.pem`: the certificate
- `origin.key`: its private key (`chmod 600`, readable by the Caddy container)
- `authenticated_origin_pull_ca.pem`: only if Authenticated Origin Pulls is enabled

Everything in this folder except this file is gitignored. See `deploy/README.md`.
