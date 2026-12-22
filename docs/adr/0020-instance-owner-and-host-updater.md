# 0020 — An instance owner and a host-side updater

- Status: Accepted
- Date: 2026-12-21

## Context

People who run Facilitu on their own server should not edit files or recreate containers to connect Pluggy, nor follow a manual upgrade procedure. An instance can hold several households, so a household owner is not the server's operator. An app that can update itself usually holds the Docker socket, which is root on the host.

## Decision

- **Instance owner:** one user per instance (`InstanceSettings.ownerUserId`), checked by the API on every request. The account created with the setup code gets it. An existing instance assigns it once with a local SQL command. No household role implies it.
- **Settings in the database:** Pluggy and Resend credentials are sealed with AES-256-GCM under `INSTANCE_CONFIG_KEY`, separate from the other keys, and never returned. A complete saved set replaces the environment's set; the two are never mixed, and an unreadable set does not fall back. The API and the worker read them on use, so a change applies at once. Assistant keys stay with each household (ADR 0013).
- **Updater on the host:** a systemd timer runs `deploy/self-host/updater.py`. The app only writes a request time and a schedule to PostgreSQL, and the updater validates both and writes back its status. There is no socket, shared command path or free text. Without a recent heartbeat the panel hides the controls, so other deployments are unaffected.
- **Trust:** only published stable releases of the official repository above the installed version. GitHub CLI verifies each image's build attestation against the tag's commit, without an account, and images run by digest. Any doubt blocks the update. Compose files, the updater, the host commands and the firewall script come from that commit.
- **Urgent releases:** automatic updates wait three days. A release skips the wait when its commit contains `deploy/self-host/urgent-security-release` with exactly its version. The mark is part of the attested source, so editing release notes cannot set it.
- **Migrate a copy:** with writers stopped, the database and queue volumes are copied and the new version runs on the copy. Going back means starting the old version on volumes nothing wrote to, instead of undoing a migration.
- **Replaced data needs a person:** a restore or a return to an earlier copy puts the data in use aside, and only an explicit command that says what will be lost deletes it. Automatic updates pause meanwhile, because the next one would otherwise build on a state nobody confirmed.
- **Small fixed part on the host:** the updater can write only its own directory. The launcher and the systemd units hold no logic, carry a version, and are replaced by a command the owner runs, from a release already verified. The updater still controls Docker, which amounts to root, so this limits accidents and simple mistakes, not a malicious release.
- **Hostile support user:** the temporary account has a fixed id that the firewall blocks from starting connections, because anything on the host can otherwise reach container addresses directly. Its key lives outside its home. Revoking runs every step and checks the result. Help that needs an administrator is documented as full access.
- **Firewall as one change:** IPv4 and IPv6 rules are tested, applied and undone together, on the ports `sshd` reports. They load before the network.
- **Same history in two places:** the host keeps redacted events and imports them into the database, so they survive a restore. During an update the edge serves them from an unguessable path that only the owner's page receives and that changes after each update.

## Consequences

- An update needs free space for a second copy of the data and closes the site while it runs. Replaced data takes space until the owner discards it.
- Whoever loses the administration address needs the provider's console to change it.
- Writes the new version accepts before its health check passes are discarded on failure. The site is closed then, so these are only the worker's own, and bank data is read again.
- Automatic updates never happen without a verified backup outside the server.
- A release superseded within three days still installs once it is old enough, unless it is marked as a pre-release.
- Whoever publishes releases of the official repository is trusted by every host with automatic updates on.
