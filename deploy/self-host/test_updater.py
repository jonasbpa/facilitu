import errno
import json
from pathlib import Path
import re
import subprocess
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch
from zoneinfo import ZoneInfo

import release
import updater
from release import version_tuple
from updater import GIB, Updater, iso, latest_due


NIGHT = datetime(2026, 7, 2, 6, 0, tzinfo=timezone.utc)  # 03:00 in São Paulo
HOST = Path(__file__).parent


def published(version, days=10):
    return {"version": version, "published": iso(NIGHT - timedelta(days=days)), "notes": ""}


class ScheduleTest(unittest.TestCase):
    def due(self, instant, scheduled="03:00", zone="America/Sao_Paulo"):
        return latest_due(datetime.fromisoformat(instant), ZoneInfo(zone), scheduled)

    def test_due_until_the_next_local_date(self):
        due, following = self.due("2026-07-02T05:59:00+00:00")
        self.assertEqual(due, ("2026-07-01T06:00:00Z", "2026-07-01"))
        self.assertEqual(following, "2026-07-02T06:00:00Z")
        self.assertEqual(self.due("2026-07-02T06:00:00+00:00")[0], ("2026-07-02T06:00:00Z", "2026-07-02"))

    def test_midnight_uses_the_server_time_zone(self):
        due, following = self.due("2026-07-02T03:30:00+00:00", "00:00")
        self.assertEqual(due, ("2026-07-02T03:00:00Z", "2026-07-02"))
        self.assertEqual(following, "2026-07-03T03:00:00Z")

    def test_skipped_wall_time_runs_at_the_next_valid_minute(self):
        self.assertEqual(self.due("2018-11-04T04:00:00+00:00", "00:30")[0], ("2018-11-04T03:00:00Z", "2018-11-04"))

    def test_repeated_wall_time_runs_once_per_date(self):
        zone = "America/New_York"
        self.assertEqual(self.due("2026-11-01T06:35:00+00:00", "01:30", zone)[0], ("2026-11-01T05:30:00Z", "2026-11-01"))


class ReleaseTest(unittest.TestCase):
    def test_semantic_version_is_not_lexical_or_prerelease(self):
        with self.assertRaises(ValueError):
            version_tuple("1.2.3-rc.0")
        self.assertGreater(version_tuple("1.10.0"), version_tuple("1.9.9"))

    def test_only_newer_stable_published_releases_are_offered(self):
        def item(tag, draft=False, prerelease=False):
            return {"tag_name": tag, "draft": draft, "prerelease": prerelease,
                    "published_at": "2026-07-01T00:00:00Z", "body": None}
        listing = [item("v1.9.0"), item("v1.10.0"), item("v2.0.0", draft=True), item("v2.0.1", prerelease=True),
                   item("v3.0.0-rc.1"), item("w9.9.9"), item("v1.0.0")]
        with patch.object(release, "public_api", return_value=listing):
            self.assertEqual([entry["version"] for entry in release.newer_releases("1.0.0")], ["1.10.0", "1.9.0"])


class FakeHost(Updater):
    """The real state machine over a scripted Docker."""

    def __init__(self, root, clock):
        self.calls, self.done, self.fail, self.clock = [], [], None, clock
        self.settings = {"auto": True, "time": "03:00", "request": None}
        self.free = 100 * GIB
        self.containers = "c1 c2"
        super().__init__(root)
        self.firewall_loaded = root / "firewall.lock"
        self.firewall_loaded.touch()

    def run(self, args, input=None, stdin=None, timeout=900, env=None):
        text = " ".join(map(str, args))
        self.calls.append(text)
        if self.fail and (code := self.fail(text)):
            raise subprocess.CalledProcessError(int(code), args)
        self.done.append(text)
        query = (input or b"").decode()
        output = ""
        if "docker info" in text:
            output = "/"
        elif text.startswith("docker ps -aq"):
            # Another project's container shares the server.
            ours = "label=com.docker.compose.project=drill" in args
            output = self.containers if ours else f"{self.containers} other"
        elif "volume inspect" in text:
            output = "/volumes/" + args[-1]
        elif text.startswith("du -sk "):
            output = "1024 /data"
        elif " images -q postgres" in text:
            output = "a" * 12
        elif "volume ls" in text:
            output = "\n".join(self.volumes())
        elif "json_build_object" in query:
            output = json.dumps(self.settings)
        if 'SET "updateRequest"=NULL' in query:
            self.settings["request"] = None
        return subprocess.CompletedProcess(args, 0, output.encode(), b"")

    def volumes(self):
        kept = {"drill_pg_initial", "drill_redis_initial"}
        for call in self.done:
            if match := re.search(r"volume create (\S+)", call):
                kept.add(match[1])
            if match := re.search(r"volume rm (\S+)", call):
                kept.discard(match[1])
        return kept

    def disk_free(self):
        return self.free


class StateTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.clock = [NIGHT - timedelta(hours=5)]
        self.releases, self.urgent, self.verified = [], set(), []
        (self.root / "public").mkdir()
        (self.root / "releases").mkdir()
        self.bundle(self.root / "releases" / "1.0.0", "1.0.0")
        updater.atomic_json(self.root / "config.json",
                            {"project": "drill", "timezone": "America/Sao_Paulo", "backupEnabled": True})
        updater.atomic_json(self.root / "state.json", {
            "active": {"version": "1.0.0", "volume": "drill_pg_initial", "redisVolume": "drill_redis_initial"},
            "backupCheckedAt": iso(NIGHT + timedelta(days=30)), "lastBackup": iso(NIGHT - timedelta(hours=8)),
        })
        for target, value in (("now", lambda: self.clock[0]), ("stage_release", self.stage_release),
                              ("newer_releases", lambda _version: list(self.releases))):
            patcher = patch.object(updater, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        patcher = patch.object(updater.time, "sleep")
        patcher.start()
        self.addCleanup(patcher.stop)
        (self.root / "instance.env").write_text("POSTGRES_USER=facilitu\n")
        self.required = {}
        self.host = FakeHost(self.root, self.clock)
        self.host.tick()
        self.dump = self.root / "facilitu.dump"
        self.dump.write_bytes(b"PGDMP fixture")

    def bundle(self, path, version):
        (path / "self-host").mkdir(parents=True)
        required = getattr(self, "required", {}).get(version)
        if required:
            updater.atomic_json(path / "self-host" / "host-files.json", {"version": required, "required": required})
        updater.atomic_json(path / "pins.json", {"services": {"api": {"image": f"api@{version}"}}})
        updater.atomic_json(path / "release.json", {"version": version, "urgent": version in self.urgent})

    def stage_release(self, path, version):
        if version == "unverified":
            raise ValueError("missing_provenance")
        self.verified.append(version)
        self.bundle(path, version)

    def at_night(self, day=0):
        self.clock[0] = NIGHT + timedelta(days=day, minutes=1)
        self.host.tick()

    def codes(self):
        return [event["code"] for event in json.loads((self.root / "events.json").read_text())]

    @property
    def version(self):
        return json.loads((self.root / "state.json").read_text())["active"]["version"]

    def test_updates_at_night_and_keeps_the_previous_copy(self):
        self.releases = [published("1.1.0")]
        self.at_night()
        self.assertEqual(self.version, "1.1.0")
        self.assertEqual(self.host.state["previous"]["volume"], "drill_pg_initial")
        self.assertFalse(self.host.marker.exists())
        self.assertNotIn("transaction", self.host.state)
        steps = [code for code in self.codes() if code in ("verify", "backup", "pull", "snapshot", "migrate", "health", "updated")]
        self.assertEqual(list(dict.fromkeys(steps)), ["verify", "backup", "pull", "snapshot", "migrate", "health", "updated"])

    def test_writers_stop_and_maintenance_starts_before_the_copy(self):
        self.releases = [published("1.1.0")]
        self.at_night()
        calls = self.host.calls
        stop = next(i for i, call in enumerate(calls) if call.endswith("stop api worker"))
        copy = next(i for i, call in enumerate(calls) if "cp -a" in call)
        self.assertLess(stop, copy)
        self.assertIn("src=drill_pg_initial,dst=/source,readonly", calls[copy])

    def test_failed_migration_returns_to_the_untouched_volume(self):
        self.releases = [published("1.1.0")]
        self.host.fail = lambda text: "exit-code-from migrate" in text
        self.at_night()
        self.assertEqual(self.host.state["active"]["volume"], "drill_pg_initial")
        self.assertEqual(self.host.state["phase"], "recovered")
        self.assertEqual(self.host.state["failed"]["version"], "1.1.0")
        self.assertFalse(self.host.marker.exists())
        self.host.fail = None
        self.host.state["lastBackup"] = iso(NIGHT + timedelta(hours=20))
        self.at_night(1)
        self.assertEqual(self.version, "1.0.0", "a failed release is never retried automatically")
        self.releases.insert(0, published("1.1.1"))
        self.host.state["lastBackup"] = iso(NIGHT + timedelta(days=1, hours=20))
        self.at_night(2)
        self.assertEqual(self.version, "1.1.1", "a newer release may still install")
        self.assertNotIn("failed", self.host.state)

    def test_a_failed_recovery_keeps_every_copy_and_the_site_closed(self):
        self.releases = [published("1.1.0")]
        self.host.fail = lambda text: "exit-code-from migrate" in text or "health/ready" in text
        with self.assertRaises(subprocess.SubprocessError):
            self.at_night()
        self.assertTrue(self.host.state["restoreRequired"])
        self.assertTrue(self.host.marker.exists())
        self.assertFalse([call for call in self.host.calls if "volume rm" in call])
        self.host.fail = None
        before = len(self.host.calls)
        self.at_night(1)
        self.assertEqual(len(self.host.calls), before, "only a person continues from here")
        self.host.recover()
        self.assertEqual(self.host.state["phase"], "recovered")
        self.assertFalse(self.host.marker.exists())

    def test_resumes_recovery_after_a_crash(self):
        old = self.host.state["active"]
        self.host.state["transaction"] = {
            "old": old, "maintenance": True, "copyStarted": True, "trigger": "automatic",
            "candidate": {"version": "1.0.0", "volume": "drill_pg_new", "redisVolume": "drill_redis_new"}}
        self.host.save()
        FakeHost(self.root, self.clock).tick()
        state = json.loads((self.root / "state.json").read_text())
        self.assertEqual(state["active"], old)
        self.assertNotIn("transaction", state)

    def test_restores_a_dump_after_recovery_failed_and_keeps_the_replaced_data(self):
        self.releases = [published("1.1.0")]
        self.host.fail = lambda text: "exit-code-from migrate" in text or "health/ready" in text
        with self.assertRaises(subprocess.SubprocessError):
            self.at_night()
        self.host.fail = None
        self.dump.write_bytes(b"not a dump")
        with self.assertRaises(ValueError):
            self.host.restore(self.dump)
        self.assertTrue(self.host.state["restoreRequired"], "a wrong file changes nothing")
        self.dump.write_bytes(b"PGDMP fixture")
        self.host.restore(self.dump)
        self.assertEqual(self.version, "1.0.0")
        self.assertNotEqual(self.host.state["active"]["volume"], "drill_pg_initial")
        self.assertEqual(self.host.state["failed"]["version"], "1.1.0")
        self.assert_original_kept()
        self.assertFalse(self.host.marker.exists())
        self.assertFalse(self.host.stopped.exists())

    def assert_original_kept(self):
        self.assertIn("drill_pg_initial", [copy["volume"] for copy in self.host.state["replaced"]])
        self.assertIn("drill_pg_initial", self.host.volumes())

    def update_by_hand(self):
        self.releases = [published("1.1.0")]
        self.host.settings["request"] = "2026-07-02T06:02:00"
        self.host.tick()

    def test_a_second_restore_keeps_the_data_replaced_by_the_first(self):
        self.host.restore(self.dump)
        second = self.host.state["active"]["volume"]
        self.host.restore(self.dump)
        self.assert_original_kept()
        self.assertIn(second, self.host.volumes())

    def test_a_failed_second_restore_keeps_the_data_replaced_by_the_first(self):
        self.host.restore(self.dump)
        active = self.host.state["active"]
        self.host.fail = lambda text: "pg_restore" in text
        with self.assertRaises(ValueError):
            self.host.restore(self.dump)
        self.assertEqual(self.host.state["active"], active)
        self.assert_original_kept()

    def test_an_update_keeps_the_data_replaced_by_a_restore(self):
        self.host.restore(self.dump)
        self.update_by_hand()
        self.assertEqual(self.version, "1.1.0")
        self.assert_original_kept()

    def test_a_failed_update_keeps_the_data_replaced_by_a_restore(self):
        self.host.restore(self.dump)
        self.host.fail = lambda text: "exit-code-from migrate" in text
        self.update_by_hand()
        self.assertEqual(self.host.state["phase"], "recovered")
        self.assertEqual(self.host.state["failed"]["version"], "1.1.0")
        self.assert_original_kept()

    def test_automatic_updates_wait_until_a_person_discards_the_replaced_data(self):
        self.host.restore(self.dump)
        self.releases = [published("1.1.0")]
        self.at_night()
        self.assertEqual(self.version, "1.0.0")
        self.assertEqual(self.codes()[-1], "copy_waiting")
        with patch("builtins.print") as output:
            self.host.discard_copy("initial", False)
            self.assertIn("everything recorded until 2026-07-0", output.call_args_list[0][0][0])
            self.assert_original_kept()
            self.host.discard_copy("initial", True)
        self.assertNotIn("drill_pg_initial", self.host.volumes())
        self.host.state["lastBackup"] = iso(NIGHT + timedelta(hours=20))
        self.at_night(1)
        self.assertEqual(self.version, "1.1.0")

    def test_returns_to_a_kept_copy_and_keeps_the_data_it_replaces(self):
        self.update_by_hand()
        updated = self.host.state["active"]["volume"]
        with self.assertRaises(ValueError):
            self.host.use_copy("unknown")
        self.host.use_copy("initial")
        self.assertEqual(self.host.state["active"],
                         {"version": "1.0.0", "volume": "drill_pg_initial", "redisVolume": "drill_redis_initial"})
        self.assertNotIn("previous", self.host.state)
        self.assertEqual(self.host.state["replaced"][0]["volume"], updated)
        self.assertEqual((self.root / "current").resolve(), (self.root / "releases" / "1.0.0").resolve())
        self.assertFalse(self.host.marker.exists())

    def test_a_copy_that_does_not_start_changes_nothing(self):
        self.update_by_hand()
        active = self.host.state["active"]
        failing = iter([True])
        self.host.fail = lambda text: "health/ready" in text and next(failing, False)
        with self.assertRaises(ValueError):
            self.host.use_copy("initial")
        self.assertEqual(self.host.state["active"], active)
        self.assertEqual(self.host.state["previous"]["volume"], "drill_pg_initial")
        self.assertFalse([call for call in self.host.calls if "volume rm" in call])

    def test_a_restore_without_space_stops_before_closing_the_site(self):
        self.host.free = 2 * GIB
        before = len(self.host.calls)
        with self.assertRaisesRegex(ValueError, "disk_low"):
            self.host.restore(self.dump)
        self.assertFalse([call for call in self.host.calls[before:] if " stop " in call or "volume create" in call])
        self.assertNotIn("transaction", self.host.state)

    def test_a_failed_restore_frees_its_space_before_the_old_database_starts(self):
        self.host.fail = lambda text: "pg_restore" in text
        before = len(self.host.calls)
        with self.assertRaises(ValueError):
            self.host.restore(self.dump)
        calls = self.host.calls[before:]
        removed = next(i for i, call in enumerate(calls) if "volume rm drill_pg_" in call)
        started = max(i for i, call in enumerate(calls) if call.endswith("up -d --wait postgres redis"))
        self.assertLess(removed, started)
        self.assertEqual(self.host.volumes(), {"drill_pg_initial", "drill_redis_initial"})
        self.assertNotIn("failed", self.host.state)

    def test_a_failed_recovery_changes_the_public_message_and_alerts_once(self):
        (self.root / "backup.env").write_text("BACKUP_TARGET=x\nHC_PING_URL=https://ping.example.test/id\n")
        self.releases = [published("1.1.0")]
        self.host.fail = lambda text: "exit-code-from migrate" in text or "health/ready" in text
        with patch.object(updater, "fetch") as ping:
            with self.assertRaises(subprocess.SubprocessError):
                self.at_night()
            self.assertTrue(self.host.stopped.exists())
            with self.assertRaises(subprocess.SubprocessError):
                self.host.recover()
        ping.assert_called_once_with("https://ping.example.test/id/fail")

    def fill_disk(self, freed_by):
        """No write succeeds from the first copied byte until freed_by() is true."""
        real = updater.atomic_json

        def write(path, data):
            if any("cp -a" in call for call in self.host.calls) and not freed_by():
                raise OSError(errno.ENOSPC, "No space left on device")
            real(path, data)
        patcher = patch.object(updater, "atomic_json", write)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.host.fail = lambda text: "cp -a" in text

    def test_a_full_disk_is_freed_before_the_first_write_of_a_recovery(self):
        self.releases = [published("1.1.0")]
        self.fill_disk(lambda: any("volume rm drill_pg_" in call for call in self.host.done))
        self.at_night()
        self.assertEqual(self.host.state["phase"], "recovered")
        self.assertEqual(self.host.volumes(), {"drill_pg_initial", "drill_redis_initial"})
        self.assertFalse(self.host.marker.exists())
        self.assertFalse(self.host.stopped.exists())

    def test_a_disk_that_stays_full_changes_the_message_and_alerts_once(self):
        (self.root / "backup.env").write_text("HC_PING_URL=https://ping.example.test/id\n")
        self.releases = [published("1.1.0")]
        freed = []
        self.fill_disk(lambda: freed)
        with patch.object(updater, "fetch") as ping:
            with self.assertRaises(OSError):
                self.at_night()
            self.assertTrue(self.host.stopped.exists())
            # Nothing could be saved, so the timer starts from the file on disk each time.
            with self.assertRaises(OSError):
                self.restarted().tick()
        ping.assert_called_once_with("https://ping.example.test/id/fail")
        self.assertTrue(self.host.stopped.exists())
        freed.append(True)
        self.restarted().tick()
        self.assertEqual(self.host.state["phase"], "recovered")
        self.assertEqual(self.host.state["active"]["volume"], "drill_pg_initial")
        self.assertNotIn("transaction", self.host.state)
        self.assertFalse(self.host.stopped.exists())
        self.assertFalse(self.host.marker.exists())

    def restarted(self):
        """The next run of the updater: only the files and the Docker state remain."""
        previous, self.host = self.host, FakeHost(self.root, self.clock)
        self.host.calls, self.host.done, self.host.fail = previous.calls, previous.done, previous.fail
        return self.host

    def lose_container_state(self, also=lambda text: False):
        """Docker lists dead containers as running, and Compose starts only what it creates."""
        stale = [True]

        def fail(text):
            if text == "docker rm -f c1 c2":
                stale.clear()
            return also(text) or bool(stale and self.host.marker.exists() and " up -d --wait" in text)
        self.host.fail = fail

    def test_recovers_when_docker_lost_the_state_of_the_containers(self):
        self.lose_container_state(also=lambda text: "exit-code-from migrate" in text)
        self.update_by_hand()
        self.assertEqual(self.host.state["phase"], "recovered")
        self.assertEqual(self.host.state["active"]["volume"], "drill_pg_initial")
        self.assertFalse(self.host.marker.exists())

    def test_a_restore_works_when_docker_lost_the_state_of_the_containers(self):
        self.lose_container_state()
        self.host.restore(self.dump)
        self.assertEqual(self.codes()[-1], "restored")
        self.assert_original_kept()

    def test_a_partial_copy_in_use_does_not_stop_the_return_to_the_old_version(self):
        self.releases = [published("1.1.0")]
        self.host.fail = lambda text: "cp -a" in text or "volume rm" in text
        self.at_night()
        self.assertEqual(self.host.state["phase"], "recovered")
        self.assertFalse(self.host.marker.exists())
        partial = self.host.state["retired"][0]["volume"]
        self.assertIn(partial, self.host.volumes())
        self.assertNotIn("failed", self.host.state)
        copier = next(re.search(r"--name (\S+)", call)[1] for call in self.host.calls if "cp -a" in call)
        stopped = self.host.calls.index(f"docker rm -f {copier}")
        self.assertLess(stopped, next(i for i, call in enumerate(self.host.calls) if f"volume rm {partial}" in call))
        self.host.fail = None
        self.host.tick()
        self.assertNotIn(partial, self.host.volumes())
        self.assertEqual(self.host.state["retired"], [])

    def test_a_partial_copy_that_was_not_deleted_is_tried_again_by_each_recovery(self):
        self.releases = [published("1.1.0")]
        # The copy fills the disk, so the old database starts only once it is gone.
        stuck = [True]
        self.host.fail = lambda text: "cp -a" in text or (stuck and "volume rm" in text) or (
            " up -d --wait postgres" in text and self.host.marker.exists()
            and any(volume.startswith("drill_pg_") and volume != "drill_pg_initial" for volume in self.host.volumes()))
        with self.assertRaises(subprocess.SubprocessError):
            self.at_night()
        partial = self.host.state["transaction"]["candidate"]["volume"]
        with self.assertRaises(subprocess.SubprocessError):
            self.host.recover()
        self.assertIn(partial, self.host.volumes())
        stuck.clear()
        self.restarted().recover()
        self.assertEqual(self.host.state["phase"], "recovered")
        self.assertNotIn(partial, self.host.volumes())
        self.assertNotIn("failed", self.host.state)
        self.assertFalse(self.host.stopped.exists())

    def test_a_restore_never_offers_a_partial_copy_that_was_not_deleted(self):
        self.releases = [published("1.1.0")]
        self.host.fail = lambda text: "cp -a" in text or "volume rm" in text or "health/ready" in text
        with self.assertRaises(subprocess.SubprocessError):
            self.at_night()
        partial = self.host.state["transaction"]["candidate"]["volume"]
        self.host.fail = None
        self.host.restore(self.dump)
        self.assertNotIn("failed", self.host.state)
        self.assertNotIn(partial, self.host.volumes())
        self.assert_original_kept()

    def test_a_restore_before_the_recovery_never_offers_half_a_copy(self):
        candidate = self.host.new_generation("1.0.0")
        self.host.run(["docker", "volume", "create", candidate["volume"]])
        self.host.state["transaction"] = {"old": self.host.state["active"], "candidate": candidate,
                                          "maintenance": True, "copyStarted": True, "trigger": "automatic"}
        self.host.restore(self.dump)
        self.assertNotIn("failed", self.host.state)
        self.assertNotIn(candidate["volume"], self.host.volumes())
        self.assert_original_kept()

    def test_a_recovery_touches_only_the_containers_of_its_own_project(self):
        self.host.fail = lambda text: "exit-code-from migrate" in text
        self.update_by_hand()
        self.assertIn("docker rm -f c1 c2", self.host.calls)
        self.assertFalse([call for call in self.host.calls if "other" in call.split()])

    def test_a_backup_service_that_does_not_start_never_keeps_the_site_closed(self):
        self.releases = [published("1.1.0")]
        self.host.fail = lambda text: "exit-code-from migrate" in text or (
            "--wait backup" in text and self.host.marker.exists())
        self.at_night()
        self.assertEqual(self.version, "1.0.0")
        self.assertEqual(self.host.state["phase"], "recovered")
        self.assertFalse(self.host.marker.exists())
        self.assertIn("no_backup", self.codes())
        self.assertFalse(self.host.backup_ready())

    def test_an_update_that_needs_newer_host_files_does_not_start(self):
        self.required["1.1.0"] = 2
        self.host.host_files = 1
        self.update_by_hand()
        self.assertEqual(self.version, "1.0.0")
        self.assertEqual(self.host.state["phase"], "host_files_required")
        self.assertFalse(self.host.marker.exists())
        self.assertFalse([call for call in self.host.calls if "db-backup backup" in call or "volume create" in call])
        self.assertTrue((self.root / "host-files" / "host-files.json").exists())
        self.host.host_files = 2
        self.host.settings["request"] = "2026-07-02T06:12:00"
        self.host.tick()
        self.assertEqual(self.version, "1.1.0")

    def test_applies_the_firewall_of_each_new_active_release_once(self):
        restarts = lambda: self.host.calls.count("systemctl restart facilitu-firewall.service")
        self.assertEqual(restarts(), 1)
        self.update_by_hand()
        self.host.tick()
        self.host.tick()
        self.assertEqual(restarts(), 2)
        self.host.use_copy("initial")
        self.host.tick()
        self.assertEqual(restarts(), 3, "a return to the previous release applies its rules again")

    def test_reports_a_boot_without_firewall_rules_and_loads_them(self):
        restarts = lambda: self.host.calls.count("systemctl restart facilitu-firewall.service")
        self.host.tick()
        self.host.firewall_loaded.unlink()
        self.host.fail = lambda text: "facilitu-firewall" in text
        before = restarts()
        with patch.object(self.host, "alert") as alert:
            self.host.tick()
            self.host.tick()
        self.assertEqual(restarts(), before + 2, "it tries again until the rules load")
        self.assertEqual(self.codes().count("firewall"), 1, "one failure is one line in the history")
        alert.assert_called_once()
        self.host.fail = None
        self.host.tick()
        self.host.firewall_loaded.touch()
        self.host.tick()
        self.assertEqual(restarts(), before + 3)

    def test_records_missing_rules_that_the_first_retry_loads(self):
        self.host.tick()
        self.host.firewall_loaded.unlink()
        with patch.object(self.host, "alert") as alert:
            self.host.tick()
        self.assertEqual(self.codes().count("firewall"), 1)
        alert.assert_not_called()

    def test_reports_a_boot_failure_after_an_earlier_one_was_repaired_by_hand(self):
        self.host.tick()
        with patch.object(self.host, "alert") as alert:
            for failures in (1, 2):
                self.host.fail = lambda text: "facilitu-firewall" in text
                self.host.firewall_loaded.unlink()
                self.host.tick()
                self.assertEqual((self.codes().count("firewall"), alert.call_count), (failures, failures))
                self.host.fail = None
                self.host.firewall_loaded.touch()  # sudo facilitu-host firewall
                self.host.tick()

    def test_reports_and_repairs_a_damaged_configuration(self):
        good = json.loads((self.root / "config.json").read_text())
        for damaged in ('{"adminNet', "[]", "{}", None):
            with self.subTest(damaged):
                (self.root / "events.json").unlink(missing_ok=True)
                updater.atomic_json(self.root / "config.last.json", good)
                (self.root / "config.json").unlink()
                if damaged is not None:
                    (self.root / "config.json").write_text(damaged)
                host = FakeHost(self.root, self.clock)
                host.firewall_loaded.unlink()
                host.fail = lambda text: "facilitu-firewall" in text
                with patch.object(host, "alert") as alert:
                    host.tick()
                alert.assert_called_once()
                self.assertEqual(self.codes().count("firewall"), 1)
                self.assertEqual(json.loads((self.root / "config.json").read_text()), good)
                if damaged is not None:
                    self.assertEqual((self.root / "config.damaged.json").read_text(), damaged)
                host.fail = None
                host.firewall_loaded.touch()
                host.tick()

    def test_a_damaged_configuration_without_a_copy_stops_the_updater(self):
        (self.root / "config.json").write_text('{"adminNet')
        with self.assertRaises(ValueError):
            FakeHost(self.root, self.clock)

    def test_redis_asks_for_a_password_only_where_one_was_generated(self):
        overlay = self.root / "releases" / "1.0.0" / "self-host" / "compose.host.yml"
        overlay.touch()
        self.host.pg("SELECT 1;")
        self.assertNotIn("compose.host.yml", self.host.calls[-1])
        (self.root / "instance.env").write_text("REDIS_PASSWORD=fixture\n")
        self.host.pg("SELECT 1;")
        self.assertIn("compose.host.yml", self.host.calls[-1])

    def test_a_failed_restore_returns_to_the_data_in_use(self):
        self.host.fail = lambda text: "pg_restore" in text
        with self.assertRaises(ValueError):
            self.host.restore(self.dump)
        self.assertEqual(self.host.state["active"]["volume"], "drill_pg_initial")
        self.assertEqual(self.host.state["phase"], "recovered")
        self.assertFalse(self.host.marker.exists())

    def test_no_recent_backup_blocks_with_a_warning(self):
        self.releases = [published("1.1.0")]
        self.host.state["lastBackup"] = iso(NIGHT - timedelta(days=3))
        self.at_night()
        self.assertEqual(self.version, "1.0.0")
        self.assertEqual(self.host.state["phase"], "no_backup")

    def test_a_failed_fresh_backup_changes_nothing_and_is_tried_again(self):
        self.releases = [published("1.1.0")]
        self.host.fail = lambda text: text.endswith("db-backup backup")
        self.at_night()
        self.assertEqual(self.version, "1.0.0")
        self.assertFalse([call for call in self.host.calls if "volume create" in call or call.endswith("stop api worker")])
        self.host.fail = None
        self.host.state["lastBackup"] = iso(NIGHT + timedelta(hours=20))
        self.at_night(1)
        self.assertEqual(self.version, "1.1.0")

    def test_waits_for_the_backup_the_container_started_by_itself(self):
        busy = iter([3, 3])
        self.host.fail = lambda text: text.endswith("db-backup backup") and next(busy, 0)
        self.host.backup()
        self.assertEqual(self.codes()[-1], "backup")
        self.assertIn("lastBackup", self.host.state)
        self.host.fail = lambda text: text.endswith("db-backup backup")
        with self.assertRaises(subprocess.CalledProcessError):
            self.host.backup()
        self.assertEqual(self.codes()[-1], "no_backup")

    def test_recognizes_a_repaired_archive(self):
        self.host.state.pop("backupCheckedAt")
        listing = (b"  90 2026-07-02 05:35:09.000000000 facilitu-20260702T053500Z.r1.tar.zst.age.sha256\n"
                   b"  90 2026-07-01 05:35:09.000000000 facilitu-20260701T053500Z.tar.zst.age.sha256\n")
        with patch.object(self.host, "compose", return_value=subprocess.CompletedProcess([], 0, listing, b"")):
            self.host.refresh_backup_receipt()
        self.assertEqual(self.host.state["lastBackup"], "2026-07-02T05:35:00Z")

    def test_a_failed_restore_keeps_the_copy_of_the_interrupted_update(self):
        self.releases = [published("1.1.0")]
        self.host.fail = lambda text: "exit-code-from migrate" in text or "health/ready" in text
        with self.assertRaises(subprocess.SubprocessError):
            self.at_night()
        interrupted = self.host.state["transaction"]["candidate"]
        self.host.fail = lambda text: "pg_restore" in text
        with self.assertRaises(ValueError):
            self.host.restore(self.dump)
        self.assertEqual(self.host.state["failed"], interrupted)
        self.assertIn(interrupted["volume"], self.host.volumes())
        self.assertEqual(self.host.state["active"]["volume"], "drill_pg_initial")

    def test_waits_three_days_unless_urgent(self):
        self.releases = [published("1.1.0", days=1)]
        self.at_night()
        self.assertEqual(self.version, "1.0.0")
        self.urgent.add("1.1.1")
        self.releases.insert(0, published("1.1.1", days=0))
        self.host.state["lastBackup"] = iso(NIGHT + timedelta(hours=20))
        self.at_night(1)
        self.assertEqual(self.version, "1.1.1")

    def test_frequent_releases_do_not_postpone_an_older_one_forever(self):
        self.releases = [published("1.2.0", days=1), published("1.1.0", days=4)]
        self.at_night()
        self.assertEqual(self.version, "1.1.0")

    def test_an_unverified_release_never_installs(self):
        with patch.object(updater, "stage_release", side_effect=ValueError("missing_provenance")):
            self.releases = [published("1.1.0")]
            self.at_night()
        self.assertEqual(self.version, "1.0.0")
        self.assertEqual(self.host.state["phase"], "release_unverified")
        self.at_night(0.2)
        self.assertEqual(self.version, "1.0.0")

    def test_changing_the_schedule_never_updates_right_away(self):
        self.releases = [published("1.1.0")]
        self.clock[0] = NIGHT - timedelta(hours=1)
        self.host.settings["time"] = "01:00"
        self.host.tick()
        self.assertEqual(self.version, "1.0.0")

    def test_runs_a_time_missed_while_the_server_was_off(self):
        self.releases = [published("1.1.0")]
        self.clock[0] = NIGHT + timedelta(hours=4)
        self.host.tick()
        self.assertEqual(self.version, "1.1.0")

    def test_update_now_runs_with_automatic_updates_off(self):
        self.host.settings.update(auto=False)
        self.releases = [published("1.1.0", days=0)]
        self.at_night()
        self.assertEqual(self.version, "1.0.0")
        self.host.settings["request"] = "2026-07-02T06:02:00"
        self.host.tick()
        self.assertEqual(self.version, "1.1.0")
        self.assertIsNone(self.host.settings["request"])

    def test_keeps_two_generations_and_removes_older_images(self):
        for day, version in enumerate(("1.1.0", "1.2.0")):
            self.releases = [published(version)]
            self.host.state["lastBackup"] = iso(NIGHT + timedelta(days=day - 1, hours=20))
            self.at_night(day)
        self.assertEqual(self.version, "1.2.0")
        self.assertEqual(self.host.state["previous"]["version"], "1.1.0")
        self.assertIn("docker volume rm drill_pg_initial", self.host.calls)
        self.assertIn("docker image rm api@1.0.0", self.host.calls)
        self.assertEqual(self.host.state["retired"], [])

    def test_a_scheduled_backup_does_not_replace_the_last_update_result(self):
        self.releases = [published("1.1.0")]
        self.at_night()
        self.host.record("backup", "succeeded", "backup")
        self.assertEqual(self.host.state["phase"], "updated")

    def test_public_events_carry_no_actor(self):
        self.host.live_events([{"code": "x", "actorId": "person"}])
        path = next((self.root / "public" / ".facilitu" / "live").glob("*/events.json"))
        self.assertNotIn("person", path.read_text())

    def test_every_recorded_code_has_a_label(self):
        codes = set(re.findall(r'(?:record|note)\("([a-z_]+)"', (HOST / "updater.py").read_text(encoding="utf-8")))
        catalog = HOST.parents[1] / "packages/i18n/src/locales/pt-BR/common.json"
        labels = json.loads(catalog.read_text(encoding="utf-8"))["settings"]["instance"]["phases"]
        self.assertEqual(codes - labels.keys(), set())


class ComposeTest(unittest.TestCase):
    @patch("updater.subprocess.run")
    def test_passes_pinned_version_to_compose(self, run):
        Updater.run(["docker", "compose", "config"], env={"FACILITU_VERSION": "1.2.3"})
        self.assertEqual(run.call_args.kwargs["env"], {"FACILITU_VERSION": "1.2.3"})
