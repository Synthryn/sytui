#!/usr/bin/env python3
"""Release check: are the labels of SyTUI's controls in the middle of the pixels a real Kitty draws?

usage: kitty-centring.py [--kitty PATH] [--out DIR] [--fail PX]     (after `pnpm run build`)

Draws the `sizes`, `dialog` and `beside` pages of centring-app.mjs in a hidden Kitty window, takes Kitty's own
screenshot, and measures inside each control's cells where the ink of the label sits. It fails when a
label is more than PX (1.5) off the middle, when controls of one size are painted in different heights,
when a filled control has a hole in its fill, when a one-row badge is more than 1 px off the middle of
the button beside it, or when a `justify-start` label does not start at the left. Needs Pillow and a display (`xvfb-run` when headless).
"""
import argparse, collections, json, os, re, subprocess, sys, tempfile, time

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
COLUMNS, ROWS = 100, 30


def far(a, b):
    return max(abs(x - y) for x, y in zip(a, b))


def luminance(p):
    return 0.3 * p[0] + 0.59 * p[1] + 0.11 * p[2]


def start_as(kitty):
    """Kitty before 0.35 cannot start hidden."""
    text = subprocess.run([kitty, "--help"], capture_output=True, text=True, check=True).stdout
    return "hidden" if "hidden" in text.split("--start-as", 1)[1][:600] else "minimized"


def measure(image, rects, limit):
    """One line per control, and what is wrong with the page."""
    px = image.load()
    cw, ch = image.width // COLUMNS, image.height // ROWS
    lines, bad, heights, boxes = [], [], collections.defaultdict(set), {}
    for name, rect in rects.items():
        x1, y1 = rect["column"] * cw, rect["row"] * ch
        x2, y2 = x1 + rect["width"] * cw, y1 + rect["height"] * ch
        middle = (x1 + x2) // 2
        outside = px[max(0, x1 - 4), y1 + 2]
        # The painted box: the pixels of the middle column that differ from what is around the control.
        painted = [y for y in range(max(0, y1 - ch // 2), min(image.height, y2 + ch // 2)) if far(px[middle, y], outside) > 6]
        top, bottom = (painted[0], painted[-1]) if painted else (y1, y2 - 1)
        fill = collections.Counter(px[x, y] for x in range(x1 + 5, x2 - 5) for y in range(top + 4, bottom - 3)).most_common(1)[0][0]
        ink = [
            (x, y)
            for x in range(x1 + 4, x2 - 4)
            for y in range(top + 3, bottom - 2)
            if far(px[x, y], fill) > 60 and abs(luminance(px[x, y]) - luminance(fill)) > 60
        ]
        if not ink:
            bad.append(f"{name}: no label")
            continue
        xs, ys = [x for x, _ in ink], [y for _, y in ink]
        left, right = min(xs) - x1, x2 - 1 - max(xs)
        above, below = min(ys) - top, bottom - max(ys)
        heights[name.split("/")[0]].add(bottom - top + 1)
        boxes[name] = (top, bottom)
        starts = name.endswith(("/input", "/start"))  # the text starts at the left
        if name.endswith("/start") and left >= 3 * cw:  # two cells of padding
            bad.append(f"{name}: starts {left} px from the left")
        lines.append(f"{name:18} left {left:3} right {right:3}   above {above:2} below {below:2}")
        if abs(above - below) / 2 > limit:
            bad.append(f"{name}: {(above - below) / 2:+.1f} px from top to bottom")
        if not starts and abs(left - right) / 2 > limit:
            bad.append(f"{name}: {(left - right) / 2:+.1f} px from left to right")
        if far(fill, outside) > 6:
            # The label stays a cell away from the sides: these two bands hold fill and nothing else.
            holes = sum(far(px[x, y], fill) > 6 for x in (x1 + cw // 2, x2 - cw // 2) for y in range(top + ch // 4, bottom - ch // 4))
            if holes:
                bad.append(f"{name}: a hole in the fill ({holes} px)")
    if "badge/beside" in boxes:
        off = (sum(boxes["badge/beside"]) - sum(boxes["default/save"])) / 2
        lines.append(f"badge beside a button: {off:+.1f} px")
        if abs(off) > 1:
            bad.append(f"badge/beside: {off:+.1f} px from the middle of the button")
    for size, seen in heights.items():
        if len(seen) > 1:
            bad.append(f"{size}: painted heights {sorted(seen)} px")
    return lines, bad


def wait_for(path, limit=30.0):
    end = time.monotonic() + limit
    while time.monotonic() < end:
        if os.path.exists(path) and os.path.getsize(path):
            return
        time.sleep(0.1)
    sys.exit(f"{path} was not written within {limit:.0f} s")


def photograph(kitty, out, page):
    rects, photo = os.path.join(out, page + ".json"), os.path.join(out, page + ".png")
    for path in (rects, photo):
        if os.path.exists(path):
            os.remove(path)
    socket = "unix:" + os.path.join(tempfile.mkdtemp(prefix="sytui-kitty-"), "s")
    env = {k: v for k, v in os.environ.items() if not re.match(r"KITTY_|TMUX|ZELLIJ|STY$|SSH_|REX_|SYTUI_|NO_COLOR", k)}
    options = [
        "allow_remote_control=yes", "font_size=12", "remember_window_size=no",
        f"initial_window_width={COLUMNS}c", f"initial_window_height={ROWS}c",
        "window_padding_width=0", "window_margin_width=0", "placement_strategy=top-left", "cursor_blink_interval=0",
    ]
    terminal = subprocess.Popen(
        [kitty, "--config=NONE", f"--start-as={start_as(kitty)}", *(a for o in options for a in ("-o", o)),
         "--listen-on", socket, "--", "node", os.path.join(HERE, "centring-app.mjs"), page, rects],
        env=env,
    )
    try:
        wait_for(rects)
        previous = None
        # Pictures arrive after the text: photograph until two photographs agree.
        for _ in range(10):
            time.sleep(1.0)
            subprocess.run([kitty, "@", "--to", socket, "screenshot", photo], check=True, capture_output=True, timeout=30)
            wait_for(photo)
            with open(photo, "rb") as file:
                current = file.read()
            if current == previous:
                break
            previous = current
    finally:
        terminal.kill()
        terminal.wait()
    with open(rects) as file:
        return Image.open(photo).convert("RGB"), json.load(file)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--kitty", default="kitty")
    parser.add_argument("--out", default=None, help="keep the photographs here")
    parser.add_argument("--fail", type=float, default=1.5, help="largest offset in px")
    args = parser.parse_args()
    out = os.path.abspath(args.out or tempfile.mkdtemp(prefix="sytui-kitty-centring-"))
    os.makedirs(out, exist_ok=True)
    failed = False
    for page in ("sizes", "dialog", "beside"):
        lines, bad = measure(*photograph(args.kitty, out, page), args.fail)
        failed |= bool(bad)
        print("\n".join([f"== {page}", *lines, *(["FAIL " + b for b in bad] or ["PASS"])]))
    print("photographs in " + out, file=sys.stderr)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
