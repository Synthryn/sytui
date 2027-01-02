# SyTUI architecture

SyTUI is a graphical terminal UI framework: React components styled with
Tailwind classes, rendered by a Rust engine that prefers Kitty graphics and
falls back to terminal cells with the same layout. TypeScript authors the tree
and handles events; Rust owns everything that draws.

In file and type names, "direct" (`direct-*.ts`, the direct root) means the path on which React
drives the native engine's own tree, without a JavaScript renderer in between.

## Layers

```text
Application: React components + Tailwind classes, run(<App />)
    |
sytui                 one npm package: public facade (run, components, theme,
    |                 sytui/testing) over internal areas under src/
    |   react/        React reconciler, direct path to the engine
    |   jsx/          mutation and style-authoring encoders
    |   host/         Node loader, process streams, the single output writer
    |   core/ spec/ controllers/   style and semantic primitives, generated
    |                 contract artifacts, text input and list state
    |  bounded, revisioned mutations; semantic input records
    |  private Node-API/session ABI
sytui-napi            thin Node-API binding
    |
sytui-native-session   session state, commits, scheduling, terminal lifecycle
    +-- sytui-engine    facade over the sytui-engine-* crates (retained tree, style
    |                   programs, layout, paint, motion, cell and Kitty output)
    +-- sytui-terminal  raw mode, input parsing, capabilities, terminal IO
    +-- sytui-frontend  owner-thread dispatch
    +-- sytui-protocol  mutation/event values and spec revisions
```

`packages/sytui` is the only published framework package. Dependencies between those areas and between first-party crates are
allowlisted in
[`scripts/check/dependency-edges.json`](../scripts/check/dependency-edges.json) and enforced
by `pnpm run check:dependencies`.

The engine is split along its dependency direction into sibling crates under
`crates/`; `sytui-engine` only re-exports their public surface, so consumers keep
importing `sytui_engine::Name`. A crate depends only on crates listed before it:

| Crate                        | Responsibility                                                                  |
| ---------------------------- | ------------------------------------------------------------------------------- |
| `sytui-engine-core`          | errors, handle arena, invalidation, perf spans, content hash, rich-style budget |
| `sytui-engine-css`           | CSS value parser and lowering                                                   |
| `sytui-engine-text`          | Unicode, line breaking, text runs and cache, glyph raster, image decode, fonts  |
| `sytui-engine-layout`        | layout model and solver, container queries, responsive variants, focus, scroll  |
| `sytui-engine-paint`         | paint IR, custom paint and surfaces, raster promotion, cell lowering, icons     |
| `sytui-engine-graphics`      | RGBA surfaces, pixel geometry, cross-plane clip, graphics budget and frame plan |
| `sytui-engine-style`         | style IR, catalog, registry, cascade, theme, value compiler, motion             |
| `sytui-engine-style-runtime` | style parameters, programs, relationship variants, cache, authoring             |
| `sytui-engine-inspection`    | style, paint and graphics inspection snapshots                                  |
| `sytui-engine-markup`        | `CommonMark` and GFM block parser, token-class syntax highlighter               |
| `sytui-engine-frame`         | screen, compositor, frame diff, ANSI render, trace, raster canvas, hit testing  |
| `sytui-engine-tree`          | retained tree and render, layout mapping, rich media, cell backend              |

The TypeScript side is never a second renderer. Rust does not evaluate
components or call application callbacks.

## React reconciler, direct path

The `react/` area is a React reconciler whose host instances (`view`, `text`, `input`, lowered from HTML tags)
map one to one onto engine nodes. A commit becomes a bounded, revisioned
mutation batch (create, update, remove, attach class programs, register
programs). The `host/` area sends the batch through the private ABI; the
engine applies it to its retained tree and returns the framed output the host
writes. Pointer, keyboard, focus and clipboard input comes back as semantic
records, which the facade routes to React handlers. The components in
`packages/sytui/src/components/**` are built on this path and share a
`ComponentDoc` contract (`docs-registry.ts`) that feeds the showcase and the
component checks. The direct root rejects catalogue and `portal` host elements
with `unsupported React host element`.

## Tailwind v4 programs

`className` strings go through the official Tailwind v4 compiler
(`packages/sytui/src/tailwind`). Each candidate class becomes a contract record
(declarations plus conditions such as hover, `data-*`, `dark:`, `motion-*:`,
container and cell-based breakpoints). The engine attaches the records as style
programs and evaluates them against element state and the style environment
(color scheme, reduced motion, pointer, capabilities), so a state change needs
no JavaScript restyle. Classes with no terminal meaning are reported, or reject
in strict mode. The record contract is versioned; the compatibility claims live
in the Tailwind coverage tests under `packages/sytui/test/core/`.

## Why no browser style engine

SyTUI computes styles with its own engine. No browser engine or DOM is embedded, and the stopping
point is the style engine: a browser's one (Stylo, from Firefox and Servo) may serve as a referee in
tests, but it is not part of the product. It would add many crates and megabytes to the native
library, minutes to a clean build and frequent breaking releases. Ask again only when all five hold:

1. Plain CSS written by users is a product goal.
2. Every difference between the two engines is explained, for element states too.
3. Container queries work without a private patch.
4. The added size and build time are acceptable.
5. Someone owns an update every few weeks.

## Kitty-first rendering with cell fallback

The engine builds one layout and one `PaintList` and derives output from it.

- Kitty route: the frame pipeline plans graphics surfaces in painter order.
  Rich style (radii, gradients, shadows, opacity, rasterized text) and images
  draw as pixels; transfers are content-addressed and resident on the terminal,
  bounded by a graphics budget.
- Cell route: `cell_lowering` degrades the same paint to cells and SGR color,
  with text fallbacks for effects that have no cell form (`cellFallback`).
- Selection is by capability probe at startup (`auto`); `renderer: "cell"` in
  `sytui.config.ts` or `SYTUI_RENDERER=cell` forces cells. The first frame paints
  on the cell route without waiting for the probe replies; when graphics proof
  arrives the host repaints on the Kitty route. On a local terminal the first frame
  leaves the cell-fallback space blank for up to 100 ms, so the proof does not swap
  the layout under it; a terminal that never answers repaints with its fallbacks. Surfaces with equal pixels share
  one image. A frame whose surfaces exceed the graphics budget sheds only the
  largest of them to cells and keeps the rest as pixels; when the terminal's
  64 MiB image quota is exceeded the larger visible images are the ones left to
  cells. Where the terminal keeps an image with no visible placement, the image of
  content that left the frame stays within that quota, after live images, so that
  reopening it uploads nothing. Only a frame where nothing fits falls back to cells as a whole,
  and the page then stays in cells until a commit makes it clearly smaller: that commit draws
  pictures again. Where images travel in the output stream and the screen already stands in
  pictures, the worker sends the images of a large change before it commits the frame
  (`session/worker/commit/ahead.rs`). Until then input is answered from the frame on the screen; after
  a second the frame is committed with cells for what is missing. Copy,
  search and the accessibility text always read source text, never pixels.

## Motion clock

Transitions and animations are evaluated in the engine (`motion`,
`style_programs/motion.rs`) against a native motion clock. After a commit the
engine reports a wake delay when something is playing; the facade schedules an
empty commit for that time. Reduced motion (`styleEnvironment.reducedMotion`)
disables playback. In tests the clock only moves through
`user.advanceTime(ms)` from `@synthryn/sytui/testing`, which makes motion deterministic.

## ASCII glyph profile

`styleEnvironment.ascii` (or `glyphProfile: "ascii"` / `[glyph-profile:ascii]` on any
element) puts the cell route on ASCII only. The profile is inherited, so one value on the
root reaches every descendant, and a descendant can set `unicode` to draw Unicode again.
Borders draw `-` `|` with `+` square and `.` `'` rounded corners (dashed, dotted and
double styles keep distinct ASCII runs), and `truncate` / `line-clamp` end in `...`.
Pixel routes are unaffected.

## Accessibility contract

`sytui-protocol` is the authority for the closed `accessibility` contract:
roles, names, states and disclosure. `src/spec/generated` holds the
TypeScript projection; frontends author values from that
vocabulary and never invent roles. The native session publishes an
`AccessibilitySnapshot` and a textual view of the frame, which `@synthryn/sytui/testing`
queries (`getByRole`, `getByText`). This describes framework metadata; it does
not claim UIAutomation, AT-SPI or screen-reader parity on a terminal.

## Single writer and commit flow

The `host/` area is the only writer to the terminal. A commit carries a
witness; the engine's frame is queued as framed output, written with stall
handling, and acknowledged. The terminal crate enables mouse, paste and keyboard modes and restores them on
exit, signal or fatal error.

## Panic policy

A Rust panic must not end the host process. Every function and method the Node
binding exports is declared `#[napi(catch_unwind)]`, so a panic reaches
JavaScript as a thrown error; a new export needs the attribute too. The session
worker catches its own panics, and release builds keep unwinding (never
`panic = "abort"`). A terminal pane treats a thrown error from any native call
as the failure of that pane only.

## Area layer rules

Inside `packages/sytui/src`, each area may import only the areas listed here
(and itself). `scripts/check/dependency-edges.json` holds the same rules, and
`pnpm run check:dependencies` fails when this table and the file differ or when
the sources import against them.

| Area          | May import                              |
| ------------- | --------------------------------------- |
| `env`         | nothing                                 |
| `runtime`     | nothing                                 |
| `spec`        | `runtime`                               |
| `core`        | `env`, `runtime`, `spec`                |
| `controllers` | `core`, `runtime`                       |
| `jsx`         | `core`, `runtime`, `spec`               |
| `host`        | `core`, `env`, `jsx`, `runtime`, `spec` |
| `react`       | `env`, `jsx`, `runtime`                 |

## Where to change what

| Change                                   | Owner                                                                    |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| Component behavior, props, docs          | `packages/sytui/src/components/<name>/`                                  |
| Reconciler host mapping                  | `packages/sytui/src/react/direct/`                                       |
| Tailwind record compilation              | `packages/sytui/src/tailwind/`                                           |
| Style catalog, cascade, theme, motion    | `crates/sytui-engine-style/`                                             |
| Style programs, authoring, cache         | `crates/sytui-engine-style-runtime/`                                     |
| Layout, container queries, focus         | `crates/sytui-engine-layout/`                                            |
| Paint IR, raster promotion               | `crates/sytui-engine-paint/`                                             |
| Kitty and cell output                    | `crates/sytui-engine-frame/`, `crates/sytui-engine-tree/` (cell backend) |
| Engine public surface, integration tests | `crates/sytui-engine/` (re-exports only)                                 |
| Session, commits, scheduling             | `crates/sytui-native-session/`                                           |
| Terminal modes, input, capabilities      | `crates/sytui-terminal/`                                                 |
| Wire values and spec revisions           | `crates/sytui-protocol/`, `packages/sytui/src/spec/` (`generated/`)      |
| Output writer, loader                    | `packages/sytui/src/host/`                                               |
| Headless conformance harness             | `packages/sytui/test/support/conformance/` (test-only, never packed)     |

Keep a change in its owning layer. A new capability needs a versioned
contract, an owner, bounded admission and an independent test before it
crosses a layer; do not add a TypeScript renderer or a second terminal writer.

## Validation

`pnpm run check` is the JavaScript gate (build, types, lint, format, tests,
pack); `pnpm run check:rust` is the Rust gate. See
[development.md](development.md) for focused commands.
