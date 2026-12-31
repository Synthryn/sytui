#!/usr/bin/env python3
"""Release check: does a real Kitty show the same page however the app came to it?

usage: kitty-pages.py [--kitty PATH] [--out DIR]     (after `pnpm run build`)

Photographs both pages of pages-app.mjs as the app starts on them, after switching to them, and
inside tmux with the pictures passed through. It fails when a switch leaves something of the other
page behind, when tmux changes the page, or when a seam shows between two boxes of one colour that
touch. Needs Pillow, tmux and a display (`xvfb-run` when headless).
"""
import argparse, os, subprocess, sys, tempfile

from PIL import Image, ImageChops

from kitty_window import PageWindow, read_json, wait_for

HERE = os.path.dirname(os.path.abspath(__file__))
COLUMNS, ROWS = 100, 30
TMUX_CONFIG = """set -g status off
set -g allow-passthrough all
set -as terminal-features ",xterm-kitty:RGB:usstyle"
set -g default-terminal tmux-256color
"""


def differences(left, right):
    """The number of pixels that differ visibly, and the box they lie in."""
    if left.size != right.size:
        return left.width * left.height, (0, 0, *left.size)
    changed = ImageChops.difference(left, right).convert("L").point(lambda value: 255 if value > 24 else 0)
    return changed.histogram()[255], changed.getbbox()


class Pages:
    def __init__(self, kitty, out):
        self.kitty, self.out = kitty, out

    def shoot(self, name, page, keys=(), tmux=False):
        rect, photo = os.path.join(self.out, name + ".json"), os.path.join(self.out, name + ".png")
        if os.path.exists(rect):
            os.remove(rect)
        command = ["node", os.path.join(HERE, "pages-app.mjs"), page, rect]
        server = os.path.join(self.out, "tmux.conf")
        if tmux:
            with open(server, "w") as file:
                file.write(TMUX_CONFIG)
            command = ["tmux", "-L", f"sytui-{os.getpid()}", "-f", server, "new-session", "env", "SYTUI_GRAPHICS=kitty", *command]
        try:
            with PageWindow(self.kitty, command, COLUMNS, ROWS) as window:
                wait_for(rect)
                window.photograph(photo)
                for key in keys:
                    window.remote("send-text", key)
                    window.photograph(photo, changed=True)
        finally:
            if tmux:
                subprocess.run(["tmux", "-L", f"sytui-{os.getpid()}", "kill-server"], capture_output=True)
        return Image.open(photo).convert("RGB"), read_json(rect)


def seams(image, rect):
    """How many colours the boxes that touch show, and the box round the odd ones."""
    cw, ch = image.width // COLUMNS, image.height // ROWS
    left, top = rect["column"] * cw, rect["row"] * ch
    boxes = image.crop((left, top, left + rect["width"] * cw, top + rect["height"] * ch))
    return differences(boxes, Image.new("RGB", boxes.size, boxes.getpixel((boxes.width // 4, boxes.height // 4))))


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--kitty", default="kitty")
    parser.add_argument("--out", default=None, help="keep the photographs here")
    args = parser.parse_args()
    out = os.path.abspath(args.out or tempfile.mkdtemp(prefix="sytui-kitty-pages-"))
    os.makedirs(out, exist_ok=True)
    pages = Pages(args.kitty, out)
    failed = False

    def report(name, found):
        nonlocal failed
        count, box = found
        failed |= count > 0
        print(f"{'FAIL' if count else 'PASS'} {name}" + (f": {count} px differ, within {box}" if count else ""))

    for page, other in (("1", "2"), ("2", "1")):
        fresh, rect = pages.shoot(f"page-{page}", page)
        report(f"page {page}: no seam between boxes that touch", seams(fresh, rect))
        report(f"page {page}: the same after a visit to page {other}", differences(fresh, pages.shoot(f"page-{page}-back", page, [other, page])[0]))
        report(f"page {page}: the same when switched to", differences(fresh, pages.shoot(f"page-{page}-switched", other, [page])[0]))
        report(f"page {page}: the same inside tmux", differences(fresh, pages.shoot(f"page-{page}-tmux", page, tmux=True)[0]))
    print("photographs in " + out, file=sys.stderr)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
