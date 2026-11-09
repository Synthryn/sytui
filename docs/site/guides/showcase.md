# Run the showcase

The [showcase example](https://github.com/Synthryn/sytui/tree/dev/examples/sytui-showcase)
uses the SyTUI facade and UI catalogue. It runs from a source checkout, not as
an installable npm package.

You need Node.js `>=22.22.1 <23`, npm, and the repository's pinned Rust toolchain to
build the native runtime. From the repository root, install dependencies if
needed, build the packages, then run the example:

```sh
npm ci
npm run build
npm --prefix examples/sytui-showcase run run
```

Use `120x32` as the wide reference, then resize to `80x24`, `40x16`, and
`20x16`. The [showcase README's responsive visual acceptance](https://github.com/Synthryn/sytui/blob/dev/examples/sytui-showcase/README.md#responsive-visual-acceptance)
describes the title, palette, and content anchors checked by its tests. Those
tests compare terminal-cell output; they do not claim pixel output from a
particular emulator or a remote SSH session.

## What the first screen shows

From 80 columns the overview opens with a release dashboard that is one tree on
every route. On a graphics-capable terminal (Kitty, Ghostty) it paints a
gradient hero with a rounded image, `Card` tiles with `sm`/`md` elevation and
per-corner radii, a vector `Canvas` throughput chart, bundled `Icon`s, opacity
swatches, and a gradient progress pill. With `SYTUI_RENDERER=cell`, or on any
terminal that does not prove graphics, the same boxes stay in place: gradients
become sampled backgrounds, rounded corners become box-drawing corners, and the
image, chart and icons show their authored `cellFallback` text. Buttons
(`primary`, `secondary`, `ghost`, `danger`) and the focus chip carry `hover:`
and `focus:` states on both routes.

Qualification runs the built example under a Kitty-like PTY and under the
forced cell route: `npm run qualification` (see
`scripts/check/qualification/showcase.test.mjs`). The cell goldens are readable text
at 120 and 80 columns.

## Visual QA gallery

`scripts/check/qualification/fixtures/gallery-app.mjs` renders every catalogue family
on twelve pages (`--page 1` to `--page 12`) with a fixed truecolor palette, or
with the adaptive ANSI theme (`--theme default`). Build the packages and the
native host first, then capture each page on the Kitty route and with
`SYTUI_RENDERER=cell`, and read the screenshots. Use Node 22 with the native
host.
