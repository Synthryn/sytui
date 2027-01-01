"""What the release checks in real terminals share: a hidden Kitty window that can be asked about
itself, and a relay that records what an app and its terminal say to each other.

Run as a script it is that relay: `real_terminal.py --relay LOG COMMAND...` passes the PTY through
to COMMAND and logs both directions. With `--relay-answers` it also asks the terminal to answer the
picture commands the app sent as quiet, and keeps those answers from the app: a terminal behind
tmux is otherwise never asked, and what it refuses is not seen.
"""
import base64, fcntl, os, pty, re, select, signal, subprocess, sys, tempfile, termios, time, tty, zlib

HERE = os.path.dirname(os.path.abspath(__file__))
COLUMNS, ROWS = 100, 30
APC = re.compile(rb"\x1b_G([^;\x1b]*)(?:;([^\x1b]*))?\x1b\\")
QUIET = re.compile(rb"(?<![A-Za-z])q=[12]")


def keys(control):
    return dict(x.split(b"=", 1) for x in control.split(b",") if b"=" in x)


def complete(data):
    """How far `data` can be passed on without cutting a picture command in two."""
    start = data.rfind(b"\x1b_G")
    if start >= 0 and data.find(b"\x1b\\", start + 3) < 0:
        return start
    for tail in (b"\x1b_", b"\x1b"):
        if data.endswith(tail):
            return len(data) - len(tail)
    return len(data)


def relay(log_path, command, answers=False):
    """Runs inside Kitty. The log holds one line per read: `i` or `o` and the bytes. An `f` line
    holds the pixels of a temporary file, taken before the terminal reads and deletes it."""
    log = open(log_path, "w", 1)
    record = lambda *fields: log.write("\t".join(fields) + "\n")
    text = lambda data: base64.b64encode(data).decode()
    size = lambda: fcntl.ioctl(0, termios.TIOCGWINSZ, b"\0" * 8)
    pid, child = pty.fork()
    if pid == 0:
        os.execvp(command[0], command)
    resize = lambda *_: fcntl.ioctl(child, termios.TIOCSWINSZ, size())
    resize()
    signal.signal(signal.SIGWINCH, resize)
    saved = termios.tcgetattr(0)
    tty.setraw(0)
    held = {0: b"", child: b""}
    try:
        while True:
            for fd in select.select([0, child], [], [])[0]:
                data = os.read(fd, 65536)
                if not data:
                    return
                record("i" if fd == 0 else "o", text(data))
                if fd == child:
                    data = held[fd] + data
                    cut = complete(data)
                    data, held[fd] = data[:cut], data[cut:]
                    for control, payload in APC.findall(data):
                        if keys(control).get(b"t") == b"t" and payload:
                            try:
                                with open(base64.b64decode(payload), "rb") as file:
                                    record("f", payload.decode(), text(zlib.compress(file.read())))
                            except FileNotFoundError:
                                pass  # the terminal has read it: the command was repeated
                    if answers:
                        data = APC.sub(lambda m: QUIET.sub(b"q=0", m[0]), data)
                elif answers:
                    data = held[fd] + data
                    cut = complete(data)
                    # A lone ESC from the terminal is a key, not the start of an answer.
                    if data[cut:] == b"\x1b":
                        cut = len(data)
                    data, held[fd] = APC.sub(b"", data[:cut]), data[cut:]
                if data:
                    os.write(child if fd == 0 else 1, data)
    except OSError:
        pass
    finally:
        termios.tcsetattr(0, termios.TCSADRAIN, saved)


def read_log(log_path):
    """Both directions of a recording as byte strings, and the temporary files by their payload."""
    streams, files = {"i": bytearray(), "o": bytearray()}, {}
    with open(log_path) as log:
        for line in log:
            kind, *fields = line.rstrip("\n").split("\t")
            if kind == "f":
                files[fields[0].encode()] = zlib.decompress(base64.b64decode(fields[1]))
            else:
                streams[kind] += base64.b64decode(fields[0])
    return bytes(streams["o"]), bytes(streams["i"]), files


def refusals(written, read):
    """The terminal's answers that refuse a picture command and that the app did not ask for."""
    proof = set()
    for control, _ in APC.findall(written):
        command = keys(control)
        # The startup proof frees its own picture and then places it: that refusal is wanted.
        if command.get(b"a") == b"d" and command.get(b"d") == b"I" and command.get(b"q") == b"2":
            proof.add(command.get(b"i"))
    return [
        (control + b";" + answer).decode(errors="replace")
        for control, answer in APC.findall(read)
        if answer not in (b"", b"OK") and not (keys(control).get(b"i") in proof and keys(control).get(b"p") == b"3")
    ]


def wait_until(state, what, limit=30.0):
    """Asks `state` until it is truthy, and returns that; `what` names it when the limit passes."""
    end = time.monotonic() + limit
    while True:
        value = state()
        if value:
            return value
        if time.monotonic() >= end:
            raise RuntimeError(f"{what}: not within {limit:.0f} s")
        time.sleep(0.05)


def written(path):
    return os.path.exists(path) and os.path.getsize(path) > 0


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


def clean_env():
    """The environment without what would name another terminal or force a route."""
    return {k: v for k, v in os.environ.items() if not re.match(r"KITTY_|TMUX|ZELLIJ|STY$|SSH_|REX_|SYTUI_|NO_COLOR", k)}


def start_as(kitty):
    """Kitty before 0.35 cannot start hidden."""
    text = subprocess.run([kitty, "--help"], capture_output=True, text=True, check=True).stdout
    return "hidden" if "hidden" in text.split("--start-as", 1)[1][:600] else "minimized"


def version_of(kitty):
    return subprocess.run([kitty, "--version"], capture_output=True, text=True, check=True).stdout.strip()


class Kitty:
    """A Kitty window of COLUMNS x ROWS cells running `command`, closed on leaving the block."""

    def __init__(self, kitty, command, font_size=12):
        self.kitty = kitty
        self.socket = "unix:" + os.path.join(tempfile.mkdtemp(prefix="sytui-kitty-"), "s")
        options = [
            "allow_remote_control=yes", f"font_size={font_size}", "remember_window_size=no",
            f"initial_window_width={COLUMNS}c", f"initial_window_height={ROWS}c",
            "window_padding_width=0", "window_margin_width=0", "placement_strategy=top-left", "cursor_blink_interval=0",
        ]
        self.process = subprocess.Popen(
            [kitty, "--config=NONE", f"--start-as={start_as(kitty)}", *(a for o in options for a in ("-o", o)),
             "--listen-on", self.socket, "--", *command],
            env=clean_env(),
            stdout=sys.stderr,
        )
        # Remote control answers once the socket exists.
        wait_until(self.listening, "Kitty's remote control")

    def listening(self):
        if self.process.poll() is not None:
            raise RuntimeError(f"Kitty did not start (exit status {self.process.returncode})")
        return os.path.exists(self.socket.removeprefix("unix:"))

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.process.kill()
        self.process.wait()

    def remote(self, *args):
        return subprocess.run([self.kitty, "@", "--to", self.socket, *args], check=True, capture_output=True, timeout=30).stdout

    def screen(self, *args):
        """Kitty's own text of the screen."""
        return self.remote("get-text", "--extent", "screen", *args).decode()

    def photograph(self, path):
        """Kitty's own screenshot, once two in a row agree: pictures arrive after the text."""
        previous = None

        def same():
            nonlocal previous
            if os.path.exists(path):
                os.remove(path)
            self.remote("screenshot", path)
            wait_until(lambda: written(path), path)
            with open(path, "rb") as file:
                current = file.read()
            agreed, previous = current == previous, current
            if not agreed:
                time.sleep(0.3)
            return agreed

        wait_until(same, "two photographs that agree")
        return path


if __name__ == "__main__":
    if len(sys.argv) > 3 and sys.argv[1] in ("--relay", "--relay-answers"):
        relay(sys.argv[2], sys.argv[3:], answers=sys.argv[1] == "--relay-answers")
    else:
        sys.exit(__doc__)
