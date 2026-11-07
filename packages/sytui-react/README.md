# @sytui/react

React 19 strict-TSX authoring for SyTUI's native semantic host. React owns
component evaluation, hooks, reconciliation and effect cleanup. The adapter
produces immutable `UIElement` trees; Rust retains layout, focus, hit testing,
input routing, rendering and terminal lifecycle. This is not React DOM or a
second terminal renderer.

Use React `>=19.3.0 <20` and the exactly pinned `react-reconciler` `0.34.0`.
An incompatible installation fails with `SYTUI_REACT_INCOMPATIBLE_VERSION`;
install the supported React version and reinstall the matching SDK bundle.

## Strict TSX configuration

No file pragmas are needed:

```json
{
  "compilerOptions": {
    "strict": true,
    "target": "ES2022",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "jsx": "react-jsx",
    "jsxImportSource": "@sytui/react"
  }
}
```

For Vite, also set `oxc.jsx` to
`{ runtime: "automatic", importSource: "@sytui/react" }`. TypeScript's settings
do not configure Vite's transform. Both `@sytui/react/jsx-runtime` and
`@sytui/react/jsx-dev-runtime` export the matching automatic runtime and JSX
types, including React fragments, StrictMode and Suspense.

## Run an interactive tree in the native host

```tsx
import { useState, type ReactElement } from "react";
import { Button } from "@sytui/react";
import { run } from "sytui";

function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  return (
    <Button
      id={1n}
      label="Increment"
      commandId="counter.increment"
      style={{
        interaction: { focusable: true },
        layout: {
          height: { kind: "cells", value: 1 },
          width: { kind: "cells", value: 16 },
        },
      }}
      onAction={(context) => {
        // context is UIActionContext, not a browser event.
        if (context.commandId === "counter.increment") {
          setCount((current) => current + 1);
        }
      }}
    >
      <text>{String(count)}</text>
    </Button>
  );
}

await run(<Counter />).waitUntilExit();
```

The app owns one persistent React root and the host's terminal lifecycle.
Exiting the app unmounts React and releases effects and owned action leases.
Pass theme, keymap, stable actions and interaction options directly to `run`.

`useApp()` returns `{ exit() }` for the application the component runs in:
`useApp().exit()` closes it, `run`'s `waitUntilExit()` settles once the terminal
is restored, and no other in-app close path exists. It throws outside an
application started with `run`. `useClipboard()` and `useCapabilities()` return the
terminal clipboard (`write(text)`) and the live capability evidence
(`supports(feature)`, `get(feature)`) of that application.

## Supported surface

- Lower-level integrations can use `createRoot`, `ReactRoot`, root
  snapshots/listeners and `ReactAdapterError`; new apps use `run` from `sytui`.
  `render` and `flush` publish committed trees. `unmount` is idempotent and
  releases effects, subscriptions, listeners and owned action leases.
- Intrinsics: `view`, `text`, `input`, `scroll-area`, `overlay`, `portal`,
  and `custom-surface`, with the canonical semantic prop types
  and React children/keys. Unknown props and incorrect callbacks are type errors.
  React keys preserve retained host identity during reorder. Use explicit native
  `id` values when binding external controllers or addressing focus directly.
- `onAction: UIActionHandler` on host elements handles the semantic routes in
  nonempty `bindings`. `UIActionContext` and `UIActionHandler` are exported types.
  Keyboard and pointer routes share one callback; there is no browser event
  model, `onClick`, event bubbling or implied keyboard mapping.
- `useSyncExternalStore`, re-exported from React, subscribes to application stores
  using stable `subscribe` and `getSnapshot` functions. Snapshots must be cached
  until state changes. React cleans subscriptions on replacement/unmount,
  including StrictMode effect cycles. Other React hooks come from `react`.
- `useRenderContext()` returns the context the host renders the root with:
  the live viewport and typed host fields such as `measuredScrollFor`, which
  needs no cast. The default type is host-neutral; under the `sytui` facade call
  `useRenderContext<RenderContext>()` (`RenderContext` from `sytui`) for the
  native applied commit. Components re-render when the viewport changes, before that
  frame is lowered; other fields are read live and do not trigger renders.
- `actions`, `actionRegistry` and `registerAction` support application-owned
  stable command handlers without `onAction`. Exact leases prevent an old
  owner from unregistering a newer owner's handler.
- `useApp().exit()`, `useClipboard().write(text)` and `useCapabilities()` reach
  the running terminal application and require a root started by `run`; they
  throw a `TypeError` in any other root. `useAction(commandId, handler)` binds a
  command to the component that owns it and retires it on unmount.
- Kit components compose catalogue primitives into application chrome:
  `GlyphIcon`, `Chip`, `NavItem`, `NavList`, `SearchField`, `ActionBar`, `Steps`,
  `StatusLine`, `Kbd`, `Stepper`, `SwatchGroup`, `RadioCard` and `Toggle`. Each
  accepts `id`, `className` and `style` for its root and a typed `partStyles`
  keyed by its own part names (`KitPartStyles<Part>`), and exports a
  `…Variants` function with the default utilities per part. They are controlled
  and command-driven: selection and values come from props, interaction runs a
  `commandId`. Icons paint as vectors on Kitty graphics routes and draw their
  text fallback on cell routes. The kit is built on the classic JSX runtime so
  the React version check runs before any JSX runtime loads. See the
  [kit reference](../../docs/site/reference/kit.md).

## Catalogue migration slice

The current catalogue contains 101 declarations, all bound for React:
thirty-four layout, display and controlled bindings, nineteen media, paint and
agent surfaces, sixteen live viewport display components, fourteen overlay and
scroll components, and eighteen collection and navigation components.
Their props derive from the existing native exported props, with React
children and keys and a typed `onAction`. `Spacer` remains childless.
Unknown literal props are rejected in all forms. Named properties in variable
spreads are also extra-key checked when generics are inferred. With an explicit
item type such as `<VirtualizedList<Item> ... />`, variable spreads are not
extra-key checked because TypeScript does not infer the additional exact-props
parameter; declared prop types and required props still apply. Prefer inferred
generics for exact spreads. This item-type exception is specific to
`VirtualizedList`: `DataGrid`, `Select`, `List`, `Table`, and the other catalogue
bindings have no item-type generic and retain inferred spread exactness.
As in TypeScript JSX generally, a spread containing only an open index signature
has no statically known extra keys; use a typed props object instead. Direct
function calls with inferred generics reject open index signatures.

React reconciles the children first; committed lowering invokes the original
native factory with semantic children. Native styles, named part overrides,
semantics and keyboard/pointer bindings are not reimplemented. The existing
facade owns callback registration and retirement. Content-part restyling
preserves native side-table metadata and retires affected callback generations.
Keys preserve child host identity across reorder; explicit `id` values still
address native focus.

`catalogue-pending.json` is empty: `DataGrid` and `VirtualizedList` are bound.
The inventory remains the lockstep mechanism for future catalogue additions.
`npm run catalogue:check` requires every canonical declaration to have a public
React binding or an explicit pending entry, rejects overlap/stale entries, and
fails when a newly added declaration is not accounted for. Pending is not
equivalent to migrated.

### Stateless display and feedback

`Breadcrumb`, `EmptyState`, `FailureState`, `LoadingState`, `Spinner`,
`StatusState`, `Text`, and `ThemePreview` also derive their props from native
declarations and lower through the original factories. Native default content,
text selection, lifecycle semantics and named part styles remain unchanged.

`Alert`, `AsciiHeading`, `Badge`, `CodeBlock`, `Diff`, `Divider`, `Gauge`,
`KeyHint`, `KeyboardLegend`, `Markdown`, `Meter`, `Progress`, `QRCode`,
`RichText`, `RichTextBlocks`, and `StatusBar` preserve native live viewport
resolution, including narrow terminal wrapping and responsive columns. `Badge.icon`
and `StatusBar.left`, `center`, and `right` accept reconciled React nodes.
`CodeBlock.highlighter` and `Markdown.highlighter` retain native provider identity;
semantic action callbacks use `onAction`, never native props.

### Layout and shell bindings

`AppShell`, `CenteredStage`, `Grid`, `Navbar`, and `ResponsiveShell` are also
available as strict React components. Their native factories still own viewport
resolution, track placement, breakpoints and narrow-terminal policy. `AppShell`
accepts React nodes in its typed `navbar`, `sidebar`, `commandBar`,
`softCommandBar`, `legend`, and `statusBar` regions. `ResponsiveShell.sidebar`
and all four native Grid item content spellings (`children`, `child`, `content`,
`element`) likewise accept React nodes. Keys retain child component identity
inside regions and Grid descriptors; give Grid descriptors stable native `id`
values when reordering them.

```tsx
import { AppShell, CenteredStage, Grid, Navbar } from "@sytui/react";

<AppShell navbar={<Navbar>Commands</Navbar>} sidebar={<text>Navigation</text>}>
  <CenteredStage maxWidth={72}>
    <Grid
      columns={[20, { kind: "fraction", weight: 1 }]}
      items={[{ id: "details", column: 2, content: <text>Details</text> }]}
    />
  </CenteredStage>
</AppShell>;
```

`Dialog`, `ConfirmDialog`, `Drawer`, `Sheet`, `Overlay`, `Popover`, `Tooltip`,
`Toast`, `ToastStack`, `ScrollArea`, `ScrollBar`, `ScrollBarCorner`, `SplitPane`,
and `ResizableRegion` use the original native factories. Dialog title,
description and close regions, split pane pairs/aliases, and resizable content
accept React nodes. Controllers, measured scroll state and scrollbar models
retain their native identity; React never implements focus restoration,
Escape precedence, scrolling or pointer capture. Keep controllers stable across
renders and use keys for retained content. Native split/resizable actions still
leave size state with the caller. The other layout declarations (`Box`,
`Column`, `Row`, `Spacer`, `Stack`, `Panel`, `Sidebar`, `Focusable`) were already
bound in the initial slice.

### Collections and navigation bindings

`List`, `Select`, `Combobox`, `Menu`, `ContextMenu`, `CommandPalette`, `Tabs`,
`Table`, `DataGridColumnHeader`, `Tree`, `Accordion`, `Keymap`, `WhichKey`,
`SegmentedControl`, `RadioGroup`, and `Pagination` invoke their native factories.
Native item declarations remain authoritative. Where supported, menu/select
`content`, tab `panel`, tree `icon`, accordion `content`, and table rich-cell
`content` accept React nodes. Nested groups and submenus retain keyed React
content when reordered. Use stable item IDs and an explicit surface `id` for
native focus addressing.

Item collections expose `onSelect(id, context)`, with a native `UIKey` and
`UIActionContext`, for item activation through either keyboard or pointer.
`CommandPalette` also reports registry/inspection-derived selections using the
original command ID. `onAction` receives each activation as well as other semantic
commands. Controllers, query controllers and command registries retain identity
through the explicit native reference transport; they are not serialized into
scene props.

`DataGrid` and generic `VirtualizedList<Item>` use a committed discovery pass.
Native factories select the bounded window, reveal selection, update column
models and query lazy sources only after React commits. Publication waits for
the discovered React slots to commit; discovery never publishes placeholders.
`renderItem`, grid-wide and column-local `renderCell`, `renderFilter`, and
`filterContent` accept React content. Primitive cell output reaches native
text-versus-rich classification unchanged. Stable row/column keys retain hook
state and native anchors across append commits. Keep sources and controllers
caller-owned, and re-render when their data changes. `onAction` observes native
row commands; nested React cell actions retain their own single dispatch.
Grid cell contexts expose the native resolved `rowKey`; duplicate IDs use the
positional `rowIndex` fallback, keeping their content and callbacks independent.

The catalogue families and their native source files are:

| Family                                                      | Native sources under `packages/sytui-ui/src/`                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Collections and navigation                                  | `list.ts`, `select.ts`, `combobox.ts`, `menu.ts`, `context-menu.ts`, `tabs.ts`, `table.ts`, `data-grid.ts`, `data-grid-column-header.ts`, `virtualized-list.ts`, `catalogue/tree.ts`, `breadcrumb.ts`, `keymap.ts`, `key-hint.ts`, `legend.ts`, `which-key.ts`, `segmented-control.ts`, `radio-group.ts`                                                                      |
| Dialogs, overlays and scroll                                | `dialog.ts`, `drawer.ts`, `overlays.ts`, `tooltip.ts`, `toast-stack.ts`, `scroll-area.ts`, `scrollbar.ts`, `split-pane.ts`, `resizable-region.ts`, `layout-primitives.ts`                                                                                                                                                                                                     |
| Content, custom surfaces and paint                          | `catalogue/chart.ts`, `catalogue/sparkline.ts`, `catalogue/inspector.ts`, `terminal-surface.ts`, `media.ts`, `diff.ts`, `rich-text.ts`, `rich-text-blocks.ts`, `markdown.ts`, `code-block.ts`, `log-viewer.ts`, `transcript.ts`, `qr-code.ts`, `ascii-heading.ts`                                                                                                             |
| Feedback, agent surfaces and remaining display declarations | `catalogue-phase2.ts`, `catalogue-phase2/`, `catalogue/status.ts`, `catalogue/palette.ts`, `states.ts`, `feedback.ts`, `badge.ts`, `gauge.ts`, `avatar.ts`, `checkbox.ts`, `slider.ts`, `progress.ts`, `theme-picker.ts`, `process-view.ts`, `structured-tool-parts.ts`, `agent-stream.ts`, `approval-queue.ts`, `question-queue.ts`, `prompt-tools.ts`, `compact-actions.ts` |

The internal catalogue seam invokes native factories only from committed host
lowering. `nativeBinding<Props>(factory)` adapts a required-prop native factory
to the registry transport; public props still derive from `Props`. A `controller`
is captured separately by identity and never serialized. `lowerCatalogueElement`
clones each native node with `copyElementMetadata`, preserving controller,
overlay-invoker, component, lifecycle, unmount and viewport side tables; paint
references remain in native props. Viewport factories re-enter the same lowering
path after resolution. React `key` is reconciler identity, not a component prop.
The root receives the retained React host key, while
native descendant keys remain intact. React-authored child boundaries keep their
own action resolvers, including metadata-preserving style/FormField clones and
viewport-resolved children. Rewritten bindings and their arrays are frozen.
A catalogue `onAction` covers bindings generated anywhere in its native subtree,
including submit buttons; callbacks never enter props.
Empty React children are omitted so native default content is preserved.
`copyElementMetadata(source, target, transform?)` composes a styling transform
with live viewport resolution, so content-part classes and disabled interaction
survive responsive factory replacement. Named slots and Grid item content keep
their own callback ownership. Id-less keyed Tables and Tabs retain their native
owner IDs across commits and reorder.
The lowercase intrinsics, native catalogue, examples and documentation keep
their existing contracts.

`Form.submit` and `Composer.attachments` accept React children, reconciled through
the internal `CATALOGUE_SLOT` transport before calling the native factory.
Controller-backed inputs retain their native discovery metadata; `FormField`
leaves automatic input IDs to the facade and reapplies its associations after
viewport resolution. Explicit input IDs keep the native explicit-binding contract.

Automatic Input and Editor attachment preserves a containing Dialog's `invokerId`;
no explicit input ref is needed for focus restoration. Dialog and ConfirmDialog
restore their explicit invoker on close, including nested modal scopes.

### Image, paint and agent surfaces

`Avatar`, `Image`, `Chart`, `Sparkline`, `TerminalSurface`, `Inspector`,
`LogViewer`, `Transcript`, `ProcessView`, `AgentStream`, `StructuredToolParts`,
`ApprovalQueue`, `QuestionQueue`, `PromptCompletion`, `PromptHistory`,
`PromptTools`, `CompactActions`, and `ThemePicker` use native factories.
`Avatar.icon` and `Avatar.badge` accept reconciled React nodes. Native paint
elements, media leases, cell surfaces, selection/controllers and native render
functions travel by identity through explicitly declared reference props.
They are consumed only by the native factory, never serialized as callbacks.
The internal `bind(name, slots, referenceProps)` seam declares these references;
intrinsic prop validation is unchanged. Only native-normalized props retain
reference identity; caller-returned structural elements are validated and
snapshotted before publication. Opaque paint resources and side tables are not
copied. `CompactActions.controller` and `drawerController` remain independent.
Streaming controllers remain caller-owned: subscribe to their
snapshots and commit updates without replacing the controller. Native measured
scroll discovery, anchors and terminal child-process unmount hooks remain intact;
React does not create or take ownership of a child PTY.

Callbacks never enter immutable native props. Abandoned/suspended work registers
nothing. Enabled callbacks keep their generation across commits with unchanged
eligibility inputs and invoke the latest committed closure, even while the native
host still displays an earlier text update. Changes to style, classes, responsive
inputs, bindings or any semantic style state (including checked and selected)
retire the generation immediately;
native lowering must admit its replacement using the host's configured theme
and style environment, after partitioning motion utilities. Disabled callbacks
remain retired, including semantic disabled state without style declarations.
Removing, hiding or unmounting a binding also releases its generation. Retired
scenes and captured handlers cannot invoke a later generation.
The callback still receives the authored `commandId`; native scene command IDs
for callbacks are private generation tokens. Updating a callback on a retained
node replaces its closure without remounting its controller.

## Committed frames and focus requests

`createRoot({ onCommitted })` and `run(element, { onCommitted })` report each
frame the host lowers as `{ viewport, nodeIds }`; `nodeIds` holds the canonical
decimal ids of the committed tree. `onAction` handlers are dispatchable only
while their element is committed, so a late action from a removed control is
refused. `useAction(commandId, handler)` gives a whole component the same
ownership: the handler answers `commandId` from the commit that mounts the
component until the commit that removes it, so a late dispatch from a frame that
still showed the component is refused without collecting node ids. Give each
component instance its own command id, such as one per list row.
`useFocusRequest()` returns `(nodeId: bigint | string) => void`; the
host focuses that node when the next frame commits unless an open modal excludes
it or the user moved focus after the call, and the native layout then scrolls
every scroll owner of the node just far enough to reveal it, like a browser does
for a programmatic focus. It throws on a host that does not accept focus
requests.

## Transitional boundary

Applications pass React trees to `run`; the facade attaches the root
to the terminal host and the action registry internally, and a root exposes no
source object. `@sytui/ui` factories return native semantic elements, not React
components. Import catalogue bindings from `@sytui/react`; use supported
intrinsics for other React-authored surfaces.

State that lives outside React, such as a controller or a store, is read with
`useSyncExternalStore` and stays caller-owned: dispose it after closing the app.
Commands route by ID; install handlers with `useAction` or pass them in
`run(element, { actions })`.
