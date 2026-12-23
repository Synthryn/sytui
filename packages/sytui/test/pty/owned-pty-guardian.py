"""Test-only owning guardian for Node-PTY test applications (POSIX).

Usage: owned-pty-guardian.py --control SOCKET -- FILE [ARG...]

Node-PTY runs this guardian as its direct child. The guardian forks the real app
onto an inner PTY with the pinned-child primitives from drag-pty-smoke.py and
keeps the app's leader unreaped (WNOWAIT) until the final group cleanup, so no
signal ever targets a PID that something else may already have reaped. Bytes are
proxied between the outer PTY (stdin/stdout) and the inner PTY; the outer size
is mirrored. Cancellation (SIGHUP/SIGTERM/SIGINT, outer PTY loss, or a
"terminate" control command) tears down the app's whole process group before the
guardian exits. Control is a private, bounded line protocol on a Unix socket:
stop, continue, terminate; each is acknowledged with "ok" after it took effect
(terminate: after the final group cleanup and reap).
"""

import errno
import fcntl
import importlib.util
import os
import select
import signal
import socket
import struct
import sys
import termios
import tty
from pathlib import Path

_spec = importlib.util.spec_from_file_location(
    "drag_pty_smoke", Path(__file__).resolve().with_name("drag-pty-smoke.py")
)
owner = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(owner)

CANCEL_SIGNALS = (signal.SIGHUP, *owner.OWNER_CANCEL_SIGNALS)
MAX_COMMAND_BYTES = 32
JOB_CONTROL = {"stop": signal.SIGTSTP, "continue": signal.SIGCONT}
READ_BYTES = 65536
DRAIN_BYTES = 1 << 20


def cancel_on_hangup(signum, _frame):
    raise owner.OwnerCancelled(signum)


def parse_arguments(argv):
    if len(argv) < 5 or argv[1] != "--control" or argv[3] != "--":
        raise SystemExit("usage: owned-pty-guardian.py --control SOCKET -- FILE [ARG...]")
    return argv[2], argv[4:]


def copy_window_size(source_fd, target_fd):
    try:
        size = fcntl.ioctl(source_fd, termios.TIOCGWINSZ, struct.pack("HHHH", 0, 0, 0, 0))
        fcntl.ioctl(target_fd, termios.TIOCSWINSZ, size)
    except OSError:
        pass


def write_all(fd, data):
    view = memoryview(data)
    while view:
        view = view[os.write(fd, view) :]


def leader_status(child):
    """Return ('exit', code) or ('signal', number) while pinning the leader, or None."""
    try:
        info = os.waitid(os.P_PID, child, os.WEXITED | os.WNOHANG | os.WNOWAIT)
    except ChildProcessError:
        return None
    if not owner.is_termination(info, child):
        return None
    return ("exit" if info.si_code == os.CLD_EXITED else "signal", info.si_status)


def listen(path):
    listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    listener.bind(path)
    os.chmod(path, 0o600)
    listener.listen(4)
    listener.setblocking(False)
    return listener


def handle_command(connection, child, terminate_acks):
    """Answer one bounded command; a terminate keeps its connection for the final ACK."""
    try:
        data = connection.recv(MAX_COMMAND_BYTES + 1)
    except OSError:
        connection.close()
        return
    command = data.strip().decode("ascii", "replace") if len(data) <= MAX_COMMAND_BYTES else ""
    if command == "terminate":
        terminate_acks.append(connection)
        return
    reply = b"error\n"
    if command in JOB_CONTROL:
        try:
            os.kill(child, JOB_CONTROL[command])
            reply = b"ok\n"
        except ProcessLookupError:
            reply = b"gone\n"
    try:
        connection.sendall(reply)
    except OSError:
        pass
    connection.close()


def proxy(child, master, listener, winch):
    """Pump bytes and control until the app leader exits or a terminate arrives.

    Output the outer reader is not taking waits here, and the app's terminal fills behind it.
    Input, sizes and commands keep flowing meanwhile, as they do on a terminal of its own.
    """
    pending_input = bytearray()
    pending_output = b""
    terminate_acks = []
    connections = []
    os.set_blocking(master, False)
    os.set_blocking(1, False)
    master_open = True
    while owner.child_exit_status(child) is None and not terminate_acks:
        if winch[0]:
            winch[0] = False
            copy_window_size(0, master)
        readers = [0, listener, *connections]
        if master_open and not pending_output:
            readers.append(master)
        writers = [1] if pending_output else []
        if pending_input and master_open:
            writers.append(master)
        ready_read, ready_write, _ = select.select(readers, writers, [], 0.05)
        for source in ready_read:
            if source == 0:
                try:
                    data = os.read(0, READ_BYTES)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    data = b""
                if not data:
                    raise owner.OwnerCancelled(signal.SIGHUP)
                pending_input += data
            elif source == master:
                try:
                    data = os.read(master, READ_BYTES)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    data = b""
                pending_output = data
                master_open = bool(data)
            elif source is listener:
                connection, _ = listener.accept()
                connection.setblocking(True)
                connections.append(connection)
            else:
                connections.remove(source)
                handle_command(source, child, terminate_acks)
        if master in ready_write:
            try:
                del pending_input[: os.write(master, pending_input)]
            except BlockingIOError:
                pass
        if 1 in ready_write:
            try:
                pending_output = pending_output[os.write(1, pending_output) :]
            except BlockingIOError:
                pass
    os.set_blocking(1, True)
    write_all(1, pending_output)
    drain(master, master_open)
    for connection in connections:
        connection.close()
    return terminate_acks


def drain(master, master_open):
    """Forward everything already written to the terminal, however slowly this process runs.

    The master is non-blocking, so a read that would block means nothing is left; the
    byte limit stops a descendant that never stops writing.
    """
    drained = 0
    while master_open and drained < DRAIN_BYTES:
        try:
            data = os.read(master, READ_BYTES)
        except OSError:
            return
        if not data:
            return
        write_all(1, data)
        drained += len(data)


def run(control_path, command):
    owner.require_cleanup_capabilities()
    owner.install_owner_cancellation()
    signal.signal(signal.SIGHUP, cancel_on_hangup)
    winch = [False]
    signal.signal(signal.SIGWINCH, lambda *_: winch.__setitem__(0, True))
    # SIGHUP is deferred like the owner signals until the protected region owns the child.
    signal.pthread_sigmask(signal.SIG_BLOCK, [signal.SIGHUP])
    tty.setraw(0, termios.TCSANOW)
    listener = listen(control_path)
    release_read, release_write = os.pipe()

    def child_main():
        os.close(release_write)
        signal.signal(signal.SIGHUP, signal.SIG_DFL)
        signal.pthread_sigmask(signal.SIG_SETMASK, [])
        if os.read(release_read, 1) != b"x":
            os._exit(127)
        os.close(release_read)
        os.execvp(command[0], command)

    child, master, mask = owner.fork_owned_pty(child_main)
    os.close(release_read)
    terminate_acks = []
    final = None
    try:
        signal.pthread_sigmask(signal.SIG_SETMASK, mask)
        signal.pthread_sigmask(signal.SIG_UNBLOCK, [signal.SIGHUP])
        copy_window_size(0, master)
        # Release the exec only once the inner terminal has its final size.
        write_all(release_write, b"x")
        os.close(release_write)
        terminate_acks = proxy(child, master, listener, winch)
    except owner.OwnerCancelled:
        pass
    finally:
        signal.pthread_sigmask(signal.SIG_BLOCK, CANCEL_SIGNALS)
        final = leader_status(child)
        try:
            owner.cleanup_owned_child(child, master)
        finally:
            for connection in terminate_acks:
                try:
                    connection.sendall(b"ok\n")
                    connection.close()
                except OSError:
                    pass
            listener.close()
            try:
                os.unlink(control_path)
            except OSError:
                pass
    return final


def main():
    control_path, command = parse_arguments(sys.argv)
    try:
        final = run(control_path, command)
    except RuntimeError as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(2) from None
    if final is None:
        raise SystemExit(143)
    kind, value = final
    if kind == "signal":
        signal.signal(value, signal.SIG_DFL)
        signal.pthread_sigmask(signal.SIG_UNBLOCK, [value])
        os.kill(os.getpid(), value)
    raise SystemExit(value)


if __name__ == "__main__":
    main()
