# SyTUI showcase

This isolated terminal application exercises the public SyTUI facade and UI
catalogue on one screen. Its data is synthetic, its actions are local, and its
headless tests need no provider, credentials, terminal binary, or network.

The catalogue covers responsive layouts, overlays, controls, rich text,
transcripts, tables, charts, virtualized lists, themes, and keyboard/pointer
routes at several viewport sizes.

## Run

Build and run the example from the repository root:

```sh
npm --prefix examples/sytui-showcase run run
```

Run the deterministic interaction tour without a physical terminal:

```sh
npm run tour --workspace=@example/sytui-showcase
```

The tour drives pointer activation, `Escape`, a compact resize, and public
actions against injected streams. It reports the exercised routes and frame
count without claiming physical PTY coverage.

The source imports only `sytui` and `sytui/ui` at runtime; `@sytui/testing` is
used only by tests. Complete package checks include the packed-consumer probe
and a PTY smoke when the host can allocate a local PTY.

The packed-consumer probe installs the `sytui` archive and its native runtime
closure into a fresh offline directory. Run it directly when checking the
published shape rather than relying on workspace links:

```sh
npm --prefix examples/sytui-showcase run pack:install:node
npm --prefix examples/sytui-showcase run pack:install:bun
```

`createShowcaseApp` uses the public SyTUI facade, whose terminal session and
frame output are native-backed. The native showcase contract test exercises the
catalogue at a fixed viewport, Unicode editing, accessibility diagnostics,
narrow resize, theme variants, and the visible failure preview while checking a
deterministic ANSI capture. No host internals or engine-selection switches are
needed by the example.

## Responsive visual acceptance

The headless showcase tests replay each native ANSI publication into a bounded
terminal model and compare its final visible screen with the native frame at
`120x32`, `80x24`, `40x16`, and `20x16`. The checks cover viewport geometry,
the title/palette colour anchor, responsive content anchors, non-blank
same-size publications, and the rule that a resize may emit at most one full
screen clear (`CSI 2J` or `CSI 3J`). The model checks the final screen rather
than treating the accumulated ANSI transcript as a screenshot.

The PTY smoke uses a real local pseudo-terminal and the same final-screen
model. This proves local PTY wiring, resize handling, and alternate-screen
cleanup; it is not evidence from a genuine SSH session, a remote terminal, or
native emulator pixels. For SSH evidence, run the showcase through the actual
SSH target and record the host, terminal, dimensions, colour mode, and route
separately from the local PTY result.

For a repeatable visual capture:

1. Build the showcase and run `capture-terminal` with an explicit output path,
   viewport, and command, for example:

   ```sh
   capture-terminal --output /tmp/sytui-showcase-120x32.png --width 120 --height 32 -- npm --prefix examples/sytui-showcase run run
   ```

   Keep PNG/GIF output outside the repository.

2. Inspect the resulting PNG with `view_image`; check all four responsive
   widths, title and palette contrast, clipping, blank rows, and obvious error
   output.
3. Confirm the capture contains no credentials or private data before sharing
   it. `capture-terminal` is PTY-rendered evidence, not a claim about
   Ghostty, Kitty, Terminal.app, or SSH pixel rasterization; use an OS-level
   window capture when native-emulator pixels are required.

Run the Node and Bun runtime smoke probes independently when both runtimes are
available:

```sh
npm run smoke --workspace=@example/sytui-showcase
npm run smoke:bun --workspace=@example/sytui-showcase
```
