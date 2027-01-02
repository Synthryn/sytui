#!/usr/bin/env python3
"""Release check: do the letters beside SyTUI's pictures stay on the screen of a real Kitty?

usage: kitty-letters.py [--kitty PATH] [--out DIR]     (after `pnpm run build`)

Draws bars-app.mjs, whose text is in cells and whose progress bars are pictures, in a hidden Kitty
window and asks Kitty for the text of its screen. It fails when a letter before or after a bar is
missing, or when a bar is not a picture. Needs a display (`xvfb-run` when headless).
"""
import argparse, os, sys, tempfile

from real_terminal import APC, HERE, Kitty, keys, read_log, settle, version_of

# The value and the cells of the bar of each line, from the top.
LINES = [(1, 5), (18, 5), (50, 5), (99, 5), (18, 20), (18, 5), (97, 5)]


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--kitty", default="kitty")
    parser.add_argument("--out", default=None, help="keep the recording and the text here")
    args = parser.parse_args()
    out = os.path.abspath(args.out or tempfile.mkdtemp(prefix="sytui-kitty-letters-"))
    os.makedirs(out, exist_ok=True)
    log = os.path.join(out, "bars.log")
    app = [sys.executable, os.path.join(HERE, "real_terminal.py"), "--relay", log, "node", os.path.join(HERE, "bars-app.mjs")]
    with Kitty(args.kitty, app) as terminal:
        settle(log, quiet=3.0)
        text = terminal.screen()
    with open(os.path.join(out, "bars.txt"), "w") as file:
        file.write(text)
    # A bar drawn as a picture leaves its cells blank, in characters it would show blocks there. Its own
    # value follows a cell further on.
    expected = [f"ctx {value}% " + " " * width + f" {value}%|after" for value, width in LINES]
    shown = [line.strip() for line in text.splitlines() if line.strip()]
    bad = [f"line {at + 1}: {line!r} instead of {want!r}" for at, (line, want) in enumerate(zip(shown, expected)) if line != want]
    if len(shown) != len(expected):
        bad.append(f"{len(shown)} lines instead of {len(expected)}")
    if not any(keys(control).get(b"a") in (b"t", b"T") for control, _ in APC.findall(read_log(log)[0])):
        bad.append("no picture was sent")
    print("\n".join([version_of(args.kitty), *shown, *(["FAIL " + b for b in bad] or ["PASS"])]))
    print("recording in " + out, file=sys.stderr)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
