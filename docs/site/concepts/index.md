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
- [Component customization](component-customization.md) explains override
  layers, recipe replacement and the unstyled presentation of the first-party
  components.
- [Support and stability](../support/index.md) explains what the current
  incubation boundary does and does not promise.

## State and actions stay semantic

Use React state and effects for new screens. `createReactApp({ element })` owns
one persistent React root; closing the app unmounts it and releases effects and
subscriptions. Use `useRenderContext` from `@sytui/react` for the live viewport.

Existing integrations can embed a native `NativeScreenSource` with `NativeSource`.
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
without a cast. The hook returns the host-neutral context by default; an app
under the `sytui` facade reads the native applied commit by naming the type,
`useRenderContext<RenderContext>()` with `RenderContext` from `sytui`.

`measuredScrollFor(id)` resolves when you call it, against the latest accepted
commit. A lookup returns a node's geometry only while that commit matches the
viewport and scene of the render that obtained the lookup; after a resize it
returns `null` until a commit for the new size is accepted. A component that
reads one while rendering (for example to apply a queued scroll) therefore sees
current geometry in a frame render and in an action's render alike. Once the
host renders a root created by `createReactApp`:

- State changes that do not come from an action (timers, subscriptions,
  `useSyncExternalStore` stores, effects) wait for the next host frame. React
  asks the host for that frame and renders against the context the host passes
  to it. Work React queues while that frame renders, including the host's own
  context arriving, renders in the same frame: the first frame is published
  once, with the host's viewport.
- A source that invalidates itself in every frame does not stop the terminal's
  input or `start()`: the host renders at most a bounded run of frames per
  request and continues after the event loop has turned, so typed keys and
  clicks are dispatched between frames.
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

### Observing committed frames

Pass `onCommitted({ viewport, nodeIds })` to `createReactApp` or `createRoot` to
observe each frame after React commits and before the host lowers it. `nodeIds`
holds the canonical decimal ids of the committed tree, including the ids the
host derives for nodes without an explicit `id`; native screens embedded with
`NativeSource` are already resolved. Use it to check an action's `nodeId`
against what is on screen or to detect whether a dialog or overlay is present.
The observer runs synchronously on the render path: it must not render, set
React state or throw (a throw fails the frame), and it can run more than once
per visible frame.

An `onAction` handler belongs to the element that declares it and is dispatchable
only while that element is in the committed frame. When the element leaves, the
host refuses a late dispatch of its action, so a component needs no node-id
bookkeeping to refuse stale actions. `useAction(commandId, handler)` extends
that ownership to a whole component subtree: the handler is live from the commit
that mounts the component until the commit that removes it.
`useFocusRequest()` asks the host to focus
a node on the next committed frame; the request yields to a modal scope and to
focus the user moved after the call.

### Fixed-height siblings next to an `h-full` child

Cell layout follows CSS flexbox: when children overflow the main axis, every
item shrinks by `flex-shrink` (default 1) weighted by its base size, but never
below its automatic minimum. A column of `[h-1 marker, h-full content]` in a
10-row box therefore gives the marker 1 row and the content 9, whichever order
they appear in.

The automatic minimum (`min-height: auto` / `min-width: auto`) decides how far
an item may shrink:

- A fixed `width` / `height` (`h-1`, `w-20`) is its own minimum. Unlike a
  browser, which lets it shrink to its content, a fixed item keeps its cells
  next to flexible siblings. An explicit `min-height` / `min-width` below the
  size makes it shrinkable.
- Percentage (`h-full`) and `grow` (fraction) sizes are the flexible part of a
  line and have no minimum, so `h-full` yields to its fixed siblings.
- Content-sized (`auto`) items never shrink below their content, and a
  scroll container (`overflow: hidden` or `scroll` on the main axis) without
  a fixed size has no content minimum.

A container that itself scrolls along its main axis does not shrink its
children: list rows keep their size and the container scrolls. The
`flex-shrink` style property (`0` keeps an item at its base size) can be set
inline (`flexShrink: 0`) or with the `shrink-0` class; `shrink` and `shrink-<n>`
restore or weight it.

Flex item utilities follow Tailwind: `shrink`, `shrink-0`, `shrink-<n>`,
`grow-0`, `grow-<n>`, `basis-auto` and `basis-<cells>`, and the matching
`flexShrink`, `flexGrow` and `flexBasis` layout style fields (a basis is
`auto`, `cells` or `percent`, never a fraction). Plain `grow` keeps its
fraction-size meaning. The last utility wins, as for every other utility.

The `sytui/ui` chrome (`Navbar`, `StatusBar`, `AppShell` command bar, legend and
navbar, `Tabs` and `SegmentedControl` strips, `Pagination` and `Dialog`
title/description) sets `flexShrink: 0`, so an overcommitted viewport clips the
body instead of squeezing a bar below its own height. Pass `shrink` or a
`flexShrink` style to opt a bar back in.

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
