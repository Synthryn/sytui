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
npm run showcase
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
