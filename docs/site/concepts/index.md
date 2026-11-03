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

- import `createReactApp` from `sytui` and catalogue bindings from `@sytui/react`;
- keep state, subscriptions, and domain effects in React or caller-owned stores;
- let the native runtime own retained scene semantics, layout, Unicode-safe
  text and cells, frame rendering, terminal modes, and input parsing.

React is the application authoring layer, not a terminal renderer. There is no
browser, DOM, or JavaScript renderer fallback. Native sources and `sytui/ui`
remain available for existing integrations. Use package roots rather than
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

Use React state and effects for new screens. `createReactApp({ element })` owns
one persistent React root; closing the app unmounts it and releases effects and
subscriptions. Use `useRenderContext` from `@sytui/react` for the live viewport.

Existing integrations can embed a native `AppSource` with `NativeSource`.
The embedder retains source ownership and must dispose it separately.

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
