#!/usr/bin/env python3
"""termprobe.py: ask a real terminal what it is, save the raw replies as JSON test data.

Usage (inside the terminal under test):
    python3 termprobe.py --label kitty-0.32.2 --out replies.json [--wrap tmux]

Each query is written on its own, followed by a cursor position request (CSI 6 n) that every
terminal answers; the reply to the query is whatever arrived before that sentinel. A query that
moves the cursor is recorded as a leak (the terminal printed part of the query as text).
--wrap tmux sends each query inside tmux's passthrough envelope (the sentinel is never wrapped).
Only the variables named in ENV_NAMES are recorded; the rest of the environment is not touched.
No dependencies beyond the Python 3 standard library.
"""
import argparse, fcntl, json, os, select, struct, sys, termios, time, tty

ESC = "\x1b"; CSI = ESC + "["; OSC = ESC + "]"; DCS = ESC + "P"; APC = ESC + "_"; ST = ESC + "\\"

ENV_NAMES = [
    "TERM", "COLORTERM", "TERM_PROGRAM", "TERM_PROGRAM_VERSION", "LC_TERMINAL", "LC_TERMINAL_VERSION",
    "KITTY_WINDOW_ID", "KITTY_PID", "KITTY_INSTALLATION_DIR", "KITTY_PUBLIC_KEY", "GHOSTTY_RESOURCES_DIR",
    "WEZTERM_PANE", "WEZTERM_EXECUTABLE", "ITERM_SESSION_ID", "ALACRITTY_SOCKET", "ALACRITTY_WINDOW_ID",
    "ALACRITTY_LOG", "WT_SESSION", "KONSOLE_VERSION", "KONSOLE_DBUS_SESSION", "VTE_VERSION", "XTERM_VERSION",
    "XTERM_LOCALE", "XTERM_SHELL", "MLTERM", "WINDOWID", "TMUX", "TMUX_PANE", "STY", "WINDOW", "TERMCAP",
    "ZELLIJ", "SSH_TTY", "SSH_CONNECTION", "MOSH_CONNECTION", "TERMINFO", "TERMINFO_DIRS", "LANG", "LC_ALL",
    "LC_CTYPE", "NO_COLOR", "FORCE_COLOR", "WAYLAND_DISPLAY", "XDG_SESSION_TYPE", "COLORFGBG",
    "SYTUI_RENDERER", "SYTUI_GRAPHICS",
]
# Values of these are replaced by "<set>": they are paths or secrets, only presence matters.
PRESENCE_ONLY = {"KITTY_PUBLIC_KEY", "TMUX", "TERMCAP", "KONSOLE_DBUS_SESSION", "ALACRITTY_SOCKET",
                 "ALACRITTY_LOG", "SSH_CONNECTION", "MOSH_CONNECTION"}


def hexname(name):
    return name.encode().hex().upper()


def decrqm(mode):
    return ("DECRQM ?%d" % mode, "%s?%d$p" % (CSI, mode))


def tcap(name):
    return ("XTGETTCAP %s" % name, "%s+q%s%s" % (DCS, hexname(name), ST))


QUERIES = [
    ("DA1", CSI + "c"),
    ("DA2", CSI + ">c"),
    ("DA3", CSI + "=c"),
    ("XTVERSION", CSI + ">q"),
    ("ENQ answerback", "\x05"),
] + [tcap(n) for n in ["TN", "name", "Co", "colors", "RGB", "Tc", "Smulx", "Setulc", "Su", "Ms", "hpa", "Sync",
                         "Ss", "Se", "setrgbf", "smkx", "kbs", "indn", "bce", "XT", "U8", "fullkbd", "query-os-name"]] + [
    decrqm(m) for m in [2026, 2027, 2031, 2048, 1004, 1016, 2004, 1049, 1000, 1002, 1003, 1006, 1015, 1007, 25, 7,
                        12, 80, 8452, 1070, 5522, 9001, 2028, 7727]
] + [
    ("Kitty keyboard CSI ? u", CSI + "?u"),
    ("XTQMODKEYS CSI ? 4 m", CSI + "?4m"),
    ("Kitty graphics a=q direct RGB 1x1", APC + "Gi=31,s=1,v=1,a=q,t=d,f=24;AAAA" + ST),
    ("Kitty graphics a=q file medium (missing file)", APC + "Gi=32,s=1,v=1,a=q,t=f,f=24;L25vbmV4aXN0ZW50LXRlcm1wcm9iZQ==" + ST),
    ("Kitty graphics a=q shm medium (missing name)", APC + "Gi=33,s=1,v=1,a=q,t=s,f=24;L25vbmV4aXN0ZW50LXRlcm1wcm9iZQ==" + ST),
    ("OSC 10 foreground", OSC + "10;?" + ST),
    ("OSC 11 background", OSC + "11;?" + ST),
    ("OSC 12 cursor colour", OSC + "12;?" + ST),
    ("OSC 4;1 palette red", OSC + "4;1;?" + ST),
    ("OSC 11 background (BEL terminated)", OSC + "11;?\x07"),
    ("DSR ?996 colour scheme", CSI + "?996n"),
    ("CSI 14 t text area pixels", CSI + "14t"),
    ("CSI 16 t cell pixels", CSI + "16t"),
    ("CSI 18 t text area cells", CSI + "18t"),
    ("CSI 15 t screen pixels", CSI + "15t"),
    ("XTSMGRAPHICS colour registers", CSI + "?1;1;0S"),
    ("XTSMGRAPHICS sixel geometry", CSI + "?2;1;0S"),
    ("DECRQSS SGR", DCS + "$qm" + ST),
    ("DECRQSS DECSCUSR", DCS + "$q q" + ST),
    ("OSC 22 pointer shape query", OSC + "22;?__current__" + ST),
    ("OSC 99 notification capabilities", OSC + "99;i=termprobe:p=?;" + ST),
    ("OSC 1337 ReportCellSize", OSC + "1337;ReportCellSize" + ST),
    ("OSC 52 query is not sent", ""),
]

# Printed at column 1 and followed by a cursor position request: the column tells how many cells the
# terminal advanced. A terminal that clusters graphemes advances 2 for each of the emoji samples.
WIDTH_SAMPLES = [
    ("ascii a", "a"),
    ("CJK U+4E2D", "\u4e2d"),
    ("emoji U+1F600", "\U0001F600"),
    ("VS16 heart U+2764 U+FE0F", "\u2764\ufe0f"),
    ("skin tone U+1F44D U+1F3FD", "\U0001F44D\U0001F3FD"),
    ("ZWJ family", "\U0001F468\u200d\U0001F469\u200d\U0001F467"),
    ("flag US", "\U0001F1FA\U0001F1F8"),
    ("combining e + U+0301", "e\u0301"),
    ("Devanagari kshi", "\u0915\u094d\u0937\u093f"),
    ("OSC 66 scaled text s=2 'a'", OSC + "66;s=2;a" + ST),
    ("OSC 66 explicit width w=2 'a'", OSC + "66;w=2;a" + ST),
]


def lat(b):
    return b.decode("latin-1")


class Tty:
    def __init__(self):
        self.fd = os.open("/dev/tty", os.O_RDWR | os.O_NOCTTY)
        self.saved = termios.tcgetattr(self.fd)
        tty.setraw(self.fd)
        self.buf = b""

    def close(self):
        termios.tcsetattr(self.fd, termios.TCSANOW, self.saved)
        os.close(self.fd)

    def write(self, text):
        data = text.encode("utf-8")
        while data:
            n = os.write(self.fd, data)
            data = data[n:]

    def winsize(self):
        rows, cols, xpix, ypix = struct.unpack("HHHH", fcntl.ioctl(self.fd, termios.TIOCGWINSZ, b"\0" * 8))
        return {"rows": rows, "columns": cols, "xpixel": xpix, "ypixel": ypix}

    def read_until_cpr(self, timeout):
        """Read until a CSI row ; col R arrives. Returns (bytes before it, (row, col) or None, ms to first byte)."""
        start = time.monotonic(); first = None
        while True:
            # A cursor position report is ESC [ digits ; digits R with nothing else inside.
            idx = 0
            while True:
                i = self.buf.find(b"\x1b[", idx)
                if i < 0:
                    break
                j = i + 2
                while j < len(self.buf) and (self.buf[j:j + 1].isdigit() or self.buf[j:j + 1] == b";"):
                    j += 1
                if j < len(self.buf) and self.buf[j:j + 1] == b"R" and self.buf[i + 2:j].count(b";") == 1:
                    row, col = self.buf[i + 2:j].split(b";")
                    if row and col:
                        before = self.buf[:i]; self.buf = self.buf[j + 1:]
                        return before, (int(row), int(col)), first
                idx = i + 2
            left = timeout - (time.monotonic() - start)
            if left <= 0:
                before = self.buf; self.buf = b""
                return before, None, first
            r, _, _ = select.select([self.fd], [], [], left)
            if r:
                chunk = os.read(self.fd, 65536)
                if chunk and first is None:
                    first = round((time.monotonic() - start) * 1000, 1)
                self.buf += chunk


def wrap_tmux(q):
    return DCS + "tmux;" + q.replace(ESC, ESC + ESC) + ST


def wrap_screen(q):
    return DCS + q + ST  # screen passes the body of a DCS straight to the terminal


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--label", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--wrap", choices=["none", "tmux", "screen"], default="none")
    ap.add_argument("--timeout", type=float, default=2.0)
    ap.add_argument("--note", default="")
    ap.add_argument("--settle", type=float, default=0.06,
                    help="seconds to keep listening after the sentinel (replies that travel through a multiplexer's passthrough arrive after it)")
    args = ap.parse_args()
    wrap = {"none": lambda q: q, "tmux": wrap_tmux, "screen": wrap_screen}[args.wrap]
    env = {}
    for name in ENV_NAMES:
        if name in os.environ:
            env[name] = "<set>" if name in PRESENCE_ONLY else os.environ[name]
    t = Tty()
    out = {"probe": "termprobe.py 1", "label": args.label, "note": args.note, "wrap": args.wrap,
           "settle_s": args.settle, "date": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "env": env,
           "encoding": "replies are bytes decoded as latin-1; encode('latin-1') gives the bytes back",
           "queries": [], "widths": []}
    try:
        out["ioctl_winsize"] = t.winsize()
        t.write(CSI + "2J" + CSI + "H")
        for name, q in QUERIES:
            if not q:
                continue
            t.write(CSI + "3;1H" + CSI + "2K")
            t0 = time.monotonic()
            t.write(wrap(q) + CSI + "6n")
            before, pos, first = t.read_until_cpr(args.timeout)
            late = b""
            if pos is None:  # no sentinel: give stragglers a moment, then carry on
                time.sleep(0.2)
            else:
                # some terminals answer after the sentinel (asynchronous replies): wait briefly for them
                r, _, _ = select.select([t.fd], [], [], args.settle)
                if r:
                    late = os.read(t.fd, 65536)
                    # keep reading while more arrives
                    while select.select([t.fd], [], [], min(0.05, args.settle))[0]:
                        late += os.read(t.fd, 65536)
            out["queries"].append({
                "name": name, "sent": lat(wrap(q).encode("utf-8")), "reply": lat(before),
                "late_reply": lat(late), "answered": bool(before or late),
                "first_byte_ms": first, "total_ms": round((time.monotonic() - t0) * 1000, 1),
                "sentinel": list(pos) if pos else None,
                "leaked_cells": (pos[1] - 1) if pos else None,
            })
        for name, s in WIDTH_SAMPLES:
            t.write(CSI + "5;1H" + CSI + "2K")
            t.write(s + CSI + "6n")
            before, pos, _ = t.read_until_cpr(args.timeout)
            out["widths"].append({"name": name, "sample": s if not s.startswith(OSC) else lat(s.encode()),
                                  "advance": (pos[1] - 1) if pos else None, "extra_reply": lat(before)})
        t.write(CSI + "2J" + CSI + "H")
    finally:
        t.close()
    with open(args.out, "w") as f:
        json.dump(out, f, indent=1, ensure_ascii=True)
    answered = sum(1 for q in out["queries"] if q["answered"])
    print("termprobe: %s: %d of %d queries answered, wrote %s" % (args.label, answered, len(out["queries"]), args.out))


if __name__ == "__main__":
    main()
