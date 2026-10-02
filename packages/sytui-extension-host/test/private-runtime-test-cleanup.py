import os
import re
import stat
import sys


RUNTIME_NAME = re.compile(r"^sytui-node-worker-(\d+)-[A-Za-z0-9]+$")
QUARANTINE_NAME = re.compile(
    r"^sytui-node-worker-quarantine-(\d+)-[A-Za-z0-9_-]+-[A-Za-z0-9]+$"
)


def same_directory(actual, expected):
    return stat.S_ISDIR(actual.st_mode) and (actual.st_dev, actual.st_ino) == (
        expected.st_dev,
        expected.st_ino,
    )


def remove_contents(directory_fd):
    directory = os.fstat(directory_fd)
    if not stat.S_ISDIR(directory.st_mode):
        raise RuntimeError("private runtime test cleanup descriptor is not a directory")
    os.fchmod(directory_fd, 0o700)
    for name in os.listdir(directory_fd):
        entry = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
        if stat.S_ISDIR(entry.st_mode):
            child_fd = os.open(
                name,
                os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
                dir_fd=directory_fd,
            )
            try:
                child = os.fstat(child_fd)
                if not same_directory(child, entry):
                    raise RuntimeError("private runtime test directory changed during cleanup")
                remove_contents(child_fd)
                current = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
                if not same_directory(current, child):
                    raise RuntimeError("private runtime test directory changed during cleanup")
                os.rmdir(name, dir_fd=directory_fd)
            finally:
                os.close(child_fd)
        else:
            os.unlink(name, dir_fd=directory_fd)


def remove_owned_root(parent_fd, root_fd, name, device, inode):
    root = os.fstat(root_fd)
    entry = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
    if not stat.S_ISDIR(root.st_mode) or (root.st_dev, root.st_ino) != (device, inode):
        raise RuntimeError("private runtime test root identity changed")
    if not same_directory(entry, root):
        raise RuntimeError("private runtime test root identity changed")
    remove_contents(root_fd)
    entry = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
    if not same_directory(entry, root):
        raise RuntimeError("private runtime test root identity changed")
    os.rmdir(name, dir_fd=parent_fd)


def remove_owned_directory(parent_fd, name):
    if name in (".", "..") or os.path.basename(name) != name:
        raise RuntimeError("private runtime cleanup received a non-child name")
    try:
        entry = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
    except FileNotFoundError:
        return False
    if not stat.S_ISDIR(entry.st_mode):
        return False
    child_fd = os.open(
        name,
        os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW,
        dir_fd=parent_fd,
    )
    try:
        child = os.fstat(child_fd)
        if not same_directory(child, entry):
            raise RuntimeError("private runtime child changed during cleanup")
        remove_contents(child_fd)
        current = os.stat(name, dir_fd=parent_fd, follow_symlinks=False)
        if not same_directory(current, child):
            raise RuntimeError("private runtime child changed during cleanup")
        os.rmdir(name, dir_fd=parent_fd)
    finally:
        os.close(child_fd)
    return True


def remove_owned_orphan(root_fd, name, owner_pid, device, inode):
    root = os.fstat(root_fd)
    if not stat.S_ISDIR(root.st_mode) or (root.st_dev, root.st_ino) != (device, inode):
        raise RuntimeError("private runtime cleanup root identity changed")
    match = RUNTIME_NAME.fullmatch(name)
    if match is None or match.group(1) != owner_pid:
        raise RuntimeError("private runtime cleanup received an invalid orphan name")
    try:
        orphan = os.stat(name, dir_fd=root_fd, follow_symlinks=False)
    except FileNotFoundError:
        pass
    else:
        if not stat.S_ISDIR(orphan.st_mode) or not remove_owned_directory(root_fd, name):
            return
    for entry in os.listdir(root_fd):
        quarantine = QUARANTINE_NAME.fullmatch(entry)
        if quarantine is not None and quarantine.group(1) == owner_pid:
            remove_owned_directory(root_fd, entry)


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "remove-owned-orphan":
        if len(sys.argv) != 6:
            raise RuntimeError("private runtime cleanup arguments are invalid")
        remove_owned_orphan(
            3,
            sys.argv[2],
            sys.argv[3],
            int(sys.argv[4]),
            int(sys.argv[5]),
        )
    elif len(sys.argv) == 4:
        remove_owned_root(3, 4, sys.argv[1], int(sys.argv[2]), int(sys.argv[3]))
    else:
        raise RuntimeError("private runtime cleanup arguments are invalid")
