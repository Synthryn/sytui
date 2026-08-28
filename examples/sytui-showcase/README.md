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

Run the Node and Bun runtime smoke probes independently when both runtimes are
available:

```sh
npm run smoke --workspace=@example/sytui-showcase
npm run smoke:bun --workspace=@example/sytui-showcase
```
