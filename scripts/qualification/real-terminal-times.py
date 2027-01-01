#!/usr/bin/env python3
"""How long a real terminal takes from a key to the finished answer, with SyTUI and with a bare echo.

    real-terminal-times.py                                     # a Kitty window of its own
    real-terminal-times.py --open "open -na Ghostty --args -e" # any terminal that runs a command

A key goes to the app, its frame goes to the terminal, and a question behind the frame is answered
once the terminal has taken all of it in. What the terminal then needs to draw it is not included.
The times are printed as JSON; nothing is judged. Run it on a quiet machine after `pnpm run build`.
"""
import argparse, fcntl, json, os, pty, select, shlex, statistics, subprocess, sys, tempfile, termios, time, tty

from real_terminal import HERE, Kitty, clean_env, wait_until, written

FIXTURES = os.path.join(HERE, "..", "bench", "pty-latency", "fixtures")
APPS = {"echo": "echo.mjs", "counter": "counter.mjs", "counter with pictures": "counter-tab.mjs"}
# No terminal knows this mode, and each says so: the app never asks for it itself.
QUESTION, ANSWER = b"\x1b[?7777$p", b"\x1b[?7777;0$y"
FRAME_END = b"\x1b[?2026l"
QUIET, GAP, LIMIT = 0.3, 0.1, 5.0


def measure(command, count):
    """Milliseconds from each key to the terminal's answer behind the frame it caused."""
    pid, child = pty.fork()
    if pid == 0:
        os.environ["NODE_ENV"] = "production"
        os.execvp(command[0], command)
    fcntl.ioctl(child, termios.TIOCSWINSZ, fcntl.ioctl(0, termios.TIOCGWINSZ, b"\0" * 8))

    def passed(limit):
        """Passes one read on in either direction; says what the app wrote and whether we were answered."""
        output, answered = b"", False
        for fd in select.select([0, child], [], [], limit)[0]:
            data = os.read(fd, 65536)
            if fd == child:
                output += data
                os.write(1, data)
            else:
                answered = ANSWER in data
                data = data.replace(ANSWER, b"")
                if data:
                    os.write(child, data)
        return output, answered

    def settle(quiet):
        end, last = time.monotonic() + LIMIT, time.monotonic()
        while time.monotonic() < end and time.monotonic() - last < quiet:
            if passed(0.02)[0]:
                last = time.monotonic()

    settle(1.5)
    times = []
    try:
        for _ in range(count):
            settle(QUIET)
            began, seen, asked, synchronized = time.monotonic(), b"", False, False
            os.write(child, b"j")
            while time.monotonic() - began < LIMIT:
                output, answered = passed(0.05)
                if answered:
                    times.append((time.monotonic() - began) * 1000)
                    break
                seen += output
                synchronized |= b"\x1b[?2026h" in seen
                if output and not asked and (not synchronized or FRAME_END in seen):
                    asked = True
                    os.write(1, QUESTION)
            time.sleep(GAP)
    finally:
        os.kill(pid, 9)
        os.waitpid(pid, 0)
        os.close(child)
    if len(times) != count:
        raise RuntimeError(f"{len(times)} of {count} keys were answered")
    return times


def inside(out, count):
    """Runs in the measured terminal; the figures go to `out` in one piece."""
    saved = termios.tcgetattr(0)
    tty.setraw(0)
    try:
        report = {}
        for name, fixture in APPS.items():
            times = measure(["node", os.path.join(FIXTURES, fixture)], count)
            quantiles = statistics.quantiles(times, n=20, method="inclusive")
            report[name] = dict(p50=round(quantiles[9], 1), p95=round(quantiles[18], 1), n=len(times))
            os.write(1, b"\x1bc")
    except Exception as error:
        report = dict(error=str(error))
    finally:
        termios.tcsetattr(0, termios.TCSADRAIN, saved)
    with open(out + ".part", "w") as file:
        json.dump(report, file)
    os.rename(out + ".part", out)


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--kitty", default="kitty")
    parser.add_argument("--open", help="what starts another terminal; the command to run is appended")
    parser.add_argument("--keys", type=int, default=40)
    parser.add_argument("--inside", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args.inside:
        return inside(args.inside, args.keys)
    out = os.path.join(tempfile.mkdtemp(prefix="sytui-times-"), "times.json")
    command = [sys.executable, os.path.abspath(__file__), "--inside", out, "--keys", str(args.keys)]
    limit = 60 + 3 * args.keys
    if args.open:
        subprocess.run([*shlex.split(args.open), *command], env=clean_env(), check=True, stdout=sys.stderr)
        wait_until(lambda: written(out), args.open, limit)
    else:
        with Kitty(args.kitty, command):
            wait_until(lambda: written(out), "Kitty", limit)
    with open(out) as file:
        report = json.load(file)
    print(json.dumps(dict(terminal=args.open or "kitty", milliseconds=report)))
    sys.exit(1 if "error" in report else 0)


if __name__ == "__main__":
    main()
