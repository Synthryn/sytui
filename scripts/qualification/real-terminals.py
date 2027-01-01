#!/usr/bin/env python3
"""Release check: what only a real terminal shows of SyTUI's pictures.

usage: real-terminals.py [--kitty PATH] [--tmux PATH] [--only seams|pages|tmux] [--out DIR]
       (after `pnpm run build`)

seams  in Kitty's own screenshot, areas of one colour are even where pictures meet each other,
       cells, or the background of text drawn as a picture, at several font sizes.
pages  going from page A to B and back leaves Kitty with the text and the pictures it has when
       the page is opened directly.
tmux   inside tmux inside Kitty, with tmux's default settings and with `allow-passthrough on`:
       no refused picture command, no stray characters, every word, also after a split and a
       resize, and the shell as it was after the app's exit.

Starts hidden Kitty windows and prints one JSON line per check. Needs a display (`xvfb-run` when
headless), tmux for `tmux`, and Pillow for `seams`, which needs a Kitty with `@ screenshot`.
"""
import argparse, base64, collections, hashlib, json, os, re, shlex, shutil, subprocess, sys, tempfile, zlib

from real_terminal import APC, COLUMNS, HERE, ROWS, Kitty, clean_env, keys, read_log, refusals, settle, version_of, wait_until, written

APP = os.path.join(HERE, "pages-app.mjs")
RELAY = os.path.join(HERE, "real_terminal.py")

# seams
FILL, SAME, INK, REACH = (0x1D, 0x4E, 0xD8), 2, 150, 3
FONT_SIZES = (9, 10, 11, 12, 13)
# The pictures an area must hold at least, or it measures cells only.
AREA_PICTURES = {"joined": 1, "rounded": 4, "small": 4, "text": 2}
ROUNDED = ("rounded", "small")

# The commands and cursor moves that decide which pictures are on the screen, and where.
SCREEN = re.compile(rb"\x1b_G(?P<control>[^;\x1b]*)(?:;(?P<payload>[^\x1b]*))?\x1b\\|\x1b\[(?P<row>\d*)(?:;(?P<column>\d*))?H|(?P<save>\x1b7)|(?P<restore>\x1b8)|(?P<clear>\x1b\[2J)")


def record(log, page, extra=()):
    """The command that runs the app on `page` with everything it says recorded in `log`."""
    return [sys.executable, RELAY, "--relay", log, "node", APP, page, *extra]


def pictures(log):
    """What Kitty shows at the end of the recording: one entry per placement, by where it is and
    which pixels it shows. Image and placement numbers are left out."""
    output, _, files = read_log(log)
    images, placed, pending = {}, {}, None
    cursor = saved = (1, 1)
    unnamed = 0

    def pixels(command, payload):
        data = files[payload] if command.get(b"t") == b"t" else base64.b64decode(payload)
        return zlib.decompress(data) if command.get(b"o") == b"z" else data

    def place(command):
        nonlocal unnamed
        if command.get(b"U") == b"1":
            return  # a virtual placement draws nothing by itself
        number = command.get(b"p")
        if number is None:
            unnamed += 1
            number = -unnamed
        placed[command[b"i"], number] = (cursor, command)

    for match in SCREEN.finditer(output):
        if match["row"] is not None:
            cursor = (int(match["row"] or 1), int(match["column"] or 1))
        elif match["save"]:
            saved = cursor
        elif match["restore"]:
            cursor = saved
        elif match["clear"]:
            placed.clear()
        else:
            command, payload = keys(match["control"]), match["payload"] or b""
            if pending is not None:
                pending[1].append(payload)
                if command.get(b"m") == b"1":
                    continue
                command, chunks = pending
                payload, pending = b"".join(chunks), None
            elif command.get(b"m") == b"1":
                pending = (command, [payload])
                continue
            action = command.get(b"a", b"t")
            if action in (b"t", b"T"):
                image = command[b"i"]
                for key in [key for key in placed if key[0] == image]:
                    del placed[key]  # sending an image again takes its placements away
                images[image] = (command, bytearray(pixels(command, payload)))
                if action == b"T":
                    place(command)
            elif action == b"f":
                sent, data = images[command[b"i"]]
                width, depth = int(sent[b"s"]), 3 if sent.get(b"f") == b"24" else 4
                x, y, w, h = (int(command.get(k, 0)) for k in (b"x", b"y", b"s", b"v"))
                part = pixels(command, payload)
                for row in range(h):
                    start = ((y + row) * width + x) * depth
                    data[start : start + w * depth] = part[row * w * depth : (row + 1) * w * depth]
            elif action == b"p":
                place(command)
            elif action == b"d":
                target, image = command.get(b"d", b"a"), command.get(b"i")
                if target in (b"a", b"A"):
                    placed.clear()
                elif target in (b"i", b"I"):
                    number = command.get(b"p")
                    for key in [key for key in placed if key[0] == image and number in (None, key[1])]:
                        del placed[key]
                    if target == b"I" and not any(key[0] == image for key in placed):
                        images.pop(image, None)
                else:
                    raise RuntimeError(f"a delete this check cannot follow: {match['control']!r}")

    depths = sorted({int(command.get(b"z", 0)) for _, command in placed.values()})
    negative = sum(z < 0 for z in depths)
    shown = []
    for (image, _), ((row, column), command) in placed.items():
        sent, data = images[image]
        number = lambda k, missing=0: int(command.get(k, missing))
        if sent.get(b"f") == b"100":
            part, width, height = bytes(data), 0, 0
        else:
            stride, depth = int(sent[b"s"]), 3 if sent.get(b"f") == b"24" else 4
            x, y = number(b"x"), number(b"y")
            width, height = number(b"w", stride - x), number(b"h", int(sent[b"v"]) - y)
            part = b"".join(data[((y + r) * stride + x) * depth : ((y + r) * stride + x + width) * depth] for r in range(height))
        shown.append((
            row, column, number(b"X"), number(b"Y"), number(b"c"), number(b"r"),
            depths.index(number(b"z")) - negative, width, height, hashlib.sha256(part).hexdigest()[:12],
        ))
    return sorted(shown)


# ---- seams ----


def outside(x, y, box, radius):
    """Whether the pixel lies beyond a corner of `box` rounded by `radius`."""
    x1, y1, x2, y2 = box
    dx, dy = max(x1 + radius - x, x - (x2 - 1 - radius), 0), max(y1 + radius - y, y - (y2 - 1 - radius), 0)
    return dx * dx + dy * dy > radius * radius


def blemishes(px, box, radius):
    """Pixels of `box`, its corners rounded by `radius`, that are neither the fill nor the soft
    edge of a white letter."""
    x1, y1, x2, y2 = box
    seen = {(x, y) for x in range(x1, x2) for y in range(y1, y2) if not (radius and outside(x, y, box, radius))}
    ink = {p for p in seen if px[p][0] >= INK}
    near = range(-REACH, REACH + 1)
    return sorted(
        (x, y)
        for x, y in seen
        if max(abs(a - b) for a, b in zip(px[x, y], FILL)) > SAME
        and not (
            all(a >= b - SAME for a, b in zip(px[x, y], FILL))
            and any((x + dx, y + dy) in ink for dx in near for dy in near)
        )
    )


def seams(kitty, out):
    if subprocess.run([kitty, "@", "screenshot", "--help"], capture_output=True).returncode:
        yield dict(check="seams", ok=True, skipped="this Kitty has no screenshot command: nothing was measured")
        return
    from PIL import Image

    odd = False
    for font_size in FONT_SIZES:
        log, rects, photo = (os.path.join(out, f"seams-{font_size}.{kind}") for kind in ("log", "json", "png"))
        if os.path.exists(rects):
            os.remove(rects)
        with Kitty(kitty, record(log, "seams", (rects,)), font_size) as terminal:
            wait_until(lambda: written(rects), "the seams page")
            settle(log, quiet=1.5)
            terminal.photograph(photo)
        image = Image.open(photo).convert("RGB")
        px = image.load()
        cw, ch = image.width // COLUMNS, image.height // ROWS
        odd |= cw % 2 == 1 or ch % 2 == 1
        placed = pictures(log)
        with open(rects) as file:
            areas = json.load(file)
        problems = []
        for name, least in AREA_PICTURES.items():
            rect = areas[name]
            left, top, right, bottom = rect["column"], rect["row"], rect["column"] + rect["width"], rect["row"] + rect["height"]
            x1, y1, x2, y2 = left * cw, top * ch, right * cw, bottom * ch
            inside = sum(
                row - 1 < bottom and row - 1 + max(r, 1) > top and column - 1 < right and column - 1 + max(c, 1) > left
                for row, column, _, _, c, r, *_ in placed
            )
            if inside < least:
                problems.append(f"{name}: {inside} pictures, not {least}: nothing to measure")
            # Rounded by a whole cell, which is more than the box is: its own soft edge stays out.
            bad = blemishes(px, (x1, y1, x2, y2), ch if name in ROUNDED else 0)
            if bad:
                x, y = bad[0]
                problems.append(f"{name}: {len(bad)} pixels off, first {x},{y} is {px[x, y]} in cell {x // cw},{y // ch}")
        yield dict(check="seams", font_size=font_size, cell=f"{cw}x{ch}", ok=not problems, pictures=len(placed), problems=problems)
    if not odd:
        yield dict(check="seams", ok=False, problems=["no font size gave a cell of odd width or height"])


# ---- pages ----


def seen(terminal, log, page):
    """Text and pictures once `page` is on screen and the app has stopped writing."""
    wait_until(lambda: f"page-{page}" in terminal.screen(), f"page {page}")
    settle(log, quiet=1.5)
    return terminal.screen("--ansi"), pictures(log)


SGR = re.compile(r"\x1b\[([0-9:;]*)m")


def shown_text(ansi):
    """`ansi` as one list of cells per row. The colour of a letter that is not there does not show,
    so a blank cell keeps only its background and the lines drawn through it."""
    rows = []
    for line in ansi.split("\n"):
        style, cells = {}, []
        for index, part in enumerate(SGR.split(line)):
            if index % 2:
                for code in part.split(";"):
                    number = int(code.split(":")[0] or 0)
                    if number == 0:
                        style = {}
                    elif number in (38, 39) or 30 <= number <= 37 or 90 <= number <= 97:
                        style["foreground"] = code
                    elif number in (48, 49) or 40 <= number <= 47 or 100 <= number <= 107:
                        style["background"] = code
                    else:
                        style[{22: 1, 23: 3, 24: 4, 27: 7, 29: 9}.get(number, number)] = code
                continue
            lined = any(style.get(key, "").split(":")[0] in ("4", "7", "9") for key in (4, 7, 9))
            for character in part:
                drawn = {k: v for k, v in style.items() if k in ("background", 4, 7, 9) or character != " " or lined}
                cells.append((character, tuple(sorted(map(str, drawn.values())))))
        while cells and cells[-1] == (" ", ()):
            cells.pop()
        rows.append(cells)
    return rows


def differences(direct, returned):
    (text, placed), (other_text, other_placed) = direct, returned
    problems = []
    rows, others = shown_text(text), shown_text(other_text)
    if rows != others:
        row = next((i for i, (a, b) in enumerate(zip(rows, others)) if a != b), min(len(rows), len(others)))
        a, b = (text.split("\n")[row : row + 1], other_text.split("\n")[row : row + 1])
        problems.append(f"text differs from row {row + 1}: {a!r} opened, {b!r} returned to")
    opened, came = collections.Counter(placed), collections.Counter(other_placed)
    for what, extra in (("left over", came - opened), ("missing", opened - came)):
        if extra:
            row, column, _, _, c, r, z, width, height, _ = next(iter(extra))
            problems.append(f"{sum(extra.values())} pictures {what}, one at row {row} column {column}: {c}x{r} cells, {width}x{height} px, layer {z}")
    return problems


def pages(kitty, out):
    direct = {}
    for page in ("alpha", "beta"):
        log = os.path.join(out, f"pages-{page}.log")
        with Kitty(kitty, record(log, page)) as terminal:
            direct[page] = seen(terminal, log, page)
    log = os.path.join(out, "pages-turned.log")
    with Kitty(kitty, record(log, "alpha")) as terminal:
        seen(terminal, log, "alpha")
        for page, way in (("beta", "alpha to beta"), ("alpha", "and back")):
            terminal.remote("send-text", "n")
            came = seen(terminal, log, page)
            problems = differences(direct[page], came)
            if not direct[page][1]:
                problems.append("the page has no pictures: nothing to compare")
            problems += refusals(*read_log(log)[:2])[:3]
            yield dict(check="pages", turn=way, ok=not problems, pictures=len(came[1]), problems=problems)


# ---- tmux ----

PASSTHROUGH = "set -g allow-passthrough on\nset -as terminal-features ',xterm-kitty:RGB:usstyle'\n"
PAGE_WORDS = {"page", "alpha", "Orchard", "apples", "pears", "quinces", "tide", "table"}
SHELL_WORDS = {"a", "kept", "line"}
STYLE = re.compile(r"\x1b\[[0-9;:]*m|\x1b\]8;[^\x1b\x07]*(?:\x07|\x1b\\)|[\x0e\x0f]")
WORD = re.compile(r"[A-Za-z0-9]+")


def problems_in(captured, on_kitty):
    """What is wrong with the pane and with Kitty's screen above tmux's status line."""
    plain = STYLE.sub("", captured)
    problems = []
    if "\x1b" in plain:
        problems.append(f"an escape sequence is left: {plain[plain.index(chr(27)):][:40]!r}")
    words = set(WORD.findall(plain))
    if missing := PAGE_WORDS - words:
        problems.append(f"missing words: {sorted(missing)}")
    if stray := words - PAGE_WORDS:
        problems.append(f"stray letters in the pane: {sorted(stray)[:8]}")
    if stray := set(WORD.findall("\n".join(on_kitty.split("\n")[: ROWS - 1]))) - PAGE_WORDS:
        problems.append(f"stray letters in Kitty: {sorted(stray)[:8]}")
    return problems


def tmux_session(kitty, tmux, out, mode):
    log, config = os.path.join(out, f"tmux-{mode}.log"), os.path.join(out, f"tmux-{mode}.conf")
    with open(config, "w") as file:
        file.write(PASSTHROUGH if mode == "passthrough" else "")
    socket = os.path.join(tempfile.mkdtemp(prefix="sytui-tmux-"), "s")
    env = clean_env()

    def run(*args):
        return subprocess.run([tmux, "-S", socket, *args], env=env, capture_output=True, text=True, timeout=30).stdout

    def pane(*flags):
        lines = [line.rstrip() for line in run("capture-pane", "-p", *flags, "-t", "app:0.0").split("\n")]
        while lines and not lines[-1]:
            lines.pop()
        return lines

    def enter(line):
        run("send-keys", "-t", "app:0.0", "-l", line)
        run("send-keys", "-t", "app:0.0", "Enter")

    def redrawn(act):
        """Does `act` and waits until what follows from it has reached Kitty."""
        size = os.path.getsize(log)
        act()
        wait_until(lambda: os.path.getsize(log) > size, "tmux drawing")
        settle(log, quiet=2.0)

    command = [
        sys.executable, RELAY, "--relay-answers", log, tmux, "-u", "-S", socket, "-f", config,
        "new-session", "-s", "app", "env", "PS1=$ ", "bash", "--norc", "--noprofile",
    ]
    result = lambda step, problems: dict(check="tmux", settings=mode, step=step, ok=not problems, problems=problems)
    with Kitty(kitty, command) as terminal:
        try:
            wait_until(lambda: pane()[-1:] == ["$"], "the shell in tmux")
            opt_in = "SYTUI_GRAPHICS=kitty " if mode == "passthrough" else ""
            enter(f"a() {{ {opt_in}node {shlex.quote(APP)} alpha mono; }}; clear; echo kept-line")
            wait_until(lambda: pane() == ["kept-line", "$"], "the cleared shell")
            before = pane("-e")

            def check(step):
                problems = problems_in("\n".join(pane("-e")), terminal.screen())
                problems += [f"refused: {error}" for error in refusals(*read_log(log)[:2])[:3]]
                uploaded = any(keys(control).get(b"a") == b"t" for control, _ in APC.findall(read_log(log)[0]))
                if uploaded != (mode == "passthrough"):
                    problems.append("pictures reached Kitty" if uploaded else "no picture reached Kitty")
                return result(step, problems)

            def start():
                enter("a")
                wait_until(lambda: run("display-message", "-p", "-t", "app:0.0", "#{alternate_on}").strip() == "1", "the app in the pane")

            redrawn(start)
            yield check("start")
            redrawn(lambda: run("split-window", "-d", "-h", "-t", "app:0.0", "sleep 600"))
            yield check("split")
            redrawn(lambda: run("resize-pane", "-t", "app:0.0", "-x", "40"))
            yield check("resize")
            run("send-keys", "-t", "app:0.0", "C-c")
            expected = before[:-1] + ["$ a", before[-1]]
            try:
                wait_until(lambda: pane("-e") == expected, "the shell after the exit", limit=10)
                yield result("exit", [])
            except RuntimeError as error:
                yield result("exit", [f"{error}: {pane('-e')[:6]!r}"])
        finally:
            run("kill-server")


def tmux_checks(kitty, tmux, out):
    for mode in ("default", "passthrough"):
        try:
            yield from tmux_session(kitty, tmux, out, mode)
        except RuntimeError as error:
            yield dict(check="tmux", settings=mode, ok=False, problems=[str(error)])


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--kitty", default="kitty")
    parser.add_argument("--tmux", default="tmux")
    parser.add_argument("--only", choices=("seams", "pages", "tmux"))
    parser.add_argument("--out", default=None, help="keep the recordings and photographs here")
    args = parser.parse_args()
    out = os.path.abspath(args.out or tempfile.mkdtemp(prefix="sytui-real-terminals-"))
    os.makedirs(out, exist_ok=True)
    version = version_of(args.kitty)
    failed = False

    def report(line):
        nonlocal failed
        failed |= not line["ok"]
        print(json.dumps(dict(line, terminal=version)), flush=True)

    def tmux_or_missing():
        path = shutil.which(args.tmux)
        if path is None:
            yield dict(check="tmux", ok=False, problems=[f"{args.tmux} is not installed; --only seams or --only pages leaves it out"])
        else:
            yield from tmux_checks(args.kitty, path, out)

    checks = dict(seams=lambda: seams(args.kitty, out), pages=lambda: pages(args.kitty, out), tmux=tmux_or_missing)
    for name, check in checks.items():
        if args.only in (None, name):
            # One check that cannot run leaves the others their say.
            try:
                for line in check():
                    report(line)
            except (RuntimeError, subprocess.CalledProcessError) as error:
                detail = getattr(error, "stderr", None)
                report(dict(check=name, ok=False, problems=[str(error), *([detail.decode(errors="replace").strip()] if detail else [])]))
    print("recordings in " + out, file=sys.stderr)
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
