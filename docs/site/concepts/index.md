# Concepts

SyTUI lets a TypeScript application describe a terminal interface without
becoming a terminal renderer. TSX describes a component tree, ordinary
TypeScript owns application state and actions, and the native runtime turns the
admitted scene into terminal frames.

## The boundary in one view

```text
TypeScript and TSX
  component tree + state + actions
            |
            v
      public sytui facade
            |
            v
   native Rust scene and host
  layout + cells + input + output
            |
            v
       terminal session
```

The public boundary is intentionally small:

- import lifecycle and source helpers from `sytui`;
- import catalogue components from `sytui/ui`;
- keep state, subscriptions, and domain effects in the application;
- let the native runtime own retained scene semantics, layout, Unicode-safe
  text and cells, frame rendering, terminal modes, and input parsing.

SyTUI does not require React, a browser, a DOM, or an external UI framework.
There is no JavaScript renderer fallback. Use package roots rather than
implementation subpaths; the [public reference](../reference/index.md) lists
the supported entrypoints.

## Start with the model you need

- [Terminal model](terminal-model.md) explains cells, frames, terminal routes,
  native artifacts, and optional rich capabilities.
- [Lifecycle](lifecycle.md) explains state updates, actions, input, output,
  ownership, and cleanup.
- [Support and stability](../support/index.md) explains what the current
  incubation boundary does and does not promise.

## State and actions stay semantic

Use `createAppSource` for stateful screens. A source renders a snapshot and
notifies the app when that snapshot changes; `setState` replaces the state and
`updateState` derives a replacement from the current state. Both notify
subscribers synchronously and are ignored after the source is disposed.

Route keyboard and pointer input to the same semantic command. Components can
expose labels, selection, disabled state, focus, and actions without embedding
escape sequences in application state. The renderer can then preserve those
semantics while changing the cell representation for a narrow viewport,
limited color, or plain output.

## Cells are the portable truth

The native runtime measures layout in terminal cells. Text and Unicode-safe
cell output remain useful on every route, including 20-column and no-color
views. Rich content can use an explicitly admitted host capability, but it
must retain a bounded text or `alt` fallback where the component contract
provides one. Do not treat a richer terminal protocol as a second TypeScript
renderer.
