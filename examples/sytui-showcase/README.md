# SyTUI showcase

This isolated terminal application is a docs-style gallery of the public SyTUI
kit and catalogue. Its data is synthetic, its actions are local, and its
headless tests need no provider, credentials, terminal binary, or network.

## Pages

A sidebar switches between seven pages; a navbar search button opens the
command palette (`Ctrl K`).

- **Dashboard**: a composed workspace in the style of the SyPi dark UI (session
  list, conversation with a diff, composer, inspector). Sessions appear from 80
  page columns and the inspector from 112.
- **Actions**: `Button` variants, `Toggle`, `Badge`, the kit `Chip` (tone, size,
  removable) and `Kbd`.
- **Forms**: `Input`, `Select`, `Switch`, `Checkbox`, `SegmentedControl`,
  `Stepper`, `SwatchGroup` and `RadioCard`.
- **Data display**: `Tabs`, `Table`, `Progress` and `Card`.
- **Code**: `CodeBlock` with line numbers and `Diff`.
- **Feedback**: `Alert`, `Toast`, `Dialog`, `Drawer` and `Popover`.
- **Navigation**: `NavList`/`NavItem`, `Steps`, `SearchField`, `StatusLine`,
  `ActionBar` and `GlyphIcon` (vector icon with a text cell fallback).
- **Customization**: restyling with `className`, `partStyles` and theme recipes,
  and a rating control built from `Row`, `Button` and `Text` only.

Themes (dark truecolor, light, no-color) live in `src/themes.ts`.

`scripts/check/qualification/showcase.test.mjs` runs the built example (`npm run build`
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

`run()` uses the direct React root. Catalogue inputs keep their controller
attachments through the bridge, with focus and editing bound to native node
identities rather than scene-local IDs.
The shell explicitly occupies the viewport so its status row and canvas do not
depend on being the native scene root. Committed virtualized collection
preparation also runs on the direct root before catalogue lowering.

The workspace package build does not build examples. Before measuring showcase
PTY latency, build this example explicitly:

```sh
npm run build --workspace=@example/sytui-showcase
npm run bench:pty -- --scenario showcase-tab --route kitty --keys 20
```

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
