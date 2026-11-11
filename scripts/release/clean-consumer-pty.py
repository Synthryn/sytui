#!/usr/bin/env python3
"""Drives a SyTUI app under a real PTY for scripts/release/clean-consumer.mjs.

usage: clean-consumer-pty.py <cwd> <node> <entry.js>

Runs the app behind `stty` snapshots, waits for "count: 0", presses Enter, waits for
"count: 1", sends Ctrl+C, then asserts the terminal was restored: termios unchanged, every DEC
private mode and Kitty keyboard push balanced, cursor visible. Prints one JSON summary line.
"""

import json
import os
import pty
import re
import select
import struct
import sys
import termios
import time
import fcntl

TIMEOUT = 30.0
cwd, node, entry = sys.argv[1:4]
script = "; ".join(
    [
        "stty sane",
        "snapshot() { stty -a | sed -e 's/-pendin//' -e 's/pendin//'; }",
        "before=$(snapshot)",
        '"$SYTUI_NODE" "$SYTUI_ENTRY"',
        "status=$?",
        "after=$(snapshot)",
        'if [ "$before" = "$after" ]; then printf "\\nSYTUI_TERMIOS_RESTORED:yes\\n"; else printf "\\nSYTUI_TERMIOS_RESTORED:no\\n"; fi',
        'exit "$status"',
    ]
)

pid, fd = pty.fork()
if pid == 0:
    os.chdir(cwd)
    env = {k: v for k, v in os.environ.items() if k not in ("NO_COLOR", "TMUX", "SSH_CONNECTION")}
    env.update(TERM="xterm-256color", SYTUI_NODE=node, SYTUI_ENTRY=entry)
    os.execvpe("sh", ["sh", "-c", script], env)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 24, 80, 0, 0))

output = ""


def pump(until, label):
    global output
    deadline = time.time() + TIMEOUT
    while not until(output):
        left = deadline - time.time()
        if left <= 0:
            fail(f"timed out waiting for {label}")
        ready, _, _ = select.select([fd], [], [], min(left, 0.2))
        if ready:
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                chunk = b""
            if not chunk:
                return
            output += chunk.decode("utf-8", "replace")


def fail(message):
    try:
        os.kill(pid, 9)
    except OSError:
        pass
    sys.stderr.write(f"clean-consumer PTY: {message}\n{json.dumps(output[-1500:])}\n")
    sys.exit(1)


def visible(text):
    """Visible rows after replaying cursor addressing (CSI H, 2J) and text; other CSI ignored."""
    grid, row, col = {}, 1, 1
    for token in re.finditer(r"\x1b\[([0-9;?<>=:]*)([ -/]*[@-~])|\x1b[78()][0-9A-B]?|(.)", text, re.S):
        params, final, char = token.groups()
        if final == "H":
            nums = [int(n) if n else 1 for n in params.split(";")] + [1, 1]
            row, col = nums[0], nums[1]
        elif final == "J" and params == "2":
            grid = {}
        elif char is not None:
            if char == "\n":
                row, col = row + 1, 1
            elif char == "\r":
                col = 1
            elif char >= " ":
                grid[(row, col)] = char
                col += 1
    rows = sorted({r for r, _ in grid})
    return "\n".join("".join(grid.get((r, c), " ") for c in range(1, 200)).rstrip() for r in rows)


pump(lambda o: "count: 0" in visible(o), "initial frame 'count: 0'")
time.sleep(0.3)
os.write(fd, b"\t")
time.sleep(0.3)
os.write(fd, b"\r")
pump(lambda o: "count: 1" in visible(o), "'count: 1' after pressing Enter")
time.sleep(0.3)
os.write(fd, b"\x03")
pump(lambda o: "SYTUI_TERMIOS_RESTORED:" in o, "exit and termios report")
try:
    _, status = os.waitpid(pid, 0)
except ChildProcessError:
    status = 0

assert_failures = []
if "SYTUI_TERMIOS_RESTORED:yes" not in output:
    assert_failures.append("termios was not restored")
modes = {}
for match in re.finditer(r"\x1b\[\?([0-9;]+)([hl])", output):
    for mode in match.group(1).split(";"):
        modes[mode] = match.group(2)
leaked = sorted(m for m, state in modes.items() if m not in ("7", "25") and state == "h")
if leaked:
    assert_failures.append(f"DEC private modes left enabled: {leaked}")
if modes.get("25", "h") != "h":
    assert_failures.append("cursor left hidden")
pushes = len(re.findall(r"\x1b\[>[0-9]*u", output))
pops = len(re.findall(r"\x1b\[<[0-9]*u", output))
if pushes != pops:
    assert_failures.append(f"kitty keyboard pushes {pushes} != pops {pops}")
if not (os.WIFEXITED(status) and os.WEXITSTATUS(status) in (0, 130)):
    assert_failures.append(f"app exit status {status}")
if assert_failures:
    fail("; ".join(assert_failures))
print(
    json.dumps(
        {
            "pty": "ok",
            "frames": ["count: 0", "count: 1"],
            "modes": modes,
            "kittyKeyboard": {"push": pushes, "pop": pops},
            "termiosRestored": True,
            "exitStatus": os.WEXITSTATUS(status) if os.WIFEXITED(status) else status,
        }
    )
)
