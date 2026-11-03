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
`NativeSource` and `NativeElement` add no layout wrapper: the embedded tree's
root is the layout child of the surrounding React stack and inherits that
parent's direction, sizing and overflow. To size it, wrap it in a React
element with `className` (for example `<view className="col h-2 overflow-hidden">`);
overflow is visible by default, so clip explicitly when the wrapper is smaller
than the content.

### Frame-consistent host context

`useRenderContext()` also exposes the host's fields, such as
`measuredScrollFor`, which describe the last accepted terminal geometry. They
are typed on the hook itself (`RenderContext` from `@sytui/jsx`, extended by
`sytui`'s `RenderContext`), and the commit it returns is accepted by
`ScrollArea.measuredScroll` and `VirtualizationController.syncMeasuredCommit`
without a cast.

`measuredScrollFor(id)` resolves when you call it, against the latest accepted
commit. A lookup returns a node's geometry only while that commit matches the
viewport and scene of the render that obtained the lookup; after a resize it
returns `null` until a commit for the new size is accepted. A component that
reads one while rendering (for example to apply a queued scroll) therefore sees
current geometry in a frame render and in an action's render alike. Once the
host renders a root through `createReactApp` or `root.source`:

- State changes that do not come from an action (timers, subscriptions,
  `useSyncExternalStore` stores, effects) wait for the next host frame. React
  asks the host for that frame and renders against the context the host passes
  to it.
- Action callbacks (`onAction`, `actions`) still commit before the action
  resolves, because the next input must reach current callbacks. That render
  happens between frames with the previous frame's context. Its
  `measuredScrollFor` still reads the latest accepted commit, but its viewport
  is the previous frame's. Components that read a host field in such a render
  also render again in the next frame, with that frame's context. When a lookup
  returns `null`, keep the pending work queued rather than consuming it; it is
  applied by the next frame's render.
- `root.render()` and `root.flush()` are explicit synchronous calls and behave
  like an action's render.
- Transition and `Suspense` retry renders use React's own scheduler and are
  not tied to a frame.

### Observing the resolved scene

Pass `onResolved(tree, { viewport })` to `createReactApp` or `createRoot` to
observe each frame after React commits and before the host lowers it. `tree` is
the exact tree the host receives, with every viewport factory (including
`NativeSource`) resolved, so `collectSceneNodeIds(tree)` from `@sytui/jsx`
yields the host's node ids. Nodes without an explicit `id` get ids derived from
their position in the whole tree, so only the resolved tree, not a standalone
sub-tree, predicts them; use it for guards on `input.nodeId` or to detect
whether a dialog or overlay is present. The observer runs synchronously on the
render path: it must not render, set React state or throw (a throw fails the
frame), and it can run more than once per visible frame.

### Fixed-height siblings next to an `h-full` child

Cell layout allocates a column's (or row's) children in order, each clamped to
the space remaining. It does not implement CSS `flex-shrink` or
`min-height: auto`. An `h-full` child takes the parent's whole height, so any
fixed-height sibling after it (even `h-1` or `min-h-1`) receives 0 rows and
disappears silently; a fixed sibling before it keeps its rows and the `h-full`
child is clipped. `flex-shrink` utilities are unsupported. Give the flexible
child `grow` (or a fraction height) instead of `h-full` so fixed siblings on
both sides keep their rows and it takes the remainder.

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
