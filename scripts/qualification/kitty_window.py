"""A real Kitty in a hidden window, for the checks beside this file. Needs a display."""
import json, os, re, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))


def start_as(kitty):
    """Kitty before 0.35 cannot start hidden."""
    text = subprocess.run([kitty, "--help"], capture_output=True, text=True, check=True).stdout
    return "hidden" if "hidden" in text.split("--start-as", 1)[1][:600] else "minimized"


def wait_for(path, limit=30.0):
    end = time.monotonic() + limit
    while time.monotonic() < end:
        if os.path.exists(path) and os.path.getsize(path):
            return
        time.sleep(0.1)
    sys.exit(f"{path} was not written within {limit:.0f} s")


class Kitty:
    """`with Kitty(kitty, command, options) as window:` closes the window at the end. Only one that is not hidden takes key presses."""

    def __init__(self, kitty, command, options=(), environment=None, hidden=True):
        self.kitty = kitty
        self.socket = "unix:" + os.path.join(tempfile.mkdtemp(prefix="sytui-kitty-"), "s")
        env = {k: v for k, v in os.environ.items() if not re.match(r"KITTY_|TMUX|ZELLIJ|STY$|SSH_|REX_|SYTUI_|NO_COLOR", k)}
        start = [f"--start-as={start_as(kitty)}"] if hidden else []
        options = ["allow_remote_control=yes", "font_size=12", *options]
        self.terminal = subprocess.Popen(
            [kitty, "--config=NONE", *start, *(a for o in options for a in ("-o", o)),
             "--listen-on", self.socket, "--", *command],
            env={**env, **(environment or {})},
        )

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.terminal.kill()
        self.terminal.wait()

    def remote(self, *args):
        subprocess.run([self.kitty, "@", "--to", self.socket, *args], check=True, capture_output=True, timeout=30)

    def photograph(self, path, changed=False):
        """Pictures arrive after the text: photographs until two photographs agree.

        `changed`: and until the screen is no longer what the photograph at `path` shows.
        """
        before = None
        if os.path.exists(path):
            with open(path, "rb") as file:
                before = file.read() if changed else None
            os.remove(path)
        previous = None
        for _ in range(30):
            time.sleep(1.0)
            self.remote("screenshot", path)
            wait_for(path)
            with open(path, "rb") as file:
                current = file.read()
            if current == previous and current != before:
                return
            previous = current
        sys.exit(f"the screen in {path} never settled")


class PageWindow(Kitty):
    """A window of a fixed number of cells that draws a page and writes its rectangles to a file."""

    def __init__(self, kitty, command, columns, rows, environment=None, hidden=True):
        super().__init__(kitty, command, [
            "remember_window_size=no", f"initial_window_width={columns}c", f"initial_window_height={rows}c",
            "window_padding_width=0", "window_margin_width=0", "placement_strategy=top-left", "cursor_blink_interval=0",
        ], environment, hidden)


def read_json(path):
    with open(path) as file:
        return json.load(file)
