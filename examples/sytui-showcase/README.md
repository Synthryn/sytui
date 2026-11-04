# SyTUI showcase

This isolated terminal application exercises the public SyTUI facade and UI
catalogue on one screen. Its data is synthetic, its actions are local, and its
headless tests need no provider, credentials, terminal binary, or network.

The catalogue covers responsive layouts, overlays, controls, rich text,
transcripts, tables, charts, virtualized lists, themes, and keyboard/pointer
routes at several viewport sizes.

## Release dashboard

The overview starts with a release dashboard (`src/dashboard.ts`) that shows
SyTUI's graphics and its cell fallbacks from one tree:

- a gradient hero with `rounded-2xl rounded-tr-none`, `shadow-md`, the bundled
  `assets/horizon.png` through `Image`, and the four `Button` variants
  (`primary`, `secondary`, `ghost`, `danger`) with `hover:` and `focus:` states;
- three `Card` tiles (`radius` 2xl/xl/lg, `elevation` sm/md) with `Icon`s and
  typography (`size`, `weight`, `family`), the last one with per-corner radii;
- a `Canvas` throughput chart (smoothed Bezier paths with a translucent area)
  whose `cellFallback` is a block-character sparkline;
- a type-and-state card with weights, italic, mono, `opacity-N` swatches, a
  `Focusable` chip and a gradient progress pill.

The dashboard needs 56 content columns (80 columns and wider). Below 70 inner
columns it uses compact labels and a smaller image so nothing clips; narrower
viewports keep the original catalogue first. Every rounded or shadowed surface
is uploaded to Kitty as width x height x 4 bytes and one frame admits 4 MiB, so
the dashboard is capped at 104 columns and uses `sm`/`md` shadows.

`scripts/qualification/showcase.test.mjs` runs the built example (`npm run build`
first) on the Kitty route and the forced `SYTUI_RENDERER=cell` route.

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

The source is one React root built from `@sytui/react` components; it imports only
`@sytui/react`, `sytui` and `sytui/ui` (controllers) at runtime; `@sytui/testing` is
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

The PTY matrix also drives the public `showcase.popover.open`/
`showcase.popover.close` and `showcase.drawer.open`/`showcase.drawer.close`
actions against the current build artifact. It captures the popover at `120x32`
and the narrow drawer at `20x16`, waits for each committed frame, checks raw ANSI
cursor bounds and cell geometry, and verifies underlay and focus-scope behavior.
The Popover keeps its underlay visible; the modal Drawer occludes its underlay
at the narrow viewport.
The harness removes ambient `NO_COLOR`, sets `TERM=xterm-256color` and
`COLORTERM=truecolor`, and records the resolved style environment in its
manifest; an unexpected monochrome negotiation fails the capture.
Run it with the package PTY checks:

```sh
mise exec node@22 -- npm run pty --workspace=@example/sytui-showcase
```

To retain repeatable ANSI and plain-cell evidence outside the repository, build
the package and write the matrix to `/tmp` (no PNGs are produced or committed):

```sh
mise exec node@22 -- npm run build --workspace=@example/sytui-showcase
mise exec node@22 -- node examples/sytui-showcase/test/capture-overlays.mjs \
  --output /tmp/sytui-showcase-overlay-capture
```

The capture manifest records the Node version, viewport, ANSI path, and open
screen path. Treat these PTY captures as terminal-cell evidence, not native
emulator pixels.

When `node-pty` cannot allocate a PTY, an explicit `/usr/bin/expect` fallback
can produce the same checked ANSI/cell matrix without changing the PTY test's
skip result:

```sh
mise exec node@22 -- node examples/sytui-showcase/test/capture-overlays-expect.mjs \
  --output /tmp/sytui-showcase-overlay-capture-expect
```

Set `SYTUI_EXPECT` when `expect` is installed at another path.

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
