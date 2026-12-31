#!/usr/bin/env python3
"""Release check: does the window of an input method open at the caret in a real Kitty?

usage: kitty-input-method.py [--kitty PATH] [--out DIR]     (after `pnpm run build`; Linux with X11)

Stands in for IBus, the service through which Kitty tells an input method where the caret is, types
into input-method-app.mjs and compares each place Kitty reports with the caret in a photograph. Needs
dbus-run-session, xdotool, Pillow, the Python packages dbus and gi, and a display (`xvfb-run` when headless).
"""
import argparse, os, subprocess, sys, tempfile, threading, time

import dbus, dbus.mainloop.glib, dbus.service
from gi.repository import GLib
from PIL import Image, ImageChops

from kitty_window import PageWindow, wait_for

HERE = os.path.dirname(os.path.abspath(__file__))
IBUS = "org.freedesktop.IBus"
CONTEXT = IBUS + ".InputContext"
CONTEXT_PATH = "/org/freedesktop/IBus/InputContext_1"
COLUMNS, ROWS = 100, 30


class Service(dbus.service.Object):
    @dbus.service.method(IBUS, in_signature="s", out_signature="o")
    def CreateInputContext(self, _name):
        return dbus.ObjectPath(CONTEXT_PATH)


class Context(dbus.service.Object):
    """Takes no key for itself and keeps the last place it was told."""

    place = None

    @dbus.service.method(CONTEXT, in_signature="u")
    def SetCapabilities(self, _capabilities):
        pass

    @dbus.service.method(CONTEXT)
    def FocusIn(self):
        pass

    @dbus.service.method(CONTEXT)
    def FocusOut(self):
        pass

    @dbus.service.method(CONTEXT)
    def Reset(self):
        pass

    @dbus.service.method(CONTEXT, in_signature="iiii")
    def SetCursorLocation(self, x, y, width, height):
        self.place = (int(x), int(y), int(width), int(height))

    @dbus.service.method(CONTEXT, in_signature="uuu", out_signature="b")
    def ProcessKeyEvent(self, _symbol, _code, _state):
        return False


def xdotool(*args):
    return subprocess.run(["xdotool", *args], capture_output=True, text=True).stdout.strip()


def focus(limit=30.0):
    end = time.monotonic() + limit
    while time.monotonic() < end:
        window = xdotool("search", "--onlyvisible", "--class", "kitty").split("\n")[-1]
        if window:
            xdotool("windowfocus", "--sync", window)
            return
        time.sleep(0.2)
    sys.exit("Kitty's window did not come up")


def green(image):
    """The box round the green pixels: left, top, right, bottom."""
    red, middle, blue = (band.point(lambda value, high=high: 255 if (value > 200) == high else 0) for band, high in zip(image.split(), (False, True, False)))
    return ImageChops.darker(ImageChops.darker(red, middle), blue).getbbox()


def touches(caret, place):
    """The caret lies in the reported cell from left to right, and shares pixel rows with it."""
    x, y, width, height = place
    return x - 1 <= caret[0] <= x + width and caret[1] < y + height and y < caret[3]


def check(kitty, out, context):
    address, drawn = os.path.join(out, "address"), os.path.join(out, "drawn")
    if os.path.exists(drawn):
        os.remove(drawn)
    with open(address, "w") as file:
        file.write(f"IBUS_ADDRESS={os.environ['DBUS_SESSION_BUS_ADDRESS']}\nIBUS_DAEMON_PID={os.getpid()}\n")
    failed = False
    command = ["node", os.path.join(HERE, "input-method-app.mjs"), drawn]
    environment = {"GLFW_IM_MODULE": "ibus", "IBUS_ADDRESS": address}
    with PageWindow(kitty, command, COLUMNS, ROWS, environment, hidden=False) as window:
        wait_for(drawn)
        focus()

        def report(name):
            nonlocal failed
            photo = os.path.join(out, name.replace(" ", "-").replace(",", "") + ".png")
            window.photograph(photo)
            # Kitty reports a changed place with the next key; this one changes nothing in the app.
            xdotool("key", "F6")
            time.sleep(1.0)
            caret, place = green(Image.open(photo).convert("RGB")), context.place
            ok = caret is not None and place is not None and touches(caret, place)
            failed |= not ok
            print(f"{'PASS' if ok else 'FAIL'} {name}: reported {place}, the caret is drawn in {caret}")

        report("a field, after its text")
        xdotool("key", "a")
        report("a field, after a typed letter")
        xdotool("key", "Home")
        report("a field, at its start")
        xdotool("key", "Tab")
        report("the second line of a text area")
    return failed


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--kitty", default="kitty")
    parser.add_argument("--out", default=None, help="keep the photographs here")
    args = parser.parse_args()
    if "SYTUI_PRIVATE_BUS" not in os.environ:
        # A bus of its own, so that a real input method on this machine is left alone.
        os.environ["SYTUI_PRIVATE_BUS"] = "1"
        os.execvp("dbus-run-session", ["dbus-run-session", "--", sys.executable, *sys.argv])
    out = os.path.abspath(args.out or tempfile.mkdtemp(prefix="sytui-kitty-input-method-"))
    os.makedirs(out, exist_ok=True)
    dbus.mainloop.glib.DBusGMainLoop(set_as_default=True)
    bus = dbus.SessionBus()
    name = dbus.service.BusName(IBUS, bus)
    service, context = Service(bus, "/org/freedesktop/IBus"), Context(bus, CONTEXT_PATH)
    loop, result = GLib.MainLoop(), []

    def work():
        try:
            result.append(check(args.kitty, out, context))
        finally:
            GLib.idle_add(loop.quit)

    threading.Thread(target=work, daemon=True).start()
    loop.run()
    del name, service
    sys.exit(0 if result == [False] else 1)


if __name__ == "__main__":
    main()
