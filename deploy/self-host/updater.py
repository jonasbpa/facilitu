"""Host-only Facilitu updater. Run through a systemd timer with the operator's Docker daemon."""

import argparse
from datetime import datetime, timedelta, timezone
import fcntl
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import time
import uuid
from zoneinfo import ZoneInfo

from release import newer_releases, stage_release, version_tuple


UTC = timezone.utc
WAIT = timedelta(days=3)
BACKUP_AGE = timedelta(hours=36)
LOG_MAX = 1000
LOG_AGE = timedelta(days=30)
SERVICES = ("api", "worker", "web")
COPIES = ("previous", "failed")
RECOVERY_STEPS = """The update failed and the previous version could not be restarted.
Facilitu stays in maintenance and every data copy is kept. On this server:
  1. Check free disk space and that Docker is running (df -h, systemctl status docker).
  2. Run: sudo facilitu-host recover
  3. If it fails again, open the latest verified backup on the computer that holds its key,
     copy facilitu.dump here and run: sudo facilitu-host restore facilitu.dump
Do not delete any Docker volume first."""
GIB = 1024 ** 3
TIME = re.compile(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]")


def now():
    return datetime.now(UTC)


def iso(value):
    return value.isoformat().replace("+00:00", "Z")


def sql(value):
    # Only bounded structured values, never commands or identifiers chosen by the portal.
    return "'" + value.replace("'", "''") + "'"


def atomic_json(path, data):
    temporary = path.with_suffix(".tmp")
    with temporary.open("w", encoding="utf-8") as stream:
        json.dump(data, stream)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)
    descriptor = os.open(path.parent, os.O_DIRECTORY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def latest_due(instant, zone, scheduled):
    """First valid wall time after the configured time, once per local date."""
    if not TIME.fullmatch(scheduled):
        raise ValueError("invalid_schedule")
    day = instant.astimezone(zone).date()
    candidates = []
    for shift in (-1, 0, 1):
        date = day + timedelta(days=shift)
        start = datetime.combine(date, datetime.min.time(), tzinfo=zone).astimezone(UTC)
        for minute in range(26 * 60):
            instant_utc = start + timedelta(minutes=minute)
            local = instant_utc.astimezone(zone)
            if local.date() == date and local.strftime("%H:%M") >= scheduled:
                candidates.append((iso(instant_utc), date.isoformat()))
                break
    timestamp = iso(instant)
    previous = next((item for item in reversed(candidates) if item[0] <= timestamp), None)
    next_run = next((item[0] for item in candidates if item[0] > timestamp), None)
    return previous, next_run


class Updater:
    def __init__(self, root):
        self.root = root
        self.state_path = root / "state.json"
        self.events_path = root / "events.json"
        self.marker = root / "public" / "maintenance"
        self.state = json.loads(self.state_path.read_text())
        self.config = json.loads((root / "config.json").read_text())
        self.zone = ZoneInfo(self.config["timezone"])
        self.project = self.config["project"]
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,35}", self.project):
            raise ValueError("invalid_project")
        if "liveToken" not in self.state:
            self.state["liveToken"] = secrets.token_hex(24)
            self.save()

    def save(self):
        atomic_json(self.state_path, self.state)

    def live_events(self, events):
        # Caddy serves this one file. Only an authenticated owner gets the capability URL.
        token = self.state["liveToken"]
        if not re.fullmatch(r"[a-f0-9]{48}", token):
            raise ValueError("invalid_live_token")
        directory = self.root / "public" / ".facilitu" / "live" / token
        directory.mkdir(parents=True, exist_ok=True)
        for parent in (directory.parent.parent, directory.parent, directory):
            parent.chmod(0o711)
        path = directory / "events.json"
        public_events = [{key: value for key, value in event.items() if key != "actorId"} for event in events[-200:]]
        atomic_json(path, public_events)
        path.chmod(0o644)

    def retire_live_path(self):
        token = self.state["liveToken"]
        if not re.fullmatch(r"[a-f0-9]{48}", token):
            raise ValueError("invalid_live_token")
        directory = self.root / "public" / ".facilitu" / "live" / token
        if directory.is_dir():
            (directory / "events.json").unlink(missing_ok=True)
            directory.rmdir()
        self.state["liveToken"] = secrets.token_hex(24)
        self.save()

    def compose(self, generation, arguments, **kwargs):
        version_tuple(generation["version"])
        bundle = self.root / "releases" / generation["version"]
        backup_config = bundle / "backup.env"
        if not backup_config.is_symlink():
            backup_config.symlink_to(self.root / "backup.env")
        volume = generation["volume"]
        if not re.fullmatch(re.escape(self.project) + r"_pg_[a-z0-9_]{1,32}", volume):
            raise ValueError("invalid_volume")
        redis = generation["redisVolume"]
        if not re.fullmatch(re.escape(self.project) + r"_redis_[a-z0-9_]{1,32}", redis):
            raise ValueError("invalid_volume")
        atomic_json(self.root / "volume.json", {
            "volumes": {"postgres-data": {"external": True, "name": volume},
                        "redis-data": {"external": True, "name": redis}},
        })
        args = ["docker", "compose", "-p", self.project, "--env-file", str(self.root / "instance.env"),
                "-f", str(bundle / "compose.yml"), "-f", str(bundle / "compose.release.yml"),
                "-f", str(bundle / "pins.json"), "-f", str(self.root / "volume.json")]
        return self.run(args + list(arguments), env={**os.environ, "FACILITU_VERSION": generation["version"]}, **kwargs)

    @staticmethod
    def run(args, input=None, stdin=None, timeout=900, env=None):
        source = {"stdin": stdin} if stdin else {"input": input}
        return subprocess.run(args, check=True, capture_output=True, timeout=timeout, env=env, **source)

    def pg(self, query, generation=None):
        return self.compose(
            generation or self.state["active"],
            ["exec", "-T", "postgres", "sh", "-c",
             'exec psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
            input=query.encode(), timeout=30,
        ).stdout.decode().strip()

    def record(self, code, result, kind="update", version=None):
        try:
            events = json.loads(self.events_path.read_text())
        except FileNotFoundError:
            events = []
        txn = self.state.get("transaction") or {}
        events.append({
            "id": str(uuid.uuid4()), "type": kind, "result": result, "code": code,
            "createdAt": iso(now()), "fromVersion": txn.get("old", {}).get("version"),
            "toVersion": txn.get("candidate", {}).get("version", version), "trigger": txn.get("trigger"),
        })
        events = [event for event in events if event["createdAt"] >= iso(now() - LOG_AGE)][-LOG_MAX:]
        atomic_json(self.events_path, events)
        self.live_events(events)
        # A scheduled backup must not replace the result of the last update.
        if kind == "update" or txn:
            self.state["phase"] = code
            self.state["result"] = result
        self.save()

    def disk_free(self):
        docker_root = self.run(["docker", "info", "--format", "{{.DockerRootDir}}"], timeout=15).stdout.decode().strip()
        return shutil.disk_usage(docker_root).free

    def publish(self, next_run=None, current=None):
        status = {
            "phase": self.state.get("phase", "idle"),
            "result": self.state.get("result"),
            "version": self.state["active"]["version"],
            "timezone": self.config["timezone"], "nextRun": next_run,
            "lastBackup": self.state.get("lastBackup"),
            "backupReady": self.backup_ready(),
            "diskFreeBytes": self.disk_free(),
            "recovery": [{"kind": key, "version": self.state[key]["version"]} for key in COPIES if self.state.get(key)]
            + [{"kind": "retained", "version": item["version"]} for item in self.state.get("retired", [])],
            "livePath": f'/.facilitu/live/{self.state["liveToken"]}/events.json',
        }
        if current:
            status.update(nextVersion=current["version"], releaseNotes=current["notes"])
        status = {key: value for key, value in status.items() if key != "result" or value is not None}
        events = self.events_path.read_text() if self.events_path.exists() else "[]"
        self.pg(
            'BEGIN; UPDATE "InstanceSettings" SET "updaterSeenAt" = now(), "updaterStatus" = '
            + sql(json.dumps(status)) + '::jsonb WHERE id=1;'
            + ' INSERT INTO "InstanceEvent" (id,type,result,code,"createdAt","fromVersion","toVersion",trigger)'
            + ' SELECT id,type,result,code,"createdAt","fromVersion","toVersion",trigger FROM jsonb_to_recordset('
            + sql(events) + '::jsonb) AS t(id uuid,type text,result text,code text,"createdAt" timestamptz,'
            + '"fromVersion" text,"toVersion" text,trigger text) ON CONFLICT (id) DO NOTHING; COMMIT;'
        )

    def backup_ready(self):
        latest = self.state.get("lastBackup")
        return bool(self.config.get("backupEnabled") and latest and
                    now() - datetime.fromisoformat(latest) <= BACKUP_AGE)

    def refresh_backup_receipt(self):
        if not self.config.get("backupEnabled"):
            return
        checked = self.state.get("backupCheckedAt")
        if checked and now() - datetime.fromisoformat(checked) < timedelta(minutes=15):
            return
        self.state["backupCheckedAt"] = iso(now())
        try:
            listing = self.compose(self.state["active"],
                                   ["--profile", "backup", "exec", "-T", "backup", "db-backup", "list", "daily"],
                                   timeout=35).stdout.decode()
            # db-backup publishes checksum markers only after reading each archive back.
            stamps = re.findall(r"\bfacilitu-(\d{8}T\d{6}Z)(?:-r[0-9]+)?\.tar\.zst\.age\.sha256\s*$", listing, re.MULTILINE)
            if not stamps:
                raise ValueError("missing_backup_marker")
            newest = iso(datetime.strptime(max(stamps), "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC))
            if newest != self.state.get("lastBackup"):
                self.state["lastBackup"] = newest
                self.record("backup", "succeeded", "backup")
        except (OSError, ValueError, subprocess.SubprocessError):
            if self.state.pop("lastBackup", None):
                self.record("no_backup", "blocked", "backup")
        self.save()

    def backup(self):
        self.record("backup", "started", "backup")
        try:
            self.compose(self.state["active"], ["--profile", "backup", "up", "-d", "--wait", "backup"])
            self.compose(self.state["active"], ["--profile", "backup", "exec", "-T", "backup", "db-backup", "backup"], timeout=3600)
            self.compose(self.state["active"], ["--profile", "backup", "exec", "-T", "backup", "db-backup", "list", "daily"])
        except (OSError, subprocess.SubprocessError):
            self.state.pop("lastBackup", None)
            self.record("no_backup", "blocked", "backup")
            raise
        self.state["lastBackup"] = iso(now())
        self.record("backup", "succeeded", "backup")

    def database_ready(self, generation):
        self.compose(generation, ["up", "-d", "--wait", "postgres", "redis"])
        # The health check uses the socket, which also answers while a new cluster initializes.
        for _ in range(60):
            try:
                self.compose(generation, ["exec", "-T", "postgres", "pg_isready", "-q", "-h", "127.0.0.1"], timeout=15)
                return
            except subprocess.CalledProcessError:
                time.sleep(1)
        raise ValueError("database_unavailable")

    def readiness(self, generation, reconcile=False):
        self.database_ready(generation)
        self.compose(generation, ["up", "-d", "--wait", "--wait-timeout", "180", "api", "web"])
        self.compose(generation, ["exec", "-T", "api", "node", "-e",
                     "fetch('http://127.0.0.1:3000/api/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"])
        if reconcile:
            self.pg('UPDATE "InstanceSettings" SET "reconcileAt"=now(), "updateRequest"=NULL WHERE id=1;', generation)
        self.compose(generation, ["up", "-d", "--wait", "--wait-timeout", "180", "worker"])
        if self.config.get("backupEnabled"):
            self.compose(generation, ["--profile", "backup", "up", "-d", "--wait", "backup"])

    def remove_generation_volumes(self, generation):
        for field, kind in (("volume", "pg"), ("redisVolume", "redis")):
            volume = generation[field]
            if not re.fullmatch(re.escape(self.project) + rf"_{kind}_[a-z0-9_]{{1,32}}", volume):
                raise ValueError("invalid_volume")
            volumes = self.run(["docker", "volume", "ls", "--format", "{{.Name}}"]).stdout.decode().splitlines()
            if volume in volumes:
                self.run(["docker", "volume", "rm", volume])

    def release_images(self, version):
        try:
            pins = json.loads((self.root / "releases" / version / "pins.json").read_text())
        except FileNotFoundError:
            return set()
        return {service["image"] for service in pins["services"].values() if "image" in service}

    def sweep(self):
        """Deletes superseded copies. Whatever cannot be deleted yet stays listed and is retried."""
        protected = [self.state["active"], *(self.state[key] for key in COPIES if self.state.get(key))]
        volumes = {copy["volume"] for copy in protected}
        versions = {copy["version"] for copy in protected}
        images = set().union(*(self.release_images(version) for version in versions))
        for copy in list(self.state.get("retired", [])):
            if copy["volume"] not in volumes:
                try:
                    self.remove_generation_volumes(copy)
                except (OSError, subprocess.SubprocessError):
                    continue
            if copy["version"] not in versions:
                for image in self.release_images(copy["version"]) - images:
                    try:
                        self.run(["docker", "image", "rm", image])
                    except subprocess.SubprocessError:
                        pass
                shutil.rmtree(self.root / "releases" / copy["version"], ignore_errors=True)
            self.state["retired"].remove(copy)
            self.save()

    def retire(self, *copies):
        self.state.setdefault("retired", []).extend(copy for copy in copies if copy)

    def recover(self):
        txn = self.state["transaction"]
        self.marker.touch()
        self.record("rollback", "started")
        try:
            target = txn["candidate"] if txn.get("cloned") else txn["old"]
            self.compose(target, ["--profile", "backup", "stop", "migrate", "api", "worker", "web", "postgres", "redis", "backup"])
            self.state["active"] = txn["old"]
            self.save()
            self.readiness(txn["old"], reconcile=True)
        except (ValueError, OSError, subprocess.SubprocessError):
            self.state["restoreRequired"] = True
            self.record("restore_required", "failed")
            print(RECOVERY_STEPS, file=sys.stderr)
            self.compose(txn["old"], ["stop", *SERVICES])
            raise
        self.record("recovered", "succeeded")
        if txn.get("copyStarted"):
            self.retire(self.state.get("failed"))
            self.state["failed"] = txn["candidate"]
        self.finish()

    def finish(self):
        """Closes the transaction in one write, then reopens the site."""
        self.state.pop("transaction")
        self.state.pop("restoreRequired", None)
        self.save()
        try:
            self.marker.unlink(missing_ok=True)
            self.retire_live_path()
            self.sweep()
            self.publish()
        except (OSError, ValueError, subprocess.SubprocessError):
            pass  # The outcome is saved. The next tick reopens the site, sweeps and publishes.

    def stage(self, version):
        """The verified release files, or None when their origin cannot be proven."""
        bundle = self.root / "releases" / version
        try:
            if not bundle.exists():
                self.record("verify", "started", version=version)
                stage_release(bundle, version)
                # The next run uses this updater, so it has to start on this host.
                self.run([sys.executable, str(bundle / "self-host" / "updater.py"), "--help"], timeout=30,
                         env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"})
                self.record("verify", "succeeded", version=version)
            return json.loads((bundle / "release.json").read_text())
        except (OSError, ValueError, KeyError, subprocess.SubprocessError):
            shutil.rmtree(bundle, ignore_errors=True)
            self.record("release_unverified", "blocked", version=version)
            return None

    def automatic_release(self, releases):
        """The newest release past the waiting period, or an urgent one before it."""
        for item in releases:
            if item["version"] in self.state.get("attempted", []):
                return None  # Only something newer than a release that failed here is tried.
            if now() >= datetime.fromisoformat(item["published"]) + WAIT:
                return item
            info = self.stage(item["version"])
            if info and info["urgent"]:
                return item
            if info and self.state.get("waiting") != item["version"]:
                self.state["waiting"] = item["version"]
                self.record("release_wait", "blocked", version=item["version"])
        return None

    def new_generation(self, version):
        suffix = uuid.uuid4().hex[:16]
        return {"version": version, "volume": f"{self.project}_pg_{suffix}",
                "redisVolume": f"{self.project}_redis_{suffix}"}

    def migrate(self, generation):
        self.compose(generation, ["up", "--no-deps", "--force-recreate", "--exit-code-from", "migrate", "migrate"])

    def restore(self, dump):
        """Loads a decrypted database dump into new volumes. The replaced data is kept as a copy."""
        # Unbuffered: pg_restore inherits the file position, which a buffered seek may not move.
        with dump.open("rb", buffering=0) as stream:
            if stream.read(5) != b"PGDMP":
                raise ValueError("invalid_dump")
            stream.seek(0)
            interrupted = self.state.pop("transaction", None)
            old = interrupted["old"] if interrupted else self.state["active"]
            if interrupted and interrupted.get("copyStarted"):
                self.retire(self.state.get("failed"))
                self.state["failed"] = interrupted["candidate"]
            candidate = self.new_generation(old["version"])
            txn = self.state["transaction"] = {"old": old, "candidate": candidate, "trigger": "manual",
                                               "maintenance": True, "copyStarted": True, "cloned": True}
            self.state.pop("restoreRequired", None)
            self.save()
            self.marker.touch()
            self.record("restore", "started")
            try:
                self.compose(old, ["--profile", "backup", "stop", "migrate", "api", "worker", "web", "postgres", "redis", "backup"])
                for field in ("volume", "redisVolume"):
                    self.run(["docker", "volume", "create", candidate[field]])
                self.database_ready(candidate)
                self.pg("CREATE ROLE facilitu_app NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;"
                        " GRANT facilitu_app TO CURRENT_USER;", candidate)
                self.compose(candidate, ["exec", "-T", "postgres", "sh", "-c",
                             'exec pg_restore --exit-on-error -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
                             stdin=stream, timeout=3600)
                self.migrate(candidate)
                self.readiness(candidate, reconcile=True)
            except (OSError, ValueError, subprocess.SubprocessError):
                self.record("restore", "failed")
                self.recover()
                raise ValueError("restore_failed") from None
            self.record("restored", "succeeded")
            self.retire(self.state.get("failed"))
            self.state["failed"] = txn["old"]
            self.state["active"] = candidate
            self.finish()

    def update(self, candidate_release, trigger):
        old = self.state["active"]
        version = candidate_release["version"]
        if version_tuple(version) <= version_tuple(old["version"]):
            raise ValueError("invalid_version")
        if self.stage(version) is None:
            return
        candidate = self.new_generation(version)
        txn = self.state["transaction"] = {"old": old, "candidate": candidate, "trigger": trigger}
        try:
            allocated = 1024 * sum(
                int(self.compose(old, ["exec", "-T", service, "du", "-sk", directory]).stdout.split()[0])
                for service, directory in (("postgres", "/var/lib/postgresql"), ("redis", "/data"))
            )
            if self.disk_free() < allocated * 2 + 6 * GIB:
                self.record("disk_low", "blocked")
                return
            self.backup()
            self.record("pull", "started")
            self.publish(current=candidate_release)
            self.compose(candidate, ["pull", "api", "migrate", "web", "worker"], timeout=3600)
            self.record("pull", "succeeded")
            if self.disk_free() < allocated * 2 + GIB:
                self.record("disk_low", "blocked")
                return
            self.state.setdefault("attempted", []).append(version)
            txn["maintenance"] = True
            self.save()
            self.marker.touch()
            self.record("snapshot", "started")
            self.publish(current=candidate_release)
            self.compose(old, ["stop", "api", "worker"])
            if self.config.get("backupEnabled"):
                self.compose(old, ["--profile", "backup", "stop", "backup"])
            postgres_image = self.compose(old, ["images", "-q", "postgres"]).stdout.decode().strip()
            if not re.fullmatch(r"(?:sha256:)?[a-f0-9]{12,64}", postgres_image):
                raise ValueError("missing_database_image")
            self.compose(old, ["stop", "postgres", "redis"])
            txn["copyStarted"] = True
            self.save()
            for field in ("volume", "redisVolume"):
                self.run(["docker", "volume", "create", candidate[field]])
                self.run(["docker", "run", "--rm", "--network", "none",
                          "--mount", f'type=volume,src={old[field]},dst=/source,readonly',
                          "--mount", f'type=volume,src={candidate[field]},dst=/target',
                          "--entrypoint", "/bin/sh", postgres_image,
                          "-ec", "cp -a /source/. /target/"], timeout=1800)
            txn["cloned"] = True
            self.record("snapshot", "succeeded")
            self.record("migrate", "started")
            self.database_ready(candidate)
            self.publish(current=candidate_release)
            self.migrate(candidate)
            self.record("migrate", "succeeded")
            self.record("health", "started")
            self.readiness(candidate, reconcile=True)
            self.record("health", "succeeded")
            self.record("updated", "succeeded")
            self.retire(self.state.get("previous"), self.state.pop("failed", None))
            self.state["active"] = candidate
            self.state["previous"] = old
            self.finish()
        except (OSError, ValueError, subprocess.SubprocessError):
            if self.state.get("result") == "started":
                self.record(self.state["phase"], "failed")
            self.record("update_failed", "failed")
            if txn.get("maintenance"):
                self.recover()
        finally:
            if "transaction" in self.state and not txn.get("maintenance"):
                self.state.pop("transaction")
                self.save()

    def slot_due(self, due, scheduled, automatic):
        """Whether an update time passed since the last look, including while the server was off."""
        schedule = f"{scheduled} {automatic}"
        if self.state.get("schedule") != schedule:
            # A changed schedule starts at its next local time, never right away.
            self.state.update(schedule=schedule, slot=iso(now().replace(microsecond=0)))
            self.save()
            return False
        if not automatic or not due or due[0] <= self.state["slot"]:
            return False
        self.state["slot"] = due[0]
        self.save()
        return True

    def tick(self):
        txn = self.state.get("transaction")
        if txn:
            if self.state.get("restoreRequired"):
                return
            if txn.get("maintenance"):
                self.recover()
            else:
                self.record("interrupted", "failed")
                self.state.pop("transaction")
                self.save()
            return
        if self.marker.exists():
            # Crash after committing the healthy generation and before reopening writes.
            self.marker.unlink()
        self.refresh_backup_receipt()
        self.sweep()
        data = json.loads(self.pg(
            'SELECT json_build_object(\'auto\',"autoUpdate",\'time\',"updateTime",\'request\',"updateRequest")'
            ' FROM "InstanceSettings" WHERE id=1;'
        ))
        due, next_run = latest_due(now().replace(microsecond=0), self.zone, data["time"])
        scheduled = self.slot_due(due, data["time"], data["auto"])
        checked = self.state.get("checkedAt")
        reachable = True
        if data["request"] or scheduled or not checked or now() - datetime.fromisoformat(checked) > timedelta(hours=1):
            try:
                self.state["releases"] = newer_releases(self.state["active"]["version"])
            except (OSError, ValueError, KeyError):
                self.state["releases"] = []
                reachable = False
            self.state["checkedAt"] = iso(now())
            self.save()
        releases = [item for item in self.state.get("releases", [])
                    if version_tuple(item["version"]) > version_tuple(self.state["active"]["version"])]
        self.publish(next_run if data["auto"] else None, releases[0] if releases else None)
        if data["request"]:
            self.pg('UPDATE "InstanceSettings" SET "updateRequest"=NULL WHERE id=1;')
        if not data["request"] and not scheduled:
            return
        if not reachable:
            self.record("release_unavailable", "blocked")
        elif releases and not self.backup_ready():
            self.record("no_backup", "blocked")
        elif data["request"] and releases:
            self.update(releases[0], "manual")
        elif scheduled:
            candidate = self.automatic_release(releases)
            if candidate:
                self.update(candidate, "automatic")


def acquire(lock, wait):
    """The timer gives way to a running command; a person's command waits for a short tick."""
    for remaining in range(wait, -1, -1):
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return
        except BlockingIOError:
            if not remaining:
                sys.exit("Another Facilitu host operation is running. Try again when it finishes.")
            time.sleep(1)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("tick", "recover", "backup", "start", "finish-setup", "discard-failed", "restore"))
    parser.add_argument("dump", type=Path, nargs="?")
    parser.add_argument("--root", type=Path, default=Path("/var/lib/facilitu"))
    options = parser.parse_args()
    os.umask(0o077)
    with (options.root / "update.lock").open("a") as lock:
        acquire(lock, 0 if options.action == "tick" else 90)
        host = Updater(options.root)
        if options.action == "tick":
            host.tick()
        elif options.action == "backup":
            if host.state.get("transaction"):
                raise ValueError("update_in_progress")
            host.backup()
            host.config["backupEnabled"] = True
            atomic_json(host.root / "config.json", host.config)
            host.publish()
        elif options.action == "restore":
            if not options.dump:
                parser.error("restore needs the path of a decrypted facilitu.dump")
            host.restore(options.dump)
        elif options.action == "start":
            if host.state.get("transaction"):
                raise ValueError("update_in_progress")
            host.readiness(host.state["active"])
        elif options.action == "finish-setup":
            token = host.root / "bootstrap-token"
            if not token.exists():
                return
            if host.state.get("transaction") or host.pg('SELECT count(*) FROM "InstanceSettings" WHERE "ownerUserId" IS NOT NULL;') != "1":
                raise ValueError("owner_not_ready")
            config = host.root / "instance.env"
            replacement = config.with_suffix(".new")
            replacement.write_text("\n".join(line for line in config.read_text().splitlines()
                                               if not line.startswith("BOOTSTRAP_TOKEN=")) + "\n")
            os.replace(replacement, config)
            host.readiness(host.state["active"])
            token.unlink()
        elif options.action == "discard-failed":
            if host.state.get("transaction") or not host.backup_ready() or host.pg("SELECT 1;") != "1":
                raise ValueError("no_verified_recovery")
            host.retire(host.state.pop("failed", None))
            host.save()
            host.sweep()
            host.publish()
        elif host.state.get("transaction"):
            host.recover()


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, ValueError, subprocess.SubprocessError) as error:
        # Only our own codes are printed: other messages may quote commands or configuration.
        code = str(error) if re.fullmatch(r"[a-z_]{1,40}", str(error)) else type(error).__name__
        sys.exit(f"Facilitu updater stopped ({code}). Check the history in the instance panel.")
