#!/usr/bin/env python3
"""Run a command under a real PTY as a scripted terminal and record its bytes.

Answers the queries a Kitty-class terminal answers (DA1, CSI 14t/16t, DECRQM,
CPR, Kitty graphics `a=q`) unless --silent, so the app sees a graphics-capable
route; with --silent it sees a terminal that never answers.

usage: pty-run.py --transcript OUT [--cols N --rows N --cell-w PX --cell-h PX]
                  [--term TERM] [--silent] [--no-placement-reply] [--env K=V ...]
                  [--steps JSON] [--timeout SECONDS] -- command args...

--steps is a JSON list of {"at": seconds, "send": "text"} or
{"at": seconds, "signal": "SIGINT"} or {"at": seconds, "resize": [cols, rows]}.
`at` counts from spawn and is the earliest time a step may run. A step may also
wait on observable state, so it does not race a loaded machine: "when" is a
regex (matched against the output bytes, latin-1) that must have appeared,
"output" requires new output since the previous step ran, and "quiet" seconds
without output must have passed. "wait" bounds those conditions: that many
seconds after `at` the step runs anyway. Steps run in `at` order, one at a time.
Prints one JSON line:
{"exit": code|null, "signal": name|null, "timedOut": bool, "bytes": n}.
"""

import argparse
import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import sys
import termios
import time

parser = argparse.ArgumentParser()
parser.add_argument("--transcript", required=True)
parser.add_argument("--cols", type=int, default=100)
parser.add_argument("--rows", type=int, default=30)
parser.add_argument("--cell-w", type=int, default=10)
parser.add_argument("--cell-h", type=int, default=22)
parser.add_argument("--term", default="xterm-kitty")
parser.add_argument("--da-extra", default="")
parser.add_argument("--enoent", default="ENOENT:Image not found")
parser.add_argument("--silent", action="store_true")
# WezTerm answers `a=q` queries but never replies to an `a=p` placement of a stored image
# (observed: no OK and no error, the DA1 fence right behind it is answered).
parser.add_argument("--no-placement-reply", action="store_true")
# A slow link: the first Kitty reply after a pause arrives as ESC, then the rest this much later.
parser.add_argument("--reply-tail-delay", type=float, default=0)
# A slow link: every reply reaches the app this long after its query, in order.
parser.add_argument("--reply-delay", type=float, default=0)
parser.add_argument("--env", action="append", default=[])
parser.add_argument("--unset", action="append", default=[])
parser.add_argument("--steps", default="[]")
parser.add_argument("--marks")
parser.add_argument("--timeout", type=float, default=15)
parser.add_argument("command", nargs=argparse.REMAINDER)
options = parser.parse_args()
options.da_extra = (";" + options.da_extra).encode() if options.da_extra else b""
command = options.command[1:] if options.command[:1] == ["--"] else options.command
steps = sorted(json.loads(options.steps), key=lambda step: step["at"])
cols, rows = options.cols, options.rows


def set_size(fd):
    fcntl.ioctl(
        fd,
        termios.TIOCSWINSZ,
        struct.pack("HHHH", rows, cols, cols * options.cell_w, rows * options.cell_h),
    )


pid, fd = pty.fork()
if pid == 0:
    os.environ["TERM"] = options.term
    os.environ["COLORTERM"] = "truecolor"
    os.environ.pop("NO_COLOR", None)
    for name in options.unset:
        os.environ.pop(name, None)
    for pair in options.env:
        key, _, value = pair.partition("=")
        os.environ[key] = value
    os.execvp(command[0], command)
set_size(fd)

QUERY = re.compile(rb"\x1b\[([?>=]?)([0-9;]*)(\$?)([a-zA-Z])")
KITTY_QUERY = re.compile(rb"\x1b_G([^\x1b]*)\x1b\\")
CURSOR_SAVE = re.compile(rb"\x1b([78])")
OSC_QUERY = re.compile(rb"\x1b\](\d+);([^\x07\x1b]*)(\x07|\x1b\\)")


last_reply = 0.0
delayed = []  # (due, data), in query order


def flush_delayed():
    while delayed and delayed[0][0] <= time.monotonic():
        write_reply(delayed.pop(0)[1])


def reply(data):
    if options.reply_delay and not options.silent:
        delayed.append((time.monotonic() + options.reply_delay, data))
    else:
        write_reply(data)


def write_reply(data):
    global last_reply
    if os.environ.get("PTY_RUN_TRACE"):
        with open(os.environ["PTY_RUN_TRACE"], "ab") as trace:
            trace.write(b"%.3f " % (time.monotonic() - start) + data.replace(b"\x1b", b"ESC") + b"\n")
    if not options.silent:
        try:
            if options.reply_tail_delay and data.startswith(b"\x1b_G"):
                if time.monotonic() - last_reply > 0.03:
                    os.write(fd, data[:1])
                    time.sleep(options.reply_tail_delay)
                    data = data[1:]
                last_reply = time.monotonic()
            os.write(fd, data)
        except OSError:
            pass


images = set()
chunk = None


def kitty_reply(control):
    pairs = dict(kv.split(b"=", 1) for kv in control.split(b",") if b"=" in kv)
    action = pairs.get(b"a", b"t")
    image = pairs.get(b"i")
    quiet = pairs.get(b"q", b"0")
    if action == b"d":
        if pairs.get(b"d") in (b"I", b"A", b"a"):
            images.discard(image) if pairs.get(b"d") == b"I" else images.clear() if pairs.get(b"d") == b"A" else None
        return
    global chunk
    if b"m" in pairs:
        if image is not None:
            chunk = {"image": image, "action": action, "quiet": quiet, "p": pairs.get(b"p")}
        elif chunk is not None:
            if pairs[b"m"] == b"1":
                return
            pairs = {b"a": chunk["action"], b"i": chunk["image"], b"q": chunk["quiet"]}
            if chunk["p"] is not None:
                pairs[b"p"] = chunk["p"]
            action, image, quiet = chunk["action"], chunk["image"], chunk["quiet"]
            chunk = None
        if pairs.get(b"m") == b"1":
            return
    if image is None:
        return
    ident = b"i=" + image + (b",p=" + pairs[b"p"] if b"p" in pairs and action != b"q" else b"")
    if action == b"f":
        # An in-place edit of an uploaded image's root frame is answered under its frame number.
        if quiet != b"2":
            verdict = b"OK" if image in images else b"ENOENT:Animation command refers to non-existent image"
            reply(b"\x1b_G" + ident + b",r=1;" + verdict + b"\x1b\\")
        return
    if pairs.get(b"t") == b"t":
        # This terminal shares no files with the app, so it refuses the temporary-file medium
        # and every image stays in the byte stream the models read.
        if quiet != b"2":
            reply(b"\x1b_G" + ident + b";EINVAL:unsupported transmission medium\x1b\\")
        return
    if action == b"p" and options.no_placement_reply and image in images:
        return
    if action == b"p" and image not in images:
        if quiet != b"2":
            reply(b"\x1b_G" + ident + b";" + options.enoent.encode() + b"\x1b\\")
        return
    if action in (b"t", b"T"):
        images.add(image)
    if action in (b"q", b"t", b"T", b"p") and quiet == b"0":
        reply(b"\x1b_G" + ident + b";OK\x1b\\")


def answer(data):
    """Reply to every complete query in data, in stream order; return the unconsumed tail."""
    matches = []
    for pattern, kind in (
        (QUERY, "csi"),
        (KITTY_QUERY, "kitty"),
        (OSC_QUERY, "osc"),
        (CURSOR_SAVE, "cursor"),
    ):
        matches.extend((match.start(), kind, match) for match in pattern.finditer(data))
    matches.sort(key=lambda item: item[0])
    consumed = 0
    for _, kind, match in matches:
        consumed = max(consumed, match.end())
        if kind == "cursor":
            # DECSC / DECRC: the native cursor challenge saves and restores around CUP.
            global saved_cursor
            if match.group(1) == b"7":
                saved_cursor = list(cursor)
            else:
                cursor[:] = saved_cursor
        elif kind == "kitty":
            kitty_reply(match.group(1).split(b";", 1)[0])
        elif kind == "osc":
            if match.group(2).endswith(b"?"):
                reply(b"\x1b]%s;rgb:1e1e/1e1e/2e2e\x1b\\" % match.group(1))
        else:
            csi_reply(*match.groups())
    rest = data[consumed:]
    open_apc = rest.rfind(b"\x1b_")
    if open_apc >= 0 and b"\x1b\\" not in rest[open_apc:]:
        return rest[open_apc:]  # an APC still arriving; keep all of it
    return rest[-64:]


# Like Kitty, track the cursor through DECSC, DECRC and CUP so the native
# `CUP` + `CSI 6n` challenge is answered with the position it moved to.
cursor = [1, 1]
saved_cursor = [1, 1]


def csi_reply(prefix, params, dollar, final):
    if final == b"H" and prefix == b"":
        fields = params.split(b";")
        cursor[:] = [int(fields[0] or 1), int((fields[1] if len(fields) > 1 else b"") or 1)]
    elif final == b"t" and params == b"14":
        reply(b"\x1b[4;%d;%dt" % (rows * options.cell_h, cols * options.cell_w))
    elif final == b"t" and params == b"16":
        reply(b"\x1b[6;%d;%dt" % (options.cell_h, options.cell_w))
    elif final == b"c" and prefix == b"" and params in (b"", b"0"):
        reply(b"\x1b[?62;22" + options.da_extra + b"c")
    elif final == b"p" and dollar == b"$" and prefix == b"?":
        reply(b"\x1b[?%s;2$y" % params)
    elif final == b"u" and prefix == b"?":
        reply(b"\x1b[?0u")
    elif final == b"n" and params == b"6":
        reply(b"\x1b[%d;%dR" % tuple(cursor))


CARET_BLINK = re.compile(rb"(?:\x1b\[\?25[lh]|\x1b\[\d+;\d+H)+")


def step_ready(step, now):
    if step["at"] > now:
        return False
    if now >= step["at"] + step.get("wait", float("inf")):
        return True
    if "when" in step and step["when"] not in seen:
        return False
    if step.get("output") and output_since_step == 0:
        return False
    return now - last_output >= step.get("quiet", 0)


start = time.monotonic()
last_output = 0.0
output_since_step = 0
seen = {}
tail = b""
watched = {step["when"] for step in steps if "when" in step}
patterns = {pattern: re.compile(pattern.encode("latin-1")) for pattern in watched}
marks = []
step_offsets = []
total = 0
timed_out = False
status = None
with open(options.transcript, "wb") as transcript:
    pending = b""
    while True:
        now = time.monotonic() - start
        while steps and step_ready(steps[0], now):
            step = steps.pop(0)
            output_since_step = 0
            step_offsets.append({"at": step["at"], "offset": total})
            if "send" in step:
                os.write(fd, step["send"].encode())
            elif "signal" in step:
                os.kill(pid, getattr(signal, step["signal"]))
            elif "resize" in step:
                cols, rows = step["resize"]
                set_size(fd)
                os.kill(pid, signal.SIGWINCH)
        if now > options.timeout:
            timed_out = True
            os.kill(pid, signal.SIGKILL)
            break
        flush_delayed()
        readable, _, _ = select.select([fd], [], [], 0.02)
        if fd not in readable:
            done, status = os.waitpid(pid, os.WNOHANG)
            if done:
                pid = 0
                break
            continue
        try:
            data = os.read(fd, 1 << 16)
        except OSError:
            break
        if not data:
            break
        # A focused caret blinks by hiding and re-showing the cursor twice a second; that is not
        # a frame, so it neither breaks a quiet period nor counts as output for a step.
        if not CARET_BLINK.fullmatch(data):
            last_output = time.monotonic() - start
            output_since_step += 1
        window = tail + data
        for pattern, compiled in patterns.items():
            if pattern not in seen and compiled.search(window):
                seen[pattern] = True
        tail = window[-512:]
        marks.append([total, round(last_output * 1000, 1)])
        total += len(data)
        transcript.write(data)
        transcript.flush()
        pending += data
        pending = answer(pending)
    # Drain output emitted during teardown.
    while True:
        readable, _, _ = select.select([fd], [], [], 0.1)
        if fd not in readable:
            break
        try:
            data = os.read(fd, 1 << 16)
        except OSError:
            break
        if not data:
            break
        total += len(data)
        transcript.write(data)
if options.marks:
    with open(options.marks, "w") as handle:
        json.dump(marks, handle)
if pid:
    _, status = os.waitpid(pid, 0)
code = os.WEXITSTATUS(status) if os.WIFEXITED(status) else None
sig = signal.Signals(os.WTERMSIG(status)).name if os.WIFSIGNALED(status) else None
print(json.dumps({"exit": code, "signal": sig, "timedOut": timed_out, "bytes": total, "stepOffsets": step_offsets}))
sys.exit(0)
