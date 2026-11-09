import importlib.util
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, call, patch


spec = importlib.util.spec_from_file_location(
    "delegation", Path(__file__).with_name("ci-cgroup-delegation.py")
)
delegation = importlib.util.module_from_spec(spec)
spec.loader.exec_module(delegation)


class DelegationTests(unittest.TestCase):
    def test_migration_drains_forks_and_tolerates_only_exited_pids(self):
        source = Mock()
        source.read_text.side_effect = ["11\n12\n", "13\n", ""]
        destination = Mock()
        destination.write_text.side_effect = [ProcessLookupError(), None, None]
        delegation.migrate_processes(source, destination)
        self.assertEqual(destination.write_text.call_args_list, [call("11\n"), call("12\n"), call("13\n")])
        self.assertEqual(source.read_text.call_count, 3)

        for error in [PermissionError(), OSError("busy")]:
            source.read_text.side_effect = ["14\n"]
            destination.write_text.side_effect = error
            with self.assertRaises(type(error)):
                delegation.migrate_processes(source, destination)

    def exercise_run(self, consumer_status, remount_status, migration_error=None):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            supervisor = root / "sytui-ci-supervisor"
            control = root / "cgroup.subtree_control"
            control.write_text("")
            events = []

            def migrate(source, destination):
                events.append(("migrate", source, destination, control.read_text()))
                if migration_error is not None and len(events) == 3:
                    raise migration_error

            def run(command, check):
                events.append(tuple(command))
                if command == ["consumer"]:
                    self.assertEqual(control.read_text(), "+memory\n")
                    return subprocess.CompletedProcess(command, consumer_status)
                if command == ["mount", "-t", "proc", "-o", "nosuid,nodev,noexec", "proc", "/proc"]:
                    self.assertTrue(check)
                    return subprocess.CompletedProcess(command, 0)
                self.assertEqual(command[:3], ["mount", "-o", "remount,rw"] if len(events) == 1 else ["mount", "-o", "remount,ro"])
                return subprocess.CompletedProcess(command, remount_status if command[2] == "remount,ro" else 0)

            paths = {
                "/proc/self/cgroup": Mock(read_text=Mock(return_value="0::/\n")),
                "/proc/self/ns/mnt": Mock(readlink=Mock(return_value="mnt:[2]")),
                "/proc/1/ns/mnt": Mock(readlink=Mock(return_value="mnt:[1]")),
            }
            with (
                patch.object(delegation, "ROOT", root),
                patch.object(delegation, "SUPERVISOR", supervisor),
                patch.object(delegation, "Path", side_effect=paths.__getitem__),
                patch.object(delegation.subprocess, "check_output", return_value="cgroup2fs\n"),
                patch.object(delegation.subprocess, "run", side_effect=run),
                patch.object(delegation, "migrate_processes", side_effect=migrate),
            ):
                if migration_error is None:
                    self.assertEqual(delegation.run(["consumer"]), consumer_status)
                else:
                    with self.assertRaises(type(migration_error)):
                        delegation.run(["consumer"])
            self.assertEqual(control.read_text(), "-memory\n")
            self.assertFalse(supervisor.exists())
            self.assertEqual(events[1], ("mount", "-t", "proc", "-o", "nosuid,nodev,noexec", "proc", "/proc"))
            self.assertEqual(events[2], ("migrate", root / "cgroup.procs", supervisor / "cgroup.procs", ""))
            self.assertEqual(events[-2], ("migrate", supervisor / "cgroup.procs", root / "cgroup.procs", "-memory\n"))
            self.assertEqual(events[-1], ("mount", "-o", "remount,ro", str(root)))
            return events

    def test_consumer_status_survives_busy_private_remount(self):
        for status in [0, 17]:
            events = self.exercise_run(status, 32)
            self.assertEqual(events[3], ("consumer",))

    def test_setup_failure_still_restores_processes_and_read_only_mount(self):
        events = self.exercise_run(0, 0, PermissionError("denied"))
        self.assertNotIn(("consumer",), events)

    def test_busy_controller_never_repopulates_root(self):
        root = Mock()
        root.__truediv__ = Mock(return_value=Mock(write_text=Mock(side_effect=OSError("busy"))))
        with patch.object(delegation, "ROOT", root), patch.object(delegation, "migrate_processes") as migrate:
            with self.assertRaises(OSError):
                delegation.restore_cgroup()
            migrate.assert_not_called()


if __name__ == "__main__":
    unittest.main()
