#!/usr/bin/env python3
"""Release check: does SyTUI keep its pictures in a real Kitty?

usage: kitty-images.py [--kitty PATH] [--out DIR]     (after `pnpm run build`)

Starts a hidden Kitty window for each of chat, sheet and font zoom, records what the app and the
terminal say to each other, and fails if Kitty refused a picture command or the app ended without
pictures. Needs a display: on a headless Linux machine run it under `xvfb-run`.
"""
import argparse, json, os, sys, tempfile

from real_terminal import APC, HERE, Kitty, keys, read_log, refusals, settle, version_of

CLEAR = b"\x1b[2J"


def scan(log_path):
    """Pictures alive at the end of the recording, and the refusals the app did not ask for."""
    output, answers, _ = read_log(log_path)
    live = set()
    for part in output.split(CLEAR):
        live.clear()  # a full clear takes every picture off the screen
        for control, _ in APC.findall(part):
            command = keys(control)
            action, image = command.get(b"a"), command.get(b"i")
            if action in (b"t", b"T"):
                live.add(image)
            elif action == b"d" and command.get(b"d") == b"I":
                live.discard(image)
    return len(live), refusals(output, answers)


def run(kitty, out, scenario):
    log = os.path.join(out, scenario + ".log")
    app = [sys.executable, os.path.join(HERE, "real_terminal.py"), "--relay", log, "node", os.path.join(HERE, "release-app.mjs")]
    with Kitty(kitty, app) as terminal:
        key = lambda name: (terminal.remote("send-key", name), settle(log))
        settle(log, quiet=3.0)
        if scenario == "chat":
            for _ in range(3):
                key("enter")
        elif scenario == "sheet":
            for name in ("tab", "enter", "escape", "enter", "escape"):
                key(name)
        else:
            for size in (9, 12, 9, 12):
                terminal.remote("set-font-size", str(size))
                # A refused frame shows only after the engine's 5 s answer limit.
                settle(log, quiet=8.0)
        return scan(log)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--kitty", default="kitty")
    parser.add_argument("--out", default=None, help="keep the recordings here")
    args = parser.parse_args()
    out = args.out or tempfile.mkdtemp(prefix="sytui-kitty-images-")
    os.makedirs(out, exist_ok=True)
    version = version_of(args.kitty)
    failed = False
    for scenario in ("chat", "sheet", "zoom"):
        live, errors = run(args.kitty, out, scenario)
        ok = live > 0 and not errors
        failed |= not ok
        print(json.dumps(dict(scenario=scenario, terminal=version, ok=ok, images_at_end=live, refused=errors[:3])))
    print("recordings in " + out, file=sys.stderr)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
