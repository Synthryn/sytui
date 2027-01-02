#!/usr/bin/env python3
"""Release check: does the window of an input method stay at the caret of a SyTUI field?

usage: kitty-input-method.py [--kitty PATH] [--out DIR]     (Linux with X11, after `pnpm run build`)

Plays the input method: it is the IBus daemon a real Kitty connects to, composes and commits text, and
records where Kitty says the caret is, which is where an input method opens its window. Typing,
moving and changing fields must each move that place to the caret: to its very cell where the field is
drawn in cells, and to within a cell of the caret in Kitty's own screenshot where it is drawn as a
picture. A place is read only once the app has written the frame that shows what was typed: a slow
machine can take longer over it than any pause worth waiting (the first letter no bundled font has
reads every installed font). Needs Pillow and a display without a window manager (`xvfb-run`).
"""
import argparse, ctypes, json, os, re, socket, struct, subprocess, sys, tempfile, threading, time

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
COLUMNS, ROWS = 60, 20
CONTEXT = "/org/freedesktop/IBus/InputContext_1"
INPUT = "org.freedesktop.IBus.InputContext"
CALL, RETURN, SIGNAL = 1, 2, 4
NO_REPLY = 1


class Writer:
    """Values in the D-Bus wire format, little endian."""

    def __init__(self):
        self.data = bytearray()

    def align(self, size):
        self.data += b"\0" * (-len(self.data) % size)
        return self

    def number(self, value):
        self.align(4).data += struct.pack("<I", value)
        return self

    def string(self, value):
        raw = value.encode()
        self.number(len(raw)).data += raw + b"\0"
        return self

    def signature(self, value):
        self.data += bytes([len(value)]) + value.encode() + b"\0"
        return self

    def ibus_text(self, value):
        """The variant IBus wraps a text in, with no attributes."""
        self.signature("(sa{sv}sv)").align(8).string("IBusText").number(0).align(8)
        self.string(value).signature("(sa{sv}av)").align(8).string("IBusAttrList")
        return self.number(0).align(8).number(0)


def message(kind, serial, fields, signature="", body=b""):
    """Fields are (code, type, value), as in the D-Bus specification."""
    head = Writer()
    for code, kind_of, value in fields + ([(8, "g", signature)] if signature else []):
        head.align(8).data.append(code)
        head.signature(kind_of)
        {"u": head.number, "g": head.signature}.get(kind_of, head.string)(value)
    size = len(head.data)
    return struct.pack("<cBBBIII", b"l", kind, 0, 1, len(body), serial, size) + bytes(head.align(8).data) + body


def header_fields(data):
    """The string fields of a message header: its path, interface, member and signature."""
    fields, at = {}, 0
    while at < len(data):
        at += -at % 8
        code, kind = data[at], chr(data[at + 2])
        at += 4
        if kind == "g":
            length, at = data[at], at + 1
        elif kind == "u":
            at += 4
            continue
        else:
            at += -at % 4
            length, at = struct.unpack_from("<I", data, at)[0], at + 4
        fields[code] = data[at : at + length].decode()
        at += length + 1
    return fields


class InputMethod(threading.Thread):
    """An IBus daemon with one client. `places` holds every caret rectangle the client reported."""

    def __init__(self, directory):
        super().__init__(daemon=True)
        self.places, self.client, self.serial = [], None, 0
        self.lock = threading.Lock()
        path = os.path.join(directory, "ibus")
        self.server = socket.socket(socket.AF_UNIX)
        self.server.bind(path)
        self.server.listen(1)
        self.address_file = os.path.join(directory, "address")
        with open(self.address_file, "w") as file:
            file.write(f"IBUS_ADDRESS=unix:path={path}\nIBUS_DAEMON_PID={os.getpid()}\n")

    def run(self):
        client = self.server.accept()[0]
        stream = client.makefile("rb")
        stream.read(1)
        while (line := stream.readline().strip()) != b"BEGIN":
            client.sendall(b"OK 0123456789abcdef0123456789abcdef\r\n" if line.startswith(b"AUTH") else b"ERROR\r\n")
        self.client = client
        while len(start := stream.read(16)) == 16:
            _, kind, flags, _, size, serial, head = struct.unpack("<cBBBIII", start)
            fields = header_fields(stream.read(head + -head % 8)[:head])
            body = stream.read(size)
            if kind != CALL:
                continue
            member = fields.get(3)
            if member == "SetCursorLocation":
                self.places.append(struct.unpack("<4i", body))
            if not flags & NO_REPLY:
                self.reply(member, serial)

    def reply(self, member, serial):
        signature, body = "", Writer()
        if member == "Hello":
            signature, body = "s", body.string(":1.1")
        elif member == "CreateInputContext":
            signature, body = "o", body.string(CONTEXT)
        elif member == "ProcessKeyEvent":
            signature, body = "b", body.number(0)  # not a key of the input method
        elif member in ("RequestName", "AddMatch"):
            pass
        self.send(RETURN, [(5, "u", serial), (7, "s", "org.freedesktop.IBus")], signature, body)

    def send(self, kind, fields, signature, body):
        with self.lock:
            self.serial += 1
            self.client.sendall(message(kind, self.serial, fields, signature, bytes(body.data)))

    def signal(self, member, signature, body):
        sender = (7, "s", "org.freedesktop.IBus")
        self.send(SIGNAL, [(1, "o", CONTEXT), (2, "s", INPUT), (3, "s", member), sender], signature, body)

    def compose(self, text):
        self.signal("UpdatePreeditText", "vub", Writer().ibus_text(text).number(len(text)).number(1))

    def commit(self, text):
        self.signal("CommitText", "v", Writer().ibus_text(text))


def wait_for(what, ready, limit=30.0):
    end = time.monotonic() + limit
    while time.monotonic() < end:
        if value := ready():
            return value
        time.sleep(0.05)
    sys.exit(f"{what}: not within {limit:.0f} s")


def give_focus(window):
    """There is no window manager to do it."""
    x11 = ctypes.CDLL("libX11.so.6")
    x11.XOpenDisplay.restype = ctypes.c_void_p
    display = ctypes.c_void_p(x11.XOpenDisplay(None))
    x11.XSetInputFocus(display, ctypes.c_ulong(window), 1, ctypes.c_ulong(0))
    x11.XSync(display, 0)
    x11.XCloseDisplay(display)


def last_ink(photo, rect):
    """The x of the last pixel in a line of text that is not its background: the caret after it."""
    image = Image.open(photo).convert("RGB")
    cw, ch = image.width // COLUMNS, image.height // ROWS
    left, top = rect["column"] * cw, rect["row"] * ch
    right, bottom = left + rect["width"] * cw, top + ch
    px = image.load()
    ground = px[right - 2, top + ch // 2]
    return max(
        x for x in range(left, right) for y in range(top + 2, bottom - 2)
        if max(abs(a - b) for a, b in zip(px[x, y], ground)) > 90
    )


def width(text):
    return sum(2 if ord(letter) > 0x2FFF else 1 for letter in text)


def cell_after(screen, text):
    """The column and row right after `text` in the lines of a screen."""
    found = [(width(line[: line.index(text)] + text), row) for row, line in enumerate(screen) if text in line]
    if len(found) != 1:
        sys.exit(f"{text!r} is on {len(found)} lines of the screen")
    return found[0]


def check(kitty, out, renderer):
    directory = tempfile.mkdtemp(prefix="sytui-kitty-")
    remote_socket, rects = "unix:" + os.path.join(directory, "s"), os.path.join(directory, "rects.json")
    state, ready = os.path.join(directory, "state.json"), os.path.join(directory, "ready")
    method = InputMethod(directory)
    method.start()
    env = {k: v for k, v in os.environ.items() if not re.match(r"KITTY_|TMUX|ZELLIJ|STY$|SSH_|REX_|SYTUI_|NO_COLOR|WAYLAND_DISPLAY", k)}
    env.update(SYTUI_RENDERER=renderer, GLFW_IM_MODULE="ibus", IBUS_ADDRESS=method.address_file, SYTUI_SETTLED_FD="3")
    options = [
        "allow_remote_control=yes", "font_size=12", "remember_window_size=no",
        f"initial_window_width={COLUMNS}c", f"initial_window_height={ROWS}c", "linux_display_server=x11",
        "window_padding_width=0", "window_margin_width=0", "placement_strategy=top-left", "cursor_blink_interval=0",
    ]
    terminal = subprocess.Popen(
        [kitty, "--config=NONE", *(a for o in options for a in ("-o", o)), "--listen-on", remote_socket, "--",
         # The app says on descriptor 3 when its first screen is final, pictures and all.
         "sh", "-c", 'exec node "$0" typing "$1" "$2" 3>"$3"', os.path.join(HERE, "centring-app.mjs"), rects, state, ready],
        env=env,
    )

    def remote(*args):
        return subprocess.run([kitty, "@", "--to", remote_socket, *args], check=True, capture_output=True, timeout=30).stdout

    def settled():
        """The last place reported, once no other has come for a while."""
        seen, since = len(method.places), time.monotonic()
        while time.monotonic() - since < 1.5:
            if len(method.places) != seen:
                seen, since = len(method.places), time.monotonic()
            time.sleep(0.05)
        x, y, width, height = method.places[-1]
        return x, x // width, y // height, width

    def written(path):
        return os.path.exists(path) and os.path.getsize(path)

    def app_shows(field, value, caret):
        """Wait until the app has written the frame with this value and caret."""

        def shown():
            if written(state):
                with open(state) as file:
                    return json.load(file)[field] == {"value": value, "caret": caret}

        wait_for(f"{renderer}: the app showing {value!r} with the caret at {caret}", shown)

    bad = []

    def expect(step, rect, row, before, at_end=True):
        """The caret stands right after the letters `before`, in line `row` of a field."""
        x, column, line, cell = settled()
        where = f"{renderer} {step}: column {column}, row {line}"
        if renderer == "cell":
            right = cell_after(remote("get-text").decode().split("\n"), before)
            ok = (column, line) == right
            where += f", expected {right[0]}, {right[1]}"
        else:
            ok = line == rect["row"] + row
            where += f", expected row {rect['row'] + row}"
        if renderer == "kitty" and at_end:
            photo = os.path.join(out, f"{renderer}-{step.replace(' ', '-')}.png")
            remote("screenshot", photo)
            wait_for(photo, lambda: os.path.exists(photo) and os.path.getsize(photo))
            time.sleep(0.5)
            ink = last_ink(photo, {**rect, "row": rect["row"] + row})
            ok &= abs(x - ink) <= cell
            where += f", {x - ink:+d} px from the caret drawn"
        print(where + ("" if ok else "   FAIL"))
        if not ok:
            bad.append(where)
        return x

    try:
        # Before that it may still show cells where pictures follow, and the caret on another row.
        wait_for("the app's first screen", lambda: written(ready))
        wait_for("the fields", lambda: written(rects))
        wait_for("Kitty's input context", lambda: method.places)
        with open(rects) as file:
            fields = json.load(file)
        window = json.loads(remote("ls"))[0]["platform_window_id"]
        give_focus(window)
        time.sleep(1.0)
        line, area = fields["line"], fields["area"]
        # A text area has its border and padding itself; those of a line belong to its field.
        area = {"column": area["column"] + 2, "row": area["row"] + 1, "width": area["width"] - 4}
        method.compose("か")
        expect("composing", line, 0, "hello", at_end=False)
        method.compose("かん")
        expect("composing more", line, 0, "hello", at_end=False)
        method.compose("")
        method.commit("漢")
        app_shows("line", "hello漢", 6)
        end = expect("committed", line, 0, "漢")
        # The field is narrower than its text and the caret now, so it scrolls.
        remote("send-text", "ab")
        app_shows("line", "hello漢ab", 8)
        expect("typed", line, 0, "ab")
        for _ in range(3):
            remote("send-key", "left")
        app_shows("line", "hello漢ab", 5)
        back = expect("moved left", line, 0, "llo", at_end=False)
        if back >= end:
            bad.append(f"{renderer}: the place did not follow the caret to the left")
        remote("send-key", "tab")
        remote("send-text", "one")
        app_shows("area", "one", 3)
        expect("next field", area, 0, "one")
        remote("send-key", "enter")
        remote("send-text", "second")
        app_shows("area", "one\nsecond", 10)
        expect("second line", area, 1, "second")
    finally:
        terminal.kill()
        terminal.wait()
    return bad


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--kitty", default="kitty")
    parser.add_argument("--out", default=None, help="keep the screenshots here")
    args = parser.parse_args()
    out = os.path.abspath(args.out or tempfile.mkdtemp(prefix="sytui-kitty-input-method-"))
    os.makedirs(out, exist_ok=True)
    bad = [fault for renderer in ("cell", "kitty") for fault in check(args.kitty, out, renderer)]
    print("\n".join(["FAIL " + fault for fault in bad] or ["PASS"]))
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
