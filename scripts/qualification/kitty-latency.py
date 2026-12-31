#!/usr/bin/env python3
"""Release check: how long after a key press does the change show on the screen of a real Kitty?

usage: kitty-latency.py [--kitty PATH] [--keys N] [--budget MS]     (after `pnpm run build`; X11)

Presses the space bar in latency-app.mjs, which changes the colour of the screen, and watches one
pixel until it changes. A bare program that does the same without SyTUI is measured first: what the
app takes on top of it is SyTUI's part, whatever the machine and the display. Fails when the median
of that part is over the budget. Needs the Python package Xlib and a display (`xvfb-run` when headless).
"""
import argparse, os, statistics, sys, termios, time, tty

from Xlib import X, XK, display
from Xlib.ext import xtest

from kitty_window import Kitty

HERE = os.path.dirname(os.path.abspath(__file__))


def bare():
    """The same screen from plain terminal output."""
    saved = termios.tcgetattr(0)
    tty.setcbreak(0)
    try:
        on = False
        while True:
            os.write(1, b"\x1b[48;2;%sm\x1b[2J" % (b"0;255;0" if on else b"0;0;255"))
            if os.read(0, 1) == b" ":
                on = not on
    finally:
        termios.tcsetattr(0, termios.TCSADRAIN, saved)


class Screen:
    def __init__(self):
        self.display = display.Display()
        self.root = self.display.screen().root
        self.space = self.display.keysym_to_keycode(XK.string_to_keysym("space"))

    def window(self, limit=30.0):
        """The visible Kitty window, once it is there, with the key presses going to it."""
        end = time.monotonic() + limit
        while time.monotonic() < end:
            for window in self.root.query_tree().children:
                if window.get_wm_class() is not None and window.get_attributes().map_state == X.IsViewable:
                    window.set_input_focus(X.RevertToParent, X.CurrentTime)
                    self.display.sync()
                    return window
            time.sleep(0.2)
        sys.exit("Kitty's window did not come up")

    def pixel(self, window):
        return bytes(window.get_image(100, 100, 1, 1, X.ZPixmap, 0xFFFFFF).data[:3])

    def press(self):
        for kind in (X.KeyPress, X.KeyRelease):
            xtest.fake_input(self.display, kind, self.space)
        self.display.sync()


def measure(kitty, command, keys):
    """Milliseconds from each press to the changed pixel."""
    screen, colours, times = Screen(), (b"\xff\0\0", b"\0\xff\0"), []
    with Kitty(kitty, command, hidden=False):
        window = screen.window()
        end = time.monotonic() + 30
        while screen.pixel(window) != colours[0]:
            if time.monotonic() > end:
                sys.exit(f"{command[-1]} did not draw")
            time.sleep(0.1)
        time.sleep(1.0)
        for index in range(keys):
            wanted, start = colours[(index + 1) % 2], time.perf_counter()
            screen.press()
            while screen.pixel(window) != wanted:
                if time.perf_counter() - start > 5:
                    sys.exit(f"key {index + 1} never showed")
            times.append((time.perf_counter() - start) * 1000)
            # Not in step with the terminal's own clock.
            time.sleep(0.1 + (index % 7) * 0.003)
    return times


def main():
    if sys.argv[1:] == ["--bare"]:
        return bare()
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--kitty", default="kitty")
    parser.add_argument("--keys", type=int, default=60)
    parser.add_argument("--budget", type=float, default=33.0, help="most milliseconds SyTUI may add")
    args = parser.parse_args()
    medians = {}
    for name, command in (
        ("bare", [sys.executable, os.path.abspath(__file__), "--bare"]),
        ("sytui", ["node", os.path.join(HERE, "latency-app.mjs")]),
    ):
        times = sorted(measure(args.kitty, command, args.keys))
        medians[name] = statistics.median(times)
        print(f"{name}: median {medians[name]:.1f} ms, p95 {times[int(len(times) * 0.95)]:.1f} ms")
    added = medians["sytui"] - medians["bare"]
    ok = added <= args.budget
    print(f"{'PASS' if ok else 'FAIL'} SyTUI adds {added:.1f} ms of {args.budget:.0f} ms")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
