#!/usr/bin/env python3
"""Run a command as a child subreaper that reaps every orphan beneath it.

A CI container's first process is `tail -f /dev/null`, which never waits. A grandchild whose parent
exited first (a vitest worker killed after its file, with its compiler server and `sh` helpers) is
adopted by it, and once it exits it stays a zombie that still counts against the container's
process limit. Run beneath this wrapper, orphans are adopted here and reaped.
"""

import ctypes
import os
import signal
import sys

PR_SET_CHILD_SUBREAPER = 36

if len(sys.argv) < 2:
    sys.exit("usage: subreaper.py <command> [args...]")

if sys.platform == "linux":
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(PR_SET_CHILD_SUBREAPER, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "prctl(PR_SET_CHILD_SUBREAPER) failed")

main = os.fork()
if main == 0:
    try:
        os.execvp(sys.argv[1], sys.argv[1:])
    except OSError as error:
        sys.stderr.write(f"subreaper: cannot run {sys.argv[1]}: {error.strerror}\n")
        os._exit(127)

for name in ("SIGINT", "SIGTERM", "SIGHUP"):
    signal.signal(getattr(signal, name), lambda number, _frame: os.kill(main, number))

status = 1
while True:
    try:
        pid, raw = os.waitpid(-1, 0)
    except InterruptedError:
        continue
    except ChildProcessError:
        break
    if pid == main:
        status = os.waitstatus_to_exitcode(raw)
        break

# Reap orphans that already exited; any still running outlive this wrapper like a normal orphan.
try:
    while os.waitpid(-1, os.WNOHANG)[0] != 0:
        pass
except ChildProcessError:
    pass
sys.exit(status if status >= 0 else 128 - status)
