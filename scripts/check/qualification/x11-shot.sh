#!/usr/bin/env bash
# Pixel screenshot of a command running in a real terminal on an X server, with
# no OS screen-capture permission. Runs on Linux (e.g. inside a container) with
# xvfb, xdotool, imagemagick, and kitty and/or xterm installed.
#
#   x11-shot.sh --terminal kitty|xterm --out shot.png [--cols 120] [--rows 36]
#               [--font-size 11] [--settle 6]
#               [--step sleep:2 --step key:Return --step type:hello ...] -- COMMAND...
#
# Steps run in order after SETTLE seconds, before the screenshot is taken:
#   sleep:SECONDS   wait          key:KEYSYM   xdotool key (ctrl+k, Return, ...)
#   type:TEXT       xdotool type  shot:PATH    extra screenshot at that point
#   click:X,Y       left click at window pixel X,Y
# SYTUI_QUAL_KITTY overrides the kitty binary. Uses $DISPLAY when set, otherwise
# starts a private Xvfb (1600x1000x24); the terminal window alone is captured for the run.
set -euo pipefail

terminal=kitty cols=120 rows=36 font=11 settle=6 out="" steps=()
while [ $# -gt 0 ]; do
  case "$1" in
    --terminal) terminal=$2; shift 2 ;;
    --out) out=$2; shift 2 ;;
    --cols) cols=$2; shift 2 ;;
    --rows) rows=$2; shift 2 ;;
    --font-size) font=$2; shift 2 ;;
    --settle) settle=$2; shift 2 ;;
    --step) steps+=("$2"); shift 2 ;;
    --) shift; break ;;
    *) echo "x11-shot: unknown option $1" >&2; exit 2 ;;
  esac
done
[ -n "$out" ] && [ $# -gt 0 ] || { echo "x11-shot: --out and a command are required" >&2; exit 2; }
mkdir -p "$(dirname "$out")"

cleanup() { [ -z "${term_pid:-}" ] || kill "$term_pid" 2>/dev/null || true; [ -z "${xvfb_pid:-}" ] || { kill "$xvfb_pid" 2>/dev/null; wait "$xvfb_pid" 2>/dev/null; } || true; }
trap cleanup EXIT

if [ -z "${DISPLAY:-}" ]; then
  export DISPLAY=:$((100 + $$ % 800))
  Xvfb "$DISPLAY" -screen 0 1600x1000x24 -nolisten tcp >/dev/null 2>&1 &
  xvfb_pid=$!
  for _ in $(seq 50); do xdpyinfo >/dev/null 2>&1 && break; sleep 0.1; done
fi

title="x11-shot-$$"
quoted=$(printf '%q ' "$@")
case "$terminal" in
  kitty)
    "${SYTUI_QUAL_KITTY:-kitty}" --title "$title" -o confirm_os_window_close=0 -o hide_window_decorations=yes \
      -o window_padding_width=0 -o remember_window_size=no -o "font_size=$font" -o "initial_window_width=${cols}c" \
      -o "initial_window_height=${rows}c" -o allow_remote_control=no sh -c "$quoted" &
    ;;
  xterm)
    LANG=C.UTF-8 xterm -u8 -tn xterm-256color -title "$title" -geometry "${cols}x${rows}" -fa DejaVuSansMono -fs "$font" -bg black -fg white +sb \
      -e sh -c "$quoted" &
    ;;
  *) echo "x11-shot: unknown terminal $terminal" >&2; exit 2 ;;
esac
term_pid=$!

wid=""
for _ in $(seq 100); do
  wid=$(xdotool search --name "$title" 2>/dev/null | tail -1 || true)
  [ -n "$wid" ] && break
  sleep 0.1
done
[ -n "$wid" ] || { echo "x11-shot: terminal window never appeared" >&2; exit 1; }
# No window manager: focus follows the pointer, so park it inside the window.
xdotool windowfocus "$wid" mousemove --window "$wid" 5 5 2>/dev/null || true
sleep "$settle"

shoot() { import -window "$wid" "$1"; echo "x11-shot: wrote $1 ($(identify -format '%wx%h' "$1"))"; }
for step in "${steps[@]}"; do
  case "$step" in
    sleep:*) sleep "${step#sleep:}" ;;
    click:*) IFS=, read -r cx cy <<<"${step#click:}"; xdotool mousemove --window "$wid" "$cx" "$cy" click 1 ;;
    key:*) xdotool windowfocus "$wid"; xdotool key --clearmodifiers "${step#key:}" ;;
    type:*) xdotool type --delay 40 "${step#type:}" ;;
    shot:*) shoot "${step#shot:}" ;;
    *) echo "x11-shot: unknown step $step" >&2; exit 2 ;;
  esac
done
shoot "$out"
