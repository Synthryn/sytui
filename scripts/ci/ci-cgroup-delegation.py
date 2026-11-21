"""Run CI consumers inside a private mount namespace with cgroup memory delegation."""

import subprocess
import sys
from pathlib import Path


ROOT = Path("/sys/fs/cgroup")
SUPERVISOR = ROOT / "sytui-ci-supervisor"


def migrate_processes(source, destination):
    # Re-read: children can fork while their parents are being migrated.
    while True:
        pids = source.read_text().split()
        if not pids:
            return
        for pid in pids:
            try:
                destination.write_text(pid + "\n")
            except ProcessLookupError:
                # cgroup.procs is a snapshot; an exited PID is already drained.
                continue


def restore_cgroup():
    # Disable the domain controller before repopulating Docker's root leaf.
    (ROOT / "cgroup.subtree_control").write_text("-memory\n")
    if SUPERVISOR.exists():
        migrate_processes(SUPERVISOR / "cgroup.procs", ROOT / "cgroup.procs")
        SUPERVISOR.rmdir()


def run(command):
    if Path("/proc/self/cgroup").read_text().strip() != "0::/":
        raise RuntimeError("delegation requires the container's private cgroup namespace")
    filesystem = subprocess.check_output(
        ["stat", "-f", "-c", "%T", str(ROOT)], text=True
    ).strip()
    if filesystem != "cgroup2fs" or (ROOT / "cgroup.subtree_control").read_text().strip():
        raise RuntimeError("delegation requires an unconfigured cgroup v2 root")
    if Path("/proc/self/ns/mnt").readlink() == Path("/proc/1/ns/mnt").readlink():
        raise RuntimeError("delegation requires a private mount namespace")

    subprocess.run(["mount", "-o", "remount,rw", str(ROOT)], check=True)
    try:
        # Nested user namespaces cannot mount proc while Docker's masked submounts remain visible.
        subprocess.run(
            ["mount", "-t", "proc", "-o", "nosuid,nodev,noexec", "proc", "/proc"],
            check=True,
        )
        SUPERVISOR.mkdir()
        migrate_processes(ROOT / "cgroup.procs", SUPERVISOR / "cgroup.procs")
        (ROOT / "cgroup.subtree_control").write_text("+memory\n")
        status = subprocess.run(command, check=False).returncode
        if status != 0:
            # The busy-remount notice below is routine and must not read as the failure.
            print(f"cgroup delegation: consumer exited with status {status}", file=sys.stderr)
        return status
    finally:
        try:
            restore_cgroup()
        finally:
            # A busy private view disappears on exit; later steps retain Docker's RO mount.
            result = subprocess.run(["mount", "-o", "remount,ro", str(ROOT)], check=False)
            if result.returncode != 0:
                print("cgroup read-only remount busy; discarding private mount view", file=sys.stderr)


if __name__ == "__main__":
    sys.exit(run(sys.argv[1:]))
