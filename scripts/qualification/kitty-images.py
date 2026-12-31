#!/usr/bin/env python3
"""Release check: does SyTUI keep its pictures in a real Kitty?

usage: kitty-images.py [--kitty PATH] [--out DIR]     (after `pnpm run build`)

Starts a hidden Kitty window for each of chat, sheet and font zoom, records what the app and the
terminal say to each other, and fails if Kitty refused a picture command or the app ended without
pictures. Needs a display: on a headless Linux machine run it under `xvfb-run`.
"""
import argparse, base64, fcntl, json, os, pty, re, select, signal, subprocess, sys, tempfile, termios, time, tty

HERE = os.path.dirname(os.path.abspath(__file__))
APC = re.compile(rb"\x1b_G([^;\x1b]*)(?:;([^\x1b]*))?\x1b\\|\x1b\[2J")


def relay(log_path, command):
    """Runs inside Kitty: passes the PTY through and logs both directions."""
    log = open(log_path, "w", 1)
    size = lambda: fcntl.ioctl(0, termios.TIOCGWINSZ, b"\0" * 8)
    pid, child = pty.fork()
    if pid == 0:
        os.execvp(command[0], command)
    resize = lambda *_: fcntl.ioctl(child, termios.TIOCSWINSZ, size())
    resize()
    signal.signal(signal.SIGWINCH, resize)
    saved = termios.tcgetattr(0)
    tty.setraw(0)
    try:
        while True:
            for fd in select.select([0, child], [], [])[0]:
                data = os.read(fd, 65536)
                if not data:
                    return
                os.write(child if fd == 0 else 1, data)
                log.write(("i" if fd == 0 else "o") + "\t" + base64.b64encode(data).decode() + "\n")
    except OSError:
        pass
    finally:
        termios.tcsetattr(0, termios.TCSADRAIN, saved)


def scan(log_path):
    """Pictures alive at the end of the recording, and the refusals the app did not ask for."""
    streams = {"i": bytearray(), "o": bytearray()}
    with open(log_path) as log:
        for line in log:
            direction, data = line.rstrip("\n").split("\t")
            streams[direction] += base64.b64decode(data)
    keys = lambda control: dict(x.split(b"=", 1) for x in control.split(b",") if b"=" in x)
    live, proof = set(), set()
    for match in APC.finditer(bytes(streams["o"])):
        if match[1] is None:
            live.clear()  # a full clear takes every picture off the screen
            continue
        command = keys(match[1])
        action, image = command.get(b"a"), command.get(b"i")
        if action in (b"t", b"T"):
            live.add(image)
        elif action == b"d" and command.get(b"d") == b"I":
            live.discard(image)
            # The startup proof frees its own picture and then places it: that refusal is wanted.
            if command.get(b"q") == b"2":
                proof.add(image)
    errors = [
        (match[1] + b";" + match[2]).decode(errors="replace")
        for match in APC.finditer(bytes(streams["i"]))
        if match[2] is not None
        and match[2] != b"OK"
        and not (keys(match[1]).get(b"i") in proof and keys(match[1]).get(b"p") == b"3")
    ]
    return len(live), errors


def settle(path, quiet=2.0, limit=30.0):
    """Waits until the recording has not grown for `quiet` seconds."""
    end, size, since = time.monotonic() + limit, -1, time.monotonic()
    while time.monotonic() < end:
        now = os.path.getsize(path) if os.path.exists(path) else 0
        if now != size:
            size, since = now, time.monotonic()
        elif size and time.monotonic() - since >= quiet:
            return
        time.sleep(0.1)


def start_as(kitty):
    """Kitty before 0.35 cannot start hidden."""
    text = subprocess.run([kitty, "--help"], capture_output=True, text=True, check=True).stdout
    return "hidden" if "hidden" in text.split("--start-as", 1)[1][:600] else "minimized"


def run(kitty, out, scenario):
    log = os.path.join(out, scenario + ".log")
    socket = "unix:" + os.path.join(tempfile.mkdtemp(prefix="sytui-kitty-"), "s")
    env = {k: v for k, v in os.environ.items() if not re.match(r"KITTY_|TMUX|ZELLIJ|STY$|SSH_|REX_|SYTUI_|NO_COLOR", k)}
    terminal = subprocess.Popen(
        [kitty, "--config=NONE", f"--start-as={start_as(kitty)}", "-o", "allow_remote_control=yes", "-o", "font_size=12",
         "--listen-on", socket, "--", sys.executable, os.path.abspath(__file__), "--relay", log,
         "node", os.path.join(HERE, "release-app.mjs")],
        env=env,
    )
    remote = lambda *args: subprocess.run([kitty, "@", "--to", socket, *args], check=True, capture_output=True)
    key = lambda name: (remote("send-key", name), settle(log))
    try:
        settle(log, quiet=3.0)
        if scenario == "chat":
            for _ in range(3):
                key("enter")
        elif scenario == "sheet":
            for name in ("tab", "enter", "escape", "enter", "escape"):
                key(name)
        else:
            for size in (9, 12, 9, 12):
                remote("set-font-size", str(size))
                # A refused frame shows only after the engine's 5 s answer limit.
                settle(log, quiet=8.0)
        return scan(log)
    finally:
        terminal.kill()
        terminal.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--kitty", default="kitty")
    parser.add_argument("--out", default=None, help="keep the recordings here")
    args = parser.parse_args()
    out = args.out or tempfile.mkdtemp(prefix="sytui-kitty-images-")
    os.makedirs(out, exist_ok=True)
    version = subprocess.run([args.kitty, "--version"], capture_output=True, text=True, check=True).stdout.strip()
    failed = False
    for scenario in ("chat", "sheet", "zoom"):
        live, errors = run(args.kitty, out, scenario)
        ok = live > 0 and not errors
        failed |= not ok
        print(json.dumps(dict(scenario=scenario, terminal=version, ok=ok, images_at_end=live, refused=errors[:3])))
    print("recordings in " + out, file=sys.stderr)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--relay"]:
        relay(sys.argv[2], sys.argv[3:])
    else:
        main()
