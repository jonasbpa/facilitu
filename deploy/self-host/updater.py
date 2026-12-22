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

from release import fetch, newer_releases, stage_release, version_tuple


UTC = timezone.utc
WAIT = timedelta(days=3)
BACKUP_AGE = timedelta(hours=36)
BACKUP_BUSY = 3  # db-backup's exit code while another run holds its lock.
BACKUP_TURNS = 400  # Ten seconds each, longer than the hour a run may take.
LOG_MAX = 1000
LOG_AGE = timedelta(days=30)
SERVICES = ("api", "worker", "web")
COPIES = ("previous", "failed")
RECOVERY_STEPS = """The update failed and the previous version could not be restarted.
Facilitu stays in maintenance and every data copy is kept. On this server:
  1. Check free disk space and that Docker is running (df -h, systemctl status docker).
  2. Run: sudo facilitu-host recover
  3. If it fails again, run: sudo systemctl restart docker
     Then run: sudo facilitu-host recover
  4. If it still fails, open the latest verified backup on the computer that holds its key,
     copy facilitu.dump here and run: sudo facilitu-host restore facilitu.dump
Do not delete any Docker volume first."""
COPY_CONTENTS = {
    "previous": "the data as it was before the last update",
    "failed": "a copy made for an update that failed. The data it came from is still in use or kept",
    "replaced": "everything recorded until {since}, when a restore or use-copy replaced it. Whatever is not "
                "in the data in use now exists only here and in your backups",
}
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


def read_config(path):
    config = json.loads(path.read_text())
    if not isinstance(config, dict) or not {"project", "timezone"} <= config.keys():
        raise ValueError("invalid_config")
    return config


class Updater:
    def __init__(self, root):
        self.root = root
        self.state_path = root / "state.json"
        self.events_path = root / "events.json"
        self.marker = root / "public" / "maintenance"
        self.stopped = root / "public" / "stopped"
        # firewall.py leaves this after loading its rules, and a boot clears it.
        self.firewall_loaded = Path("/run/facilitu-firewall.lock")
        self.host_files = int(os.environ.get("FACILITU_HOST_FILES", "0"))
        self.state = json.loads(self.state_path.read_text())
        self.config = self.load_config()
        self.zone = ZoneInfo(self.config["timezone"])
        self.project = self.config["project"]
        if not re.fullmatch(r"[a-z0-9][a-z0-9_-]{0,35}", self.project):
            raise ValueError("invalid_project")
        if "liveToken" not in self.state:
            self.state["liveToken"] = secrets.token_hex(24)
            self.save()

    def load_config(self):
        """The configuration, or the copy firewall.py keeps of it. The copy also replaces a damaged file."""
        path, copy = self.root / "config.json", self.root / "config.last.json"
        try:
            return read_config(path)
        except (OSError, ValueError):
            try:
                config = read_config(copy)
            except (OSError, ValueError):
                raise ValueError("config_unreadable") from None
        try:
            if path.exists():
                shutil.copyfile(path, self.root / "config.damaged.json")
            atomic_json(path, config)
        except OSError:
            pass  # A full disk: the copy still serves this run.
        return config

    def save(self):
        atomic_json(self.state_path, self.state)

    def bundle(self, version):
        version_tuple(version)
        return self.root / "releases" / version

    def link(self, name, target):
        temporary = self.root / f"{name}.new"
        temporary.unlink(missing_ok=True)
        temporary.symlink_to(target)
        os.replace(temporary, self.root / name)

    def link_current(self):
        """Points facilitu-host at the active release. Returns whether it pointed elsewhere."""
        target, current = self.bundle(self.state["active"]["version"]), self.root / "current"
        if current.is_symlink() and Path(os.readlink(current)) == target:
            return False
        self.link("current", target)
        return True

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
        bundle = self.bundle(generation["version"])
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
        protected = bundle / "self-host" / "compose.host.yml"
        if protected.exists() and re.search(r"^REDIS_PASSWORD=.", (self.root / "instance.env").read_text(), re.MULTILINE):
            args += ["-f", str(protected)]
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

    def note(self, *event, **details):
        """Records on the way to a recovery, which must go on even when the disk takes no writes."""
        try:
            self.record(*event, **details)
        except OSError:
            pass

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
            "recovery": [{"kind": kind, "version": copy["version"], "id": self.copy_id(copy),
                          **({"since": copy["replacedAt"]} if "replacedAt" in copy else {})} for kind, copy in self.copies()]
            + [{"kind": "retained", "version": item["version"]} for item in self.state.get("retired", [])],
            "hostFilesOutdated": self.host_files < max(
                self.host_files_of(self.state["active"]["version"])["version"], self.state.get("hostFilesNeeded", 0)),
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
            stamps = re.findall(r"\bfacilitu-(\d{8}T\d{6}Z)(?:\.r[0-9]+)?\.tar\.zst\.age\.sha256\s*$", listing, re.MULTILINE)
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

    def run_backup(self):
        """Makes one backup. The container may be busy with its own, such as the one it starts with."""
        for remaining in range(BACKUP_TURNS, -1, -1):
            try:
                self.compose(self.state["active"],
                             ["--profile", "backup", "exec", "-T", "backup", "db-backup", "backup"], timeout=3600)
                return
            except subprocess.CalledProcessError as error:
                if error.returncode != BACKUP_BUSY or not remaining:
                    raise
                time.sleep(10)

    def backup(self):
        self.record("backup", "started", "backup")
        try:
            self.compose(self.state["active"], ["--profile", "backup", "up", "-d", "--wait", "backup"])
            self.run_backup()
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
            try:
                self.compose(generation, ["--profile", "backup", "up", "-d", "--wait", "backup"])
            except subprocess.SubprocessError:
                # Not a reason to keep the site closed. Updates wait until a backup works again.
                self.state.pop("lastBackup", None)
                self.record("no_backup", "blocked", "backup")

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
            pins = json.loads((self.bundle(version) / "pins.json").read_text())
        except FileNotFoundError:
            return set()
        return {service["image"] for service in pins["services"].values() if "image" in service}

    def sweep(self):
        """Deletes superseded copies. Whatever cannot be deleted yet stays listed and is retried."""
        protected = [self.state["active"], *(copy for _, copy in self.copies())]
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
                shutil.rmtree(self.bundle(copy["version"]), ignore_errors=True)
            self.state["retired"].remove(copy)
            self.save()

    def retire(self, *copies):
        self.state.setdefault("retired", []).extend(copy for copy in copies if copy)

    @staticmethod
    def copy_id(copy):
        return copy["volume"].rpartition("_")[2]

    def copies(self):
        """Every copy a person can go back to. Replaced data goes only through discard-copy."""
        return [(kind, self.state[kind]) for kind in COPIES if self.state.get(kind)] + [
            ("replaced", copy) for copy in self.state.get("replaced", [])]

    def find_copy(self, copy_id):
        for kind, copy in self.copies():
            if self.copy_id(copy) == copy_id:
                return kind, copy
        raise ValueError("unknown_copy")

    def drop_copy(self, kind, copy):
        if kind == "replaced":
            self.state["replaced"].remove(copy)
        else:
            self.state.pop(kind)

    def keep_replaced(self, generation):
        """Data that people used until now. No update, restore or sweep may delete it."""
        self.state.setdefault("replaced", []).append({**generation, "replacedAt": iso(now().replace(microsecond=0))})

    def attempt(self, args, timeout=300):
        try:
            return self.run(args, timeout=timeout).stdout.decode()
        except (OSError, subprocess.SubprocessError):
            return ""

    def clear_containers(self):
        """Removes every container of this project. The data is in named volumes.

        Not through Compose, which needs a file written first and trusts the recorded state. After a
        full disk Docker may list a dead container as running, and Compose then never starts it.
        """
        listed = self.attempt(["docker", "ps", "-aq", "--filter", f"label=com.docker.compose.project={self.project}"]).split()
        if listed:
            self.attempt(["docker", "stop", *listed])
            self.attempt(["docker", "rm", "-f", *listed])

    @staticmethod
    def copier(volume):
        """The container that fills this volume. It outlives an updater that stops halfway."""
        return f"{volume}_copy"

    def drop_partial_copy(self, txn):
        """Deletes a loaded dump or half a copy, which only repeats data that exists elsewhere.

        That frees the space the old database may need, so it comes before any write. A copy that
        cannot be deleted now must not keep the old version from starting: the next recovery tries
        again, and after a successful one the sweep does.
        """
        if not txn.get("copyStarted") or txn.get("dropped"):
            return
        for field in ("volume", "redisVolume"):
            self.attempt(["docker", "rm", "-f", self.copier(txn["candidate"][field])])
        if not txn.get("unwanted") and txn.get("kind") != "restore" and txn.get("cloned") and self.disk_free() >= GIB:
            return
        # Remembered: a failed deletion may leave half of it, which must never be offered as a copy.
        txn["unwanted"] = True
        try:
            self.remove_generation_volumes(txn["candidate"])
        except (OSError, subprocess.SubprocessError):
            return
        txn["dropped"] = True

    def keep_candidate(self, txn):
        """Files what an unfinished transaction leaves behind: a usable copy, or one to delete."""
        if not txn.get("copyStarted") or txn.get("dropped"):
            return
        if txn.get("unwanted") or not txn.get("cloned") or txn.get("kind") == "restore":
            self.retire(txn["candidate"])
        else:
            self.retire(self.state.get("failed"))
            self.state["failed"] = txn["candidate"]

    def recover(self):
        txn = self.state["transaction"]
        alerted = self.state.get("restoreRequired") or self.stopped.exists()
        try:
            self.clear_containers()
            self.drop_partial_copy(txn)
            self.marker.touch()
            self.record("rollback", "started")
            self.state["active"] = txn["old"]
            self.save()
            self.readiness(txn["old"], reconcile=True)
            self.record("recovered", "succeeded")
        except (ValueError, OSError, subprocess.SubprocessError):
            self.state["restoreRequired"] = True
            try:
                self.stopped.touch()
            except OSError:
                pass  # The maintenance page is still there.
            self.note("restore_required", "failed")
            print(RECOVERY_STEPS, file=sys.stderr)
            if not alerted:
                self.alert()
            try:
                self.compose(txn["old"], ["stop", *SERVICES])
            except (OSError, subprocess.SubprocessError):
                pass  # The first failure is the one worth reporting.
            raise
        self.keep_candidate(txn)
        self.finish()

    def alert(self):
        """Fails the backup's health check, so the person hears about it without opening the site."""
        try:
            match = re.search(r"^HC_PING_URL=[\"']?(https://[^\s\"']+)", (self.root / "backup.env").read_text(), re.MULTILINE)
            if match:
                fetch(match[1].rstrip("/") + "/fail")
        except (OSError, ValueError):
            pass  # The address is a credential, so nothing about it is recorded.

    def finish(self):
        """Closes the transaction in one write, then reopens the site."""
        self.state.pop("transaction")
        self.state.pop("restoreRequired", None)
        self.save()
        try:
            self.link_current()
            self.stopped.unlink(missing_ok=True)
            self.marker.unlink(missing_ok=True)
            self.retire_live_path()
            self.sweep()
            self.publish()
        except (OSError, ValueError, subprocess.SubprocessError):
            pass  # The outcome is saved. The next tick reopens the site, sweeps and publishes.

    def stage(self, version):
        """The verified release files, or None when their origin cannot be proven."""
        bundle = self.bundle(version)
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

    def host_files_of(self, version):
        """The launcher and unit version a release brings, and the oldest one it can run with."""
        try:
            data = json.loads((self.bundle(version) / "self-host" / "host-files.json").read_text())
            return {"version": int(data["version"]), "required": int(data["required"])}
        except (OSError, ValueError, KeyError):
            return {"version": 0, "required": 0}

    def host_files_ready(self, version):
        files = self.host_files_of(version)
        if self.host_files >= files["required"]:
            return True
        self.link("host-files", self.bundle(version) / "self-host")
        self.state["hostFilesNeeded"] = files["version"]
        self.record("host_files_required", "blocked", version=version)
        return False

    def refresh_firewall(self):
        """Applies the active release's rules once: after an update, a return to a kept copy, or a boot
        that could not load them. That one is recorded even when the first new try works."""
        version = self.state["active"]["version"]
        missing = not self.firewall_loaded.exists()
        if self.state.get("firewall") == version and not missing:
            # A person may have repaired the last failure, so the next one is news again.
            if self.state.pop("firewallFailed", None):
                self.save()
            return
        failure = "boot" if missing else version
        known = self.state.get("firewallFailed") == failure
        if missing and not known:
            self.note("firewall", "failed", "admin")
        try:
            self.run(["systemctl", "restart", "facilitu-firewall.service"], timeout=120)
        except (OSError, subprocess.SubprocessError):
            if not known:
                self.state["firewallFailed"] = failure
                if missing:
                    self.save()
                    self.alert()
                else:
                    self.record("firewall", "failed", "admin")
            return
        self.state.pop("firewallFailed", None)
        self.state["firewall"] = version
        self.save()

    def volume_bytes(self, generation, field="volume"):
        mountpoint = self.run(["docker", "volume", "inspect", "-f", "{{.Mountpoint}}", generation[field]],
                              timeout=30).stdout.decode().strip()
        return 1024 * int(self.run(["du", "-sk", mountpoint], timeout=600).stdout.split()[0])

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
            interrupted = self.state.get("transaction")
            old = interrupted["old"] if interrupted else self.state["active"]
            # A dump is compressed, and loading it also writes indexes and the transaction log.
            if self.disk_free() < max(self.volume_bytes(old), 8 * dump.stat().st_size) + 3 * GIB:
                self.record("disk_low", "blocked", "backup")
                raise ValueError("disk_low")
            if interrupted:
                self.keep_candidate(interrupted)
            candidate = self.new_generation(old["version"])
            self.state["transaction"] = {"kind": "restore", "old": old, "candidate": candidate, "trigger": "manual",
                                         "maintenance": True, "copyStarted": True, "cloned": True}
            self.state.pop("restoreRequired", None)
            self.save()
            self.marker.touch()
            self.stopped.unlink(missing_ok=True)
            self.record("restore", "started")
            try:
                self.clear_containers()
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
                self.note("restore", "failed")
                self.recover()
                raise ValueError("restore_failed") from None
            self.record("restored", "succeeded")
            self.keep_replaced(old)
            self.state["active"] = candidate
            self.finish()

    def use_copy(self, copy_id):
        """Makes a kept copy the data in use. The data it replaces is kept the same way."""
        kind, copy = self.find_copy(copy_id)
        old = self.state["active"]
        candidate = {key: value for key, value in copy.items() if key != "replacedAt"}
        self.state["transaction"] = {"kind": "use-copy", "old": old, "candidate": candidate, "trigger": "manual",
                                     "maintenance": True}
        self.save()
        self.marker.touch()
        self.record("use_copy", "started")
        try:
            self.clear_containers()
            self.readiness(candidate, reconcile=True)
        except (OSError, ValueError, subprocess.SubprocessError):
            self.note("use_copy", "failed")
            self.recover()
            raise ValueError("use_copy_failed") from None
        self.record("copy_in_use", "succeeded")
        self.drop_copy(kind, copy)
        self.keep_replaced(old)
        self.state["active"] = candidate
        self.finish()

    def describe_copy(self, kind, copy):
        since = copy.get("replacedAt")
        local = datetime.fromisoformat(since).astimezone(self.zone).strftime("%Y-%m-%d %H:%M") if since else ""
        contents = COPY_CONTENTS[kind].format(since=local)
        return f"{self.copy_id(copy)}  {kind}  version {copy['version']}: {contents}."

    def discard_copy(self, copy_id, confirmed):
        kind, copy = self.find_copy(copy_id)
        print(self.describe_copy(kind, copy))
        if not confirmed:
            print(f"Nothing was deleted. To delete it for good: sudo facilitu-host discard-copy {copy_id} --confirm")
            return
        self.pg("SELECT 1;")  # Stops here unless the data in use answers.
        self.drop_copy(kind, copy)
        self.retire(copy)
        self.record("copy_discarded", "succeeded", "admin", copy["version"])
        self.sweep()
        self.publish()
        print("Deleted.")

    def update(self, candidate_release, trigger):
        old = self.state["active"]
        version = candidate_release["version"]
        if version_tuple(version) <= version_tuple(old["version"]):
            raise ValueError("invalid_version")
        if self.stage(version) is None or not self.host_files_ready(version):
            return
        candidate = self.new_generation(version)
        txn = self.state["transaction"] = {"old": old, "candidate": candidate, "trigger": trigger}
        try:
            allocated = self.volume_bytes(old) + self.volume_bytes(old, "redisVolume")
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
                self.run(["docker", "run", "--rm", "--name", self.copier(candidate[field]), "--network", "none",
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
                self.note(self.state["phase"], "failed")
            self.note("update_failed", "failed")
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
        # Crash after committing the healthy generation and before reopening writes.
        self.stopped.unlink(missing_ok=True)
        self.marker.unlink(missing_ok=True)
        self.refresh_firewall()
        if self.host_files >= self.state.get("hostFilesNeeded", 0):
            self.state.pop("hostFilesNeeded", None)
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
        paused = bool(self.state.get("replaced"))
        self.publish(next_run if data["auto"] and not paused else None, releases[0] if releases else None)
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
        elif scheduled and paused:
            if releases:
                self.record("copy_waiting", "blocked")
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
    parser.add_argument("action", choices=("tick", "recover", "backup", "start", "finish-setup", "restore",
                                           "copies", "use-copy", "discard-copy"))
    parser.add_argument("target", nargs="?", help="dump file or copy id")
    parser.add_argument("--confirm", action="store_true")
    parser.add_argument("--root", type=Path, default=Path("/var/lib/facilitu"))
    options = parser.parse_args()
    os.umask(0o077)
    with (options.root / "update.lock").open("a") as lock:
        acquire(lock, 0 if options.action == "tick" else 90)
        host = Updater(options.root)
        if host.link_current():
            # The last run stopped between saving a new active release and pointing here.
            lock.close()
            os.execv("/bin/bash", ["bash", str(host.root / "current" / "self-host" / "host.sh"), *sys.argv[1:]])
        if options.action == "tick":
            host.tick()
        elif options.action == "backup":
            if host.state.get("transaction"):
                raise ValueError("update_in_progress")
            host.backup()
            # Read again: the administration network may have changed during the backup.
            host.config = {**json.loads((host.root / "config.json").read_text()), "backupEnabled": True}
            atomic_json(host.root / "config.json", host.config)
            atomic_json(host.root / "config.last.json", host.config)
            host.publish()
        elif options.action == "restore":
            if not options.target:
                parser.error("restore needs the path of a decrypted facilitu.dump")
            host.restore(Path(options.target))
        elif options.action == "copies":
            print("\n".join(host.describe_copy(*item) for item in host.copies()) or "No copies are kept.")
        elif options.action in ("use-copy", "discard-copy"):
            if host.state.get("transaction"):
                raise ValueError("update_in_progress")
            if options.action == "use-copy":
                host.use_copy(options.target)
            else:
                host.discard_copy(options.target, options.confirm)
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
        elif host.state.get("transaction"):
            host.recover()


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, ValueError, subprocess.SubprocessError) as error:
        # Only our own codes are printed: other messages may quote commands or configuration.
        code = str(error) if re.fullmatch(r"[a-z_]{1,40}", str(error)) else type(error).__name__
        # The last word of our own command names the service, and nothing in it is private.
        step = str(error.cmd[-1]) if isinstance(error, (subprocess.CalledProcessError, subprocess.TimeoutExpired)) else ""
        code += f" at {step}" if re.fullmatch(r"[a-z-]{1,20}", step) else ""
        sys.exit(f"Facilitu updater stopped ({code}). Check the history in the instance panel.")
