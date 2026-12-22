import unittest
from datetime import datetime, timezone
from unittest.mock import patch
from zoneinfo import ZoneInfo

from release import version_tuple
from updater import Updater, latest_due


class ScheduleTest(unittest.TestCase):
    def test_late_start_catches_up_on_local_date(self):
        due, upcoming = latest_due(
            datetime(2026, 12, 21, 15, tzinfo=timezone.utc), ZoneInfo("America/Sao_Paulo"), "03:00"
        )
        self.assertEqual(due, ("2026-12-21T06:00:00Z", "2026-12-21"))
        self.assertEqual(upcoming, "2026-12-22T06:00:00Z")

    def test_skipped_time_runs_at_first_valid_local_minute(self):
        due, _ = latest_due(
            datetime(2026, 3, 8, 12, tzinfo=timezone.utc), ZoneInfo("America/New_York"), "02:30"
        )
        self.assertEqual(due, ("2026-03-08T07:00:00Z", "2026-03-08"))

    def test_repeated_time_keeps_first_occurrence(self):
        due, _ = latest_due(
            datetime(2026, 11, 1, 12, tzinfo=timezone.utc), ZoneInfo("America/New_York"), "01:30"
        )
        self.assertEqual(due, ("2026-11-01T05:30:00Z", "2026-11-01"))

    def test_rejects_invalid_time_and_unstable_release(self):
        with self.assertRaises(ValueError):
            latest_due(datetime.now(timezone.utc), ZoneInfo("UTC"), "24:00")
        with self.assertRaises(ValueError):
            version_tuple("1.2.3-rc.0")
        self.assertGreater(version_tuple("1.10.0"), version_tuple("1.9.9"))

    @patch("updater.subprocess.run")
    def test_passes_pinned_version_to_compose(self, run):
        Updater.run(["docker", "compose", "config"], env={"FACILITU_VERSION": "1.2.3"})
        self.assertEqual(run.call_args.kwargs["env"], {"FACILITU_VERSION": "1.2.3"})
