# SyTUI

## TypeScript/TSX authoring for terminal interfaces

SyTUI is a terminal UI framework for TypeScript and React 19. Start an
application with `createReactApp` from `sytui` and catalogue components from
`@sytui/react`. React owns state, component evaluation, reconciliation, and
effects; the native Rust runtime retains semantic scenes and owns layout,
input, terminal output, and lifecycle.

There is no browser, DOM, or JavaScript terminal-renderer fallback. Existing
source-backed integrations can use the native `sytui/ui` catalogue.

## Start with a task

- [Start here](getting-started/index.md) - build a checkout and run a first
  app.
- [Build](guides/index.md) - choose a styling, component, or interaction task.
- [Reference](reference/index.md) - check the public boundary and support
  status before integrating.
