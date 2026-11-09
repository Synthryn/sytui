# Terminal route qualification matrix

SyTUI renders rich surfaces (rounded cards, shadows, gradients) as Kitty graphics
images when the terminal proves it can show them, and as cells everywhere else.
This page records which routes have been qualified, with what evidence, and
which rows are documented cell routes instead. It describes the qualification
harness in `scripts/check/qualification/`; it is not a promise about unlisted terminals.

## Evidence kinds

| Kind                       | Produced by                                                                | What it proves                                                                                                                                                                                                         |
| -------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Headless                   | `npm run qualification`                                                    | A real SyTUI app runs under a PTY that answers like a Kitty-class terminal (or never answers). A protocol model replays the APC output and checks uploads, placements, and deletes per frame.                          |
| Physical transcript        | `npm run qualification:receipt -- --terminal kitty\|ghostty`               | The same app runs inside the real terminal under `script -k`; the raw bytes the app wrote **and** the terminal's replies are recorded and replayed through the model.                                                  |
| Physical pixels            | the same receipt, when macOS allows `screencapture` on the terminal window | Pixel assertions at the card's placement coordinates (cell size from the grid, card rectangle from the transcript).                                                                                                    |
| Remote physical transcript | `scripts/check/qualification/wezterm-windows-receipt.mjs`                  | The same app runs on this Mac under `script -k` while the real terminal on another machine (WezTerm on Windows, over WezTerm's own SSH client) answers; app bytes and terminal replies are replayed through the model. |
| Probe replay               | `scripts/check/qualification/wezterm-conpty-receipt.mjs`                   | A pure-Node probe replays the host's startup queries byte for byte inside a real WezTerm pane and logs every reply. Used where the app itself cannot run (no verified `win32` native cell).                            |

A frame in the headless model is a run of output between idle gaps of at least
12 ms, plus any `CSI ? 2026 l` marker. The host does not emit synchronized
output yet, so frame counts are approximate; the invariants asserted do not
depend on exact boundaries.

## Matrix

| Route                          | Version / host                                                                   | Evidence                                                                                                                                                                                                                                             | Result                                                                                                                                                                                                                                                                                                                   |
| ------------------------------ | -------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Kitty, macOS                   | kitty 0.49.2, darwin-arm64                                                       | Receipt `scripts/check/qualification/receipts/kitty-kitty_0.49.2_created_by_Kovid_Goyal-bf7ab2f405c3.json`                                                                                                                                           | Transcript: graphics route, 3 uploads, no violations or leftovers. **Physical pixels pending** (Screen Recording permission).                                                                                                                                                                                            |
| Ghostty, macOS                 | Ghostty 1.3.1, darwin-arm64                                                      | Receipt `scripts/check/qualification/receipts/ghostty-Ghostty_1.3.1-bf7ab2f405c3.json`                                                                                                                                                               | Transcript: graphics route, 3 uploads, no violations or leftovers. **Physical pixels pending** (Screen Recording permission).                                                                                                                                                                                            |
| Kitty, Linux Xvfb              | kitty 0.49.2 (pinned, SHA-256 checked), linux-x64, Xvfb with software OpenGL     | The `kitty-xvfb` job of `.forgejo/workflows/linux-qualification.yml` records `kitty-<version>-linux-x64-<commit>.json` and its transcript as the `sytui-kitty-xvfb-receipt` artifact on staging and `ci/**` pushes                                   | Graphics route, 3 uploads, no violations or leftovers; the card centre differs from the canvas in an ImageMagick capture of the Kitty window. **Qualified on Linux x64.**                                                                                                                                                |
| WezTerm, Windows (SSH client)  | WezTerm 20240203-110809-5046fc22, Windows 11 build 26200 x64; app on macOS arm64 | Receipt `scripts/check/qualification/receipts/wezterm-20240203-110809-5046fc22-windows-x64-b08fe2d7d2fc.json`: WezTerm's own SSH client (no ConPTY) runs the `cards` fixture on the Mac; see [WezTerm on Windows](#wezterm-on-windows).              | Answers the Kitty capability queries but never replies to the placement proof (`a=p` of a stored image), so composition stays unproven: **cell route**, 0 content uploads, the 1x1 proof image is deleted at exit, no violations. **Physical pixels not available** (Windows SSH session has no visible window station). |
| WezTerm, Windows (ConPTY pane) | same WezTerm; probe in a headless `wezterm-mux-server` pane                      | Receipt `scripts/check/qualification/receipts/wezterm-20240203-110809-5046fc22-windows-x64-conpty-b08fe2d7d2fc.json` (+ `.probe-log.jsonl`): the startup queries replayed through a ConPTY pane.                                                     | ConPTY answers DA1 itself and no Kitty reply ever reaches the program (Kitty APC never answered), so there is no graphics proof: **cell route**.                                                                                                                                                                         |
| Windows Terminal, conhost      | not exercised                                                                    | Documented policy only: `packages/sytui/STABILITY.md` ("Windows ConPTY" row).                                                                                                                                                                        | **Cell route / unsupported for graphics.** Both reach programs through ConPTY, which the row above shows swallows Kitty graphics; Windows is not a qualified runtime target (WSL2 is the intended route).                                                                                                                |
| Non-graphics terminal          | `TERM=xterm-256color`, no replies                                                | Headless scenario `startup without graphics proof`: zero APC bytes and a committed cell golden (`fixtures/golden/cards-cell-100x30.txt`).                                                                                                            | Cell route, passes                                                                                                                                                                                                                                                                                                       |
| Kitty-named, never answers     | `TERM=xterm-kitty`, no replies                                                   | Headless scenario `a Kitty-named terminal that never answers probes`.                                                                                                                                                                                | Cell route, passes                                                                                                                                                                                                                                                                                                       |
| tmux                           | tmux 3.8                                                                         | `routes.test.mjs` runs the app in a real tmux pane and reads the pane program's own output through `pipe-pane`: no surface uploads, cards present as text via `capture-pane`.                                                                        | Cell route, passes                                                                                                                                                                                                                                                                                                       |
| SSH forced PTY                 | `ssh -tt rack`, Debian 13 x86_64, Node 22.22.1, OpenSSH 10.0 client              | Receipt `scripts/check/qualification/receipts/ssh-rack-Debian_GNU_Linux_13_trixie_-node22.22.1-4f6b7f83624d.json`: `routes.test.mjs` runs the fixture on the remote host while the local PTY runner answers like Kitty; see [SSH route](#ssh-route). | Graphics route, 2 zlib content uploads, no violations or leftovers; cell fallback matches the golden; resize through forwarded SIGWINCH rebuilds graphics; clean exit deletes every image. Passes. **Physical pixels not applicable** (the terminal is the scripted PTY).                                                |
| Mosh                           | mosh installed, no server session                                                | Not exercised. Mosh does not carry APC graphics, so the route is expected to behave like the non-graphics row.                                                                                                                                       | **Cell route** by documentation only                                                                                                                                                                                                                                                                                     |

## WezTerm on Windows

WezTerm implements a subset of the Kitty graphics protocol. SyTUI never trusts
the emulator name; the route is whatever the probes prove, so this section
records what a real WezTerm answered. Tested: WezTerm 20240203-110809-5046fc22
(`C:\Program Files\WezTerm`) on Jarod's Windows 11 desktop, driven from this
Mac. The Windows side is reached over SSH, which lands in session 0: WezTerm's
GUI starts there (OpenGL initializes on the GPU) but the window is not visible
and `PrintWindow` returns black, so these receipts are transcript-only, never
pixel-verified. Z-order and text coexistence as drawn are therefore **not**
observed; the route decision does not depend on them because the proof that
would admit them never arrives.

### What WezTerm answered

Over WezTerm's own SSH client (`ssh_domains` with `multiplexing = 'None'`), the
`cards` fixture produced this exchange (receipt transcript):

| Query from the app                                                                         | WezTerm reply                                                                           |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| `CSI 14 t`, `CSI 16 t`                                                                     | window pixels `4;660;1000`, cell `6;22;10`                                              |
| Kitty `a=q` 24-bit direct query (`i=33`)                                                   | `OK`                                                                                    |
| Kitty `a=q` 32-bit zlib query (`i=34`)                                                     | `OK`                                                                                    |
| Quiet transmit-and-place (`q=1`, `z=-1`), then `a=p` of the stored image, then a DA1 fence | quiet transmit: none by design; **`a=p`: no reply**; the fence answers `?65;4;6;18;22c` |

So WezTerm's Kitty subset covers capability queries and direct/zlib transmission, but it sends no reply, success or error, to a placement of a stored
image (its answer for a missing image was not exercised: the app stops at the
silence). The host's static-composition proof needs that reply (it is the only
observation that shows a placement was accepted), so the profile stays unknown,
no card surface is uploaded, and the cell frame is the only output. The
reply-less proof does not leak: the 1x1 proof image is deleted on exit
(`a=d,q=2,i=35,d=I`) and the replay finds no leftover images or placements.

This is the product's existing fail-closed behavior; no capability code was
changed. `wezterm-profile.test.mjs` pins it in the headless PTY harness with a
terminal that answers `a=q` and DA1 but not placements of stored images
(`pty-run.py --no-placement-reply`): zero content uploads, the cell golden
matches, nothing is left resident.

### Through ConPTY

A program in a WezTerm pane on Windows (a native Windows app, or Windows
OpenSSH inside the pane) is behind ConPTY. In a headless `wezterm-mux-server`
pane the same probes got: ConPTY's own DA1 (`?61;6;7;22;23;24;28;32;42c`)
for every fence, `CSI 14 t` / `16 t` answered (`4;480;800`, `6;16;8`), DECRQM 2026 reported
as unknown (`?2026;0$y`), XTVERSION passed through, and **no reply to any Kitty
graphics query**. Graphics proof never arrives, so the route is cells. This is
consistent with the Windows ConPTY row in `packages/sytui/STABILITY.md`
("ConPTY is a cell frontend"), and it also covers Windows Terminal and conhost,
which use the same pseudo-console. There is no verified `win32` native cell
(`packages/sytui-host-node/README.md`), so the fixture app cannot run natively
on the desktop; that route was probed, not run.

### Reproducing

```sh
# app on this Mac, terminal on the Windows desktop (ssh alias "desktop")
node scripts/check/qualification/wezterm-windows-receipt.mjs --app-address <this-mac-ip>
# ConPTY pane probe, nothing from SyTUI runs on Windows
node scripts/check/qualification/wezterm-conpty-receipt.mjs
```

Both scripts keep every file on the Windows host inside one scratch directory
(`%USERPROFILE%\.sytui-qual`, refused if it already exists, removed and checked
at the end), use `--config-file` into it instead of the user's WezTerm
configuration, and stop only the `wezterm-gui` / `wezterm-mux-server`
processes they started. The files WezTerm itself writes to
`%USERPROFILE%\.local\share\wezterm` during the run are removed by name; the
receipt lists them. The SSH receipt needs `ssh <host>` and `scp` to work with
keys, and the Windows account's own key to authorize the Mac. The committed
SSH receipt was recorded with `--env NODE_OPTIONS=--require <shim>`, a local
workaround that loads the already-validated native addon in place because
macOS was not validating freshly written executables at the time; it does not
touch terminal I/O.

## SSH route

`routes.test.mjs` (helpers in `ssh-route.mjs`) runs `ssh -tt <host> 'cd <app dir> && exec env SYTUI_QUAL_SCENARIO=... <node> <app>'`
under the same local PTY runner as the headless rows, so the remote app's
output crosses a real SSH transport and the remote kernel's PTY line
discipline. The runner types Ctrl-C and resizes its own PTY; `ssh` forwards the
window change (SIGWINCH) to the remote PTY. The protocol model replays the
transcript exactly as for local runs. The trailing `Connection to <host> closed.`
that `ssh` prints after the app leaves the alternate screen is excluded from the
cell golden comparison. The route is skipped unless `SYTUI_QUAL_SSH_HOST` and
`SYTUI_QUAL_SSH_APP` are set, so CI and other machines are unaffected.

| Check                   | Result on `rack`                                                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Graphics with replies   | Probes complete over SSH (one expected `ENOENT` placement probe); card surfaces upload below text inside the viewport.                         |
| No graphics reply       | `TERM=xterm-256color` and silent: zero APC bytes; screen equals `cards-cell-100x30.txt`. A silent Kitty-named terminal gets no content images. |
| Resize 100x30 to 70x20  | No placement for the old layout survives; graphics are live again for the new layout; no images left at exit.                                  |
| Clean exit              | Every image and placement deleted; alternate screen left exactly once.                                                                         |
| Bytes (zlib uploads on) | See below.                                                                                                                                     |

Bytes written by the remote app over the transport for the `cards` scenario
(100x30, receipt `frameBytes`; frames are idle gaps of at least 40 ms, so the
split is approximate):

| Measure                                     | Bytes                                   |
| ------------------------------------------- | --------------------------------------- |
| Whole graphics-route session                | 18,333                                  |
| Whole cell-route session (no replies)       | 3,648                                   |
| Frames (in order)                           | 18, 3,584, 5, 216, 3,986, 10,326, 198   |
| Largest frame (card uploads and placements) | 10,326                                  |
| Median frame                                | 216                                     |
| Graphics APC payload (base64)               | 5,932 for 2 content uploads, both `o=z` |

This also records the SSH measurement for the incremental graphics-transfer
work: a content-only update after the first graphics frame costs hundreds of
bytes, while the first graphics frame is the only large one.

The numbers come from one 100x30 scenario and one run; they are a baseline, not
a bound. The remote host's network round trip is not part of the byte counts.

To reproduce, provision Node 22 and the packaged SyTUI closure (with the
`linux-x64-gnu` native addon) in user space on the host, copy
`fixtures/scenario-app.mjs`, `native-screen.mjs` and `noise-png.mjs` next to a
`node_modules` containing them, and run:

```sh
SYTUI_QUAL_SSH_HOST=rack \
SYTUI_QUAL_SSH_APP='~/.sytui-ssh-qual/app/scenario-app.mjs' \
SYTUI_QUAL_SSH_NODE='~/.sytui-ssh-qual/node/bin/node' \
  node --test scripts/check/qualification/routes.test.mjs
# add SYTUI_QUAL_SSH_RECEIPT=1 to write a named receipt
```

The `rack` receipt was recorded with the packages built from commit `02088420`
in the pinned `manylinux_2_28` x86_64 producer closure (the same closure the
CI native job authenticates) and removed from the host afterwards.

## Scenarios

All scenarios drive `scripts/check/qualification/fixtures/scenario-app.mjs` under
`run` and are in `scripts/check/qualification/scenarios.test.mjs`.

| Scenario                   | Assertion                                                                                                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Startup with proof         | Cells paint first; probes complete (one expected `ENOENT` placement probe); card surfaces are uploaded below text (`z < 0`) inside the viewport.                                        |
| Startup without proof      | No APC at all on a non-graphics terminal; screen matches the cell golden.                                                                                                               |
| Resize                     | Old-geometry placements are deleted; graphics are rebuilt and live after a 100x30 to 70x20 resize. Placement origins are inside the new viewport; full extent clipping is not asserted. |
| Scrolling list             | Content-only updates reuse resident surfaces (no extra uploads).                                                                                                                        |
| Modal overlap              | The dialog gets its own surface and retires it; nothing leaks.                                                                                                                          |
| Rapid streaming updates    | 40 token updates cause at most one re-upload of the surfaces; resident images stay bounded.                                                                                             |
| Image replacement          | A paint change uploads fresh surfaces and deletes the superseded placements in the same frame.                                                                                          |
| Normal exit (Ctrl-C key)   | All images deleted; alternate screen left exactly once.                                                                                                                                 |
| SIGINT, SIGTERM            | All images deleted, mouse tracking off, alternate screen left; the process then dies of the signal.                                                                                     |
| Crash (uncaught exception) | All images deleted and the terminal restored before the error text.                                                                                                                     |
| SIGKILL                    | **Documented limit:** no handler can run, so uploaded images stay resident in the terminal until it resets or the pane closes.                                                          |

## Resize recovery

The initial harness found that resize deleted old images but exhausted the
session-lifetime startup probe budget, leaving the session on cells. The fix
reopens a bounded startup window on each probe-generation reconnect (resize
and route changes); a closed coordinator remains closed. Probing stays on the
worker/input path without blocking.

`graphics are rebuilt for the new geometry after a resize` is now a regular
regression test, not a `todo`. It checks post-resize placement history and live
graphics before exit. The fixture has fixed-width cards that can overflow the
new viewport, so it checks placement origins, not full extent containment.
There is no resize debounce; a resize storm can re-probe each generation.

The resize-fix builder reported `npm run qualification`: 27 tests, 25 passed,
one SSH skip and one modal-stacking `todo`. This is headless/protocol evidence,
not a new physical pixel receipt; the committed macOS receipts predate the fix.

## Open defect found by the harness

One modal-stacking `todo` remains in `scenarios.test.mjs`; it runs without
failing the suite.

- **Modal stacking.** The dialog surface is placed at `z=-3`, below the `z=-2/-1`
  images of the cards it covers. On a terminal that honors z-order, covered card
  images draw over the dialog's surface. Physical pixel confirmation is pending.

## Physical pixel capture on this Mac

`physical-receipt.mjs` launches the terminal, finds its window, and calls
`screencapture -l <window>`. On the qualification Mac every capture fails with
`could not create image from window` (and `could not create image from display`
for the whole screen): the process hierarchy that runs the agent has no Screen
Recording permission, which only the logged-in user can grant in System
Settings. Receipts therefore record `status: "capture-unavailable"` with that
error, keep the raw transcript (`*.transcript.gz`) and its SHA-256, and still
assert the byte-level properties. Re-run the receipt from a terminal that has
Screen Recording permission to turn the pixel assertions on; a receipt only
reaches `status: "pass"` when the card rectangle's center differs from the
canvas beside it.

## Running

```sh
npm run qualification                                   # headless + tmux (four files at a time)
npm run qualification:receipt -- --terminal kitty       # writes scripts/check/qualification/receipts/
npm run qualification:receipt -- --terminal ghostty
```

On Linux the receipt drives Kitty on an X display instead (`xvfb-run -a node
scripts/check/qualification/physical-receipt.mjs --terminal kitty --out DIR --require-pass`).
It needs `xvfb`, software OpenGL (`libgl1-mesa-dri`), ImageMagick (`import`,
`convert`, `identify`), `xwininfo`, util-linux `script`, and a Kitty binary on `PATH`
or in `SYTUI_QUAL_KITTY`. `script -B` records both the app's bytes and the terminal's
replies. `--require-pass` exits non-zero unless the status is `pass` with the pixel
assertion run and held, so a skipped capture cannot succeed in CI. Receipt names include
the host (`linux-x64`, `darwin-arm64`); the two macOS receipts above predate that.

The headless runner needs Python 3 (PTY), Node 22.x for the native host
(`SYTUI_QUAL_NODE` overrides discovery; `mise` is searched), and optionally tmux,
ImageMagick, and a key-authenticated SSH host (`SYTUI_QUAL_SSH_*`, see above). Set `SYTUI_QUAL_UPDATE=1` to
rewrite the cell golden after an intended layout change.

The fixture uses `run` for signal/failure cleanup. Backend-switch and reattach scenarios
are not covered by this harness.
