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
import uuid
from zoneinfo import ZoneInfo

from release import release, stage_release, version_tuple


UTC = timezone.utc
WAIT = timedelta(days=3)
BACKUP_AGE = timedelta(hours=36)
LOG_MAX = 1000
LOG_AGE = timedelta(days=30)
SERVICES = ("api", "worker", "web")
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
    def run(args, input=None, timeout=900, env=None):
        return subprocess.run(args, input=input, check=True, capture_output=True, timeout=timeout, env=env)

    def pg(self, query, generation=None):
        return self.compose(
            generation or self.state["active"],
            ["exec", "-T", "postgres", "sh", "-c",
             'exec psql -XqAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"'],
            input=query.encode(), timeout=30,
        ).stdout.decode().strip()

    def record(self, code, result, kind="update"):
        try:
            events = json.loads(self.events_path.read_text())
        except FileNotFoundError:
            events = []
        txn = self.state.get("transaction") or {}
        events.append({
            "id": str(uuid.uuid4()), "type": kind, "result": result, "code": code,
            "createdAt": iso(now()), "fromVersion": txn.get("old", {}).get("version"),
            "toVersion": txn.get("candidate", {}).get("version"), "trigger": txn.get("trigger"),
        })
        events = [event for event in events if event["createdAt"] >= iso(now() - LOG_AGE)][-LOG_MAX:]
        atomic_json(self.events_path, events)
        self.live_events(events)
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
            "recoveryCopies": sum(self.state.get(key) is not None for key in ("previous", "failed", "retained")),
            "recovery": [{"kind": key, "version": self.state[key]["version"]}
                         for key in ("previous", "failed", "retained") if self.state.get(key)],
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
            self.compose(self.state["active"], ["--profile", "backup", "exec", "-T", "backup", "db-backup", "backup"])
            self.compose(self.state["active"], ["--profile", "backup", "exec", "-T", "backup", "db-backup", "list", "daily"])
        except (OSError, subprocess.SubprocessError):
            self.state.pop("lastBackup", None)
            self.record("no_backup", "blocked", "backup")
            raise
        self.state["lastBackup"] = iso(now())
        self.record("backup", "succeeded", "backup")

    def readiness(self, generation, reconcile=False):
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

    def recover(self):
        txn = self.state["transaction"]
        self.marker.touch()
        self.record("rollback", "started")
        try:
            target = txn["candidate"] if txn.get("cloned") else txn["old"]
            self.compose(target, ["--profile", "backup", "stop", "api", "worker", "web", "postgres", "redis", "backup"])
            self.state["active"] = txn["old"]
            self.save()
            self.readiness(txn["old"], reconcile=True)
            self.state["failed"] = txn["candidate"] if txn.get("copyStarted") else None
            self.record("recovered", "succeeded")
            self.publish()
            self.state.pop("transaction")
            self.state.pop("restoreRequired", None)
            self.save()
            self.marker.unlink(missing_ok=True)
            self.retire_live_path()
        except (ValueError, OSError, subprocess.SubprocessError):
            self.state["restoreRequired"] = True
            self.record("restore_required", "failed")
            self.compose(txn["old"], ["stop", *SERVICES])
            raise

    def update(self, candidate_release, trigger):
        old = self.state["active"]
        version = candidate_release["version"]
        if version_tuple(version) <= version_tuple(old["version"]):
            raise ValueError("invalid_version")
        suffix = uuid.uuid4().hex[:16]
        candidate = {"version": version, "volume": f"{self.project}_pg_{suffix}",
                     "redisVolume": f"{self.project}_redis_{suffix}"}
        self.state["transaction"] = {"old": old, "candidate": candidate, "trigger": trigger}
        self.state["lastAttempt"] = version
        self.record("verify", "started")
        bundle = self.root / "releases" / version
        try:
            if not bundle.exists():
                stage_release(bundle, version)
        except (OSError, ValueError, KeyError, subprocess.SubprocessError):
            self.record("release_unverified", "blocked")
            self.state.pop("transaction")
            self.save()
            return
        release_info = json.loads((bundle / "release.json").read_text())
        self.record("verify", "succeeded")
        if trigger == "automatic" and not release_info["urgent"] and now() < datetime.fromisoformat(candidate_release["published"]) + WAIT:
            self.state.pop("lastAttempt", None)
            self.record("release_wait", "blocked")
            self.state.pop("transaction")
            self.save()
            return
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
            self.compose(candidate, ["pull", "api", "migrate", "web", "worker"])
            self.record("pull", "succeeded")
            if self.disk_free() < allocated * 2 + GIB:
                self.record("disk_low", "blocked")
                return
            self.marker.touch()
            self.state["transaction"]["maintenance"] = True
            self.record("snapshot", "started")
            self.publish(current=candidate_release)
            self.compose(old, ["stop", "api", "worker"])
            if self.config.get("backupEnabled"):
                self.compose(old, ["--profile", "backup", "stop", "backup"])
            self.compose(old, ["stop", "postgres", "redis"])
            self.state["transaction"]["copyStarted"] = True
            self.save()
            self.run(["docker", "volume", "create", candidate["volume"]])
            self.run(["docker", "volume", "create", candidate["redisVolume"]])
            postgres_image = self.compose(old, ["images", "-q", "postgres"]).stdout.decode().strip()
            if not re.fullmatch(r"(?:sha256:)?[a-f0-9]{12,64}", postgres_image):
                raise ValueError("missing_database_image")
            for field in ("volume", "redisVolume"):
                self.run(["docker", "run", "--rm", "--network", "none",
                          "--mount", f'type=volume,src={old[field]},dst=/source,readonly',
                          "--mount", f'type=volume,src={candidate[field]},dst=/target',
                          "--entrypoint", "/bin/sh", postgres_image,
                          "-ec", "cp -a /source/. /target/"], timeout=1800)
            self.state["transaction"]["cloned"] = True
            self.record("snapshot", "succeeded")
            self.record("migrate", "started")
            self.compose(candidate, ["up", "-d", "--wait", "postgres", "redis"])
            self.publish(current=candidate_release)
            self.compose(candidate, ["up", "--no-deps", "--force-recreate",
                                     "--exit-code-from", "migrate", "migrate"])
            self.record("migrate", "succeeded")
            self.record("health", "started")
            self.readiness(candidate, reconcile=True)
            self.record("health", "succeeded")
            self.state["active"] = candidate
            older = self.state.get("previous")
            self.state["previous"] = old
            self.record("updated", "succeeded")
            self.publish()
            self.state.pop("transaction")
            self.save()
            self.marker.unlink(missing_ok=True)
            self.retire_live_path()
            if older and older != old and older != candidate:
                try:
                    self.remove_generation_volumes(older)
                except subprocess.SubprocessError:
                    self.state["retained"] = older
                    self.record("copy_retained", "succeeded")
        except (OSError, ValueError, subprocess.SubprocessError):
            if self.state.get("result") == "started":
                self.record(self.state["phase"], "failed")
            self.record("update_failed", "failed")
            if self.state.get("transaction", {}).get("maintenance"):
                self.recover()
        finally:
            txn = self.state.get("transaction")
            if txn and not txn.get("maintenance"):
                self.state.pop("transaction")
                self.save()

    def tick(self):
        txn = self.state.get("transaction")
        if txn:
            if not self.state.get("restoreRequired"):
                self.recover() if txn.get("maintenance") else self.state.pop("transaction")
                self.save()
            return
        if self.marker.exists():
            # Crash after committing the healthy generation and before reopening writes.
            self.marker.unlink()
        self.refresh_backup_receipt()
        data = json.loads(self.pg(
            'SELECT json_build_object(\'auto\',"autoUpdate",\'time\',"updateTime",\'request\',"updateRequest")'
            ' FROM "InstanceSettings" WHERE id=1;'
        ))
        due, next_run = latest_due(now().replace(microsecond=0), self.zone, data["time"])
        candidate = self.state.get("candidate")
        if data["request"] or not self.state.get("checkedAt") or now() - datetime.fromisoformat(self.state["checkedAt"]) > timedelta(hours=1):
            try:
                candidate = release()
                if version_tuple(candidate["version"]) <= version_tuple(self.state["active"]["version"]):
                    candidate = None
            except (OSError, ValueError, KeyError):
                candidate = None
            self.state["candidate"] = candidate
            self.state["checkedAt"] = iso(now())
            self.save()
        self.publish(next_run if data["auto"] else None, candidate)
        if data["request"]:
            self.pg('UPDATE "InstanceSettings" SET "updateRequest"=NULL WHERE id=1;')
        if not candidate or self.state.get("failed") or self.state.get("retained") or (
            not data["request"] and self.state.get("lastAttempt") == candidate["version"]
        ):
            return
        if not self.backup_ready():
            if self.state.get("phase") != "no_backup":
                self.record("no_backup", "blocked", "backup")
            return
        if data["request"]:
            self.update(candidate, "manual")
        elif data["auto"] and due and due[0] >= self.state["installedAt"] and self.state.get("lastAutoDate") != due[1]:
            self.state["lastAutoDate"] = due[1]
            self.save()
            self.update(candidate, "automatic")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("tick", "recover", "backup", "start", "finish-setup", "discard-failed"))
    parser.add_argument("--root", type=Path, default=Path("/var/lib/facilitu"))
    options = parser.parse_args()
    os.umask(0o077)
    with (options.root / "update.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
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
            for field in ("failed", "retained"):
                saved = host.state.get(field)
                if saved and saved not in (host.state["active"], host.state.get("previous")):
                    host.remove_generation_volumes(saved)
                    host.state.pop(field)
                    host.save()
            host.publish()
        elif host.state.get("transaction"):
            host.recover()


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, ValueError, subprocess.SubprocessError):
        sys.exit("Facilitu updater stopped. Check the instance status or the protected host journal.")
