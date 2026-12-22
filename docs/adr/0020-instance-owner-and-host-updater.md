# 0020 — An instance owner and a host-side updater

- Status: Accepted
- Date: 2026-12-21

## Context

People who run Facilitu on their own server should not edit files or recreate containers to connect Pluggy, nor follow a manual upgrade procedure. An instance can hold several households, so a household owner is not the server's operator. An app that can update itself usually holds the Docker socket, which is root on the host.

## Decision

- **Instance owner:** one user per instance (`InstanceSettings.ownerUserId`), checked by the API on every request. The account created with the setup code gets it. An existing instance assigns it once with a local SQL command. No household role implies it.
- **Settings in the database:** Pluggy and Resend credentials are sealed with AES-256-GCM under `INSTANCE_CONFIG_KEY`, separate from the other keys, and never returned. A complete saved set replaces the environment's set; the two are never mixed, and an unreadable set does not fall back. The API and the worker read them on use, so a change applies at once. Assistant keys stay with each household (ADR 0013).
- **Updater on the host:** a systemd timer runs `deploy/self-host/updater.py`. The app only writes a request time and a schedule to PostgreSQL, and the updater validates both and writes back its status. There is no socket, shared command path or free text. Without a recent heartbeat the panel hides the controls, so other deployments are unaffected.
- **Trust:** only published stable releases of the official repository above the installed version. GitHub CLI verifies each image's build attestation against the tag's commit, without an account, and images run by digest. Any doubt blocks the update. Compose files and the updater itself come from that commit.
- **Urgent releases:** automatic updates wait three days. A release skips the wait when its commit contains `deploy/self-host/urgent-security-release` with exactly its version. The mark is part of the attested source, so editing release notes cannot set it.
- **Migrate a copy:** with writers stopped, the database and queue volumes are copied and the new version runs on the copy. Going back means starting the old version on volumes nothing wrote to, instead of undoing a migration.
- **Same history in two places:** the host keeps redacted events and imports them into the database, so they survive a restore. During an update the edge serves them from an unguessable path that only the owner's page receives and that changes after each update.

## Consequences

- An update needs free space for a second copy of the data and closes the site while it runs.
- Writes the new version accepts before its health check passes are discarded on failure. The site is closed then, so these are only the worker's own, and bank data is read again.
- Automatic updates never happen without a verified backup outside the server.
- A release superseded within three days still installs once it is old enough, unless it is marked as a pre-release.
- Whoever publishes releases of the official repository is trusted by every host with automatic updates on.
