import os
import stat
import sys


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


if __name__ == "__main__":
    remove_owned_root(3, 4, sys.argv[1], int(sys.argv[2]), int(sys.argv[3]))
