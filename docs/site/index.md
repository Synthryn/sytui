# SyTUI

## TypeScript/TSX authoring for terminal interfaces

SyTUI is a terminal UI framework for TypeScript and TSX. Application code
describes a component tree through the public `sytui` facade and `sytui/ui`
catalogue. A native Rust runtime retains that scene and turns it into terminal
frames.

The useful distinction is simple: TypeScript owns application state, components,
and actions; the native runtime owns terminal rendering and lifecycle. SyTUI
does not require a browser, DOM, or external UI framework.

## Start with a task

- [Start here](getting-started/index.md) - build a checkout and run a first
  app.
- [Build](guides/index.md) - choose a styling, component, or interaction task.
- [Reference](reference/index.md) - check the public boundary and support
  status before integrating.
