# Migrate from OpenTUI

Port behavior, not renderable names. OpenTUI Core and OpenTUI React both render
terminal-cell trees, but they put composition and lifecycle at different
boundaries. SyTUI's supported application path is `sytui` plus `sytui/ui`: the
facade owns terminal interaction and lifecycle, and the catalogue defines
component behavior.

Use this matrix to choose the new boundary before translating individual
components. Existing OpenTUI mappings follow its current [OpenTUI quickstart],
[renderables], [layout], [React bindings], [OpenTUI lifecycle], [keyboard input],
and [colors] documentation. The media and terminal-feature mappings also follow
the official [OpenTUI image], [OpenTUI embedded terminal], and [OpenTUI
notifications] docs. Recheck those references when upgrading OpenTUI; its
component inventory and package support can change.

## Migration matrix

| Concern                   | OpenTUI Core                                                                                                                            | OpenTUI React                                                                                                                                                                                                                     | SyTUI public destination                                                                                                                                                                                                                                                                        |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Lifecycle**             | The app creates `createCliRenderer()`, adds nodes to `renderer.root`, and owns `renderer.destroy()` on every exit path.                 | The app creates the renderer, adopts it with `createRoot(renderer)`, and renders React. `root.unmount()` runs React cleanup but leaves the renderer alive; `renderer.destroy()` releases the renderer and also unmounts the root. | Use `runApp({ source })` for a simple run, or `createApp()` when the caller owns shutdown, stepping, or embedding. `app.close()`/`dispose()` releases the SyTUI-owned host resources. Do not wrap the app in another raw-mode renderer.                                                         |
| **State and tree**        | Retain `Renderable` instances and mutate their properties; parent nodes own the renderable tree.                                        | React state/hooks reconcile intrinsic elements such as `<box>` and `<text>` into Core renderables. Hook subscriptions clean up on unmount.                                                                                        | Keep state in the caller or a `createAppSource`; render catalogue components from that snapshot. The app action updates state and the same native render path draws the next frame.                                                                                                             |
| **Layout and components** | `BoxRenderable` and other renderables use OpenTUI's cell-grid, Yoga-based layout.                                                       | Intrinsic JSX elements map to registered renderables; component names and availability are framework-specific.                                                                                                                    | Select semantic components from the versioned [`sytui/ui` catalogue]. For example, start with `Text` for text, `Panel`/`Box` for a labeled surface, and `Stack`/`Row`/`Column` for composition. Similar purpose is not a promise of equal sizing, focus, or defaults.                           |
| **Input and actions**     | Attach parsed keyboard listeners to the renderer or local bindings to focusable renderables; route mouse events on renderables.         | Use hooks such as `useKeyboard` or component callbacks; hook subscriptions are tied to React mount/unmount.                                                                                                                       | Give an interactive component a `commandId`, register that command once in `createApp({ actions })`, and describe shortcuts with `compileKeymap`. Keyboard and pointer activation reach the same action. Do not carry over raw escape-sequence parsing or add a second component-local handler. |
| **Styling**               | Set renderable options such as `backgroundColor`, `fg`, border, and flex properties; colors accept the documented terminal color forms. | Use renderable props or the JSX `style` prop; this is OpenTUI styling, not browser CSS.                                                                                                                                           | Re-express only needed values with bounded `className`, typed terminal `style`, `partStyles`, and semantic theme tokens. CSS units, DOM selectors, font stacks, and browser paint do not become valid because the property spelling looks familiar.                                             |
| **Verification**          | OpenTUI supplies Core test-renderer facilities; React has its own test wrapper over Core's test renderer.                               | Render and exercise the component through the React test root, then destroy the renderer.                                                                                                                                         | Compile the public recipe, then verify the user-visible command, focus/keyboard and pointer routes, narrow cell widths, and close receipt with the SyTUI test renderer.                                                                                                                         |

The table is a decision aid, not a compatibility promise. Check the catalogue
contract for the SyTUI version you ship, especially component props, parts,
focus behavior, and whether a controller owns retained state. See [lifecycle],
[common workflows], [keyboard and pointer routing], and [testing] for the
SyTUI details.

## Common component starting points

| OpenTUI intent                                             | SyTUI starting point                                       | Migration check                                                                                                                    |
| ---------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `TextRenderable` / `<text>`                                | `Text`                                                     | Move text and emphasis into the component contract; do not copy browser-anchor expectations from terminal hyperlink metadata.      |
| `BoxRenderable` / `<box>`                                  | `Box`, `Panel`, `Stack`, `Row`, or `Column`                | Choose by semantic role and layout intent; compare cell measurements and border behavior rather than mapping every `Box` to `Box`. |
| `InputRenderable` / `TextareaRenderable`                   | `Input`, `Composer`, `Editor`, `FormField`                 | Preserve controlled state, validation, editing, submit, and focus rules using the selected component's documented contract.        |
| `SelectRenderable` / `TabSelectRenderable`                 | `List`, `Combobox`, `RadioGroup`, or `Tabs`                | Choose by whether the user is choosing, filtering, or switching a view. These are not interchangeable aliases.                     |
| `ScrollBoxRenderable`                                      | `ScrollArea` or a component with its own scroll controller | Preserve scroll ownership, keyboard behavior, and viewport bounds. `overflow: scroll` alone is not a scroll model.                 |
| `MarkdownRenderable` / `CodeRenderable` / `DiffRenderable` | `Markdown`, `CodeBlock`, or `Diff`                         | Confirm syntax, wrapping, selection, and output fallback against the local catalogue before porting options.                       |

### Rich media and terminal features

- **Images:** OpenTUI's Core `ImageRenderable` and React/Solid `<image>` render image
  data using Kitty, Sixel, or Unicode blocks. In SyTUI, use [`Image`](../reference/components/image.md)
  (also exported as [`Media`](../reference/components/media.md)) with a
  host-provided `MediaCapabilities` and a matching active `MediaLease`.
  Preserve meaningful `alt` text and explicit cell `bounds`; without the
  admitted capability and lease, SyTUI renders sanitized `alt` text. This does
  not claim OpenTUI protocol or transport parity.
- **Embedded terminal:** OpenTUI's [`EmbeddedTerminalRenderable`][OpenTUI embedded terminal] parses child VT output into a terminal screen in the render
  tree; it is not a process or PTY and is unavailable in OpenTUI React/Solid.
  SyTUI has no public embedded-terminal equivalent; keep this feature
  intentionally deferred under `SYTUI-1535` rather than claiming terminal-session
  parity.
- **Desktop notifications:** OpenTUI's [`notification API`][OpenTUI notifications] uses `renderer.triggerNotification(message, title?)` to send a
  terminal-mediated OSC request; the terminal decides whether a desktop
  notification appears. SyTUI has no terminal desktop-notification API.
  [`Toast`](../reference/components/toast.md) and
  [`ToastStack`](../reference/components/toast-stack.md) are in-terminal UI
  surfaces, not desktop notifications.

### Host-owned Media handoff

SyTUI does not discover graphics support, decode images, or emit a terminal
image protocol. Bind a fresh route snapshot from the host that owns the active
terminal session. This application-owned adapter supplies the current
capabilities, a decimal session generation, and the host lease callback:

```ts
import {
  createMediaCapabilityHandoff,
  createMediaSource,
  Media,
  type MediaCapabilities,
  type MediaHostLease,
  type MediaRequest,
} from "sytui/ui";

type TerminalMediaRoute = {
  readonly generation: string;
  readonly capabilities: MediaCapabilities;
  acquire(request: MediaRequest): MediaHostLease | null;
};

export function createBuildPreview(route: TerminalMediaRoute, pngBase64: string) {
  const source = createMediaSource({ mimeType: "image/png", data: pngBase64 });
  const bounds = { columns: 14, rows: 5 };
  const cancellation = new AbortController();
  const handoff = createMediaCapabilityHandoff({
    capabilities: route.capabilities,
    acquire: (request) => route.acquire(request),
  });
  const lease = handoff.acquire(source, bounds, route.generation, cancellation.signal);
  const view = Media({
    alt: "Build preview",
    bounds,
    capabilities: handoff.capabilities,
    columns: 20,
    fallback: "No preview",
    generation: route.generation,
    ...(lease === null ? {} : { lease }),
    source,
  });

  return {
    view,
    cancel(): void {
      cancellation.abort();
    },
    release(): void {
      lease?.release();
    },
    dispose(): void {
      handoff.dispose();
    },
  };
}
```

`TerminalMediaRoute` is the application's adapter, not a SyTUI host API. Its
capability snapshot and `acquire` callback must belong to the same active
output route; use the current decimal session generation (for example, `"7"`)
for both acquisition and rendering. It must be `"0"` or 1-20 digits without a
leading zero. The host callback owns decoding and protocol output, must honor
`request.signal` and `request.limits`, and returns a releaseable surface lease
only when that output route supports `request.protocol`; otherwise return
`null`. Pass the full image's standard base64 payload as `pngBase64`. A changed
source, bounds, or session needs a new lease.

For SSH, tmux without graphics passthrough, or any route without confirmed
graphics support, report `{ images: false, profile: "cell" }`. The handoff then
does not call `acquire`, and `Media` renders its bounded `fallback` text (the
`alt` text by default). Do not infer graphics support from `TERM` or a terminal
name. With no source or matching lease the cell fallback remains visible;
`loading` and `error`/`errorLabel` select the loading and failure placeholders.
Call `cancel()` to abort host work, `release()` after removing that surface, or
`dispose()` when its owner closes. Disposal may throw `MediaCleanupError` with
unresolved leases in its receipt; retain the returned preview and retry
`dispose()` if the host can recover.

These are candidate concepts, not drop-in replacements. The generated
[`sytui/ui` catalogue] is authoritative for the current names and contracts;
use its linked component pages rather than guessing from an OpenTUI class name.

## Unsupported and deferred mappings

- **React package status:** `@sytui/react` is a supported React 19 strict-TSX
  facade in the exact-pinned private `0.0.0` package closure. It produces the
  native semantic tree; it does not grant a DOM, browser events, or browser
  layout. Use the local SDK bundle with `jsxImportSource: "@sytui/react"` and
  React `>=19.3.0 <20`; publication remains unauthorized.
- **Custom renderables and renderer internals:** OpenTUI subclasses, direct
  access to `renderer.root`, native buffers, and renderer-specific services do
  not have an automatic SyTUI equivalent. Rebuild the behavior behind a public
  catalogue or host contract; otherwise keep it deferred instead of reaching
  through private SyTUI internals.
- **Browser assumptions:** OpenTUI's React renderer is for a terminal, not a
  browser DOM. SyTUI's `className`, dimensions, focus, and paint likewise have
  terminal contracts; browser selectors, CSS layout/units, DOM refs, and
  browser event propagation are not migration shortcuts.
- **Rich terminal routes:** Re-check the SyTUI [terminal model] and component
  contract for each rich protocol or device-dependent feature. Keep a useful
  cell/text fallback where that contract requires it; an OpenTUI feature name
  or local terminal emulator is not capability evidence.
- **No one-to-one guarantee:** Specialized widgets and extension APIs can have
  different selection, editing, ownership, and cleanup behavior. If the needed
  SyTUI behavior is absent from the current catalogue and public host facade,
  record the gap and defer that slice rather than claiming parity.

## One behavior, before and after

This counter keeps the same interactive action: Right increments the count.
The Core version follows the [OpenTUI quickstart] pattern and also illustrates
renderer shutdown on `q`; SyTUI keeps shutdown with its app owner. The SyTUI
version moves the counter into app-owned state, and the key and button share one
command. Its `tsx` recipe is compiled against the public workspace packages by
`node --test scripts/docs-cookbook.test.mjs`.

### Before: OpenTUI Core

```js
import { TextRenderable, createCliRenderer } from "@opentui/core";

const renderer = await createCliRenderer({ exitOnCtrlC: true });
let count = 0;
const counter = new TextRenderable(renderer, { content: "Count 0" });
renderer.root.add(counter);

renderer.keyInput.on("keypress", (key) => {
  if (key.name === "q") {
    renderer.destroy();
  } else if (key.name === "right") {
    counter.content = `Count ${++count}`;
  }
});
```

The renderer owner must also destroy it if startup, another input path, or
application work fails; the `q` handler is not a substitute for complete
shutdown handling.

### After: SyTUI public API

These TSX examples require project-level `jsxImportSource: "sytui"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { compileKeymap, createApp, createAppSource } from "sytui";
import { Button, Panel, Text } from "sytui/ui";

type CounterState = Readonly<{ count: number }>;

const source = createAppSource<CounterState>({
  initialState: { count: 0 },
  render: (state) => (
    <Panel label="counter" className="col gap-1 p-1">
      <Text text={`Count ${state.count}`} />
      <Button commandId="counter.increment" label="increment">
        Add one
      </Button>
    </Panel>
  ),
});

const keymap = compileKeymap([
  {
    id: "counter.increment",
    title: "increment",
    source: "application",
    keys: "Right",
    pointerRoutes: [{ gesture: "activate", button: "primary" }],
  },
]);
if (!keymap.ok) throw new Error(keymap.error.code);

const app = createApp({
  source,
  keymap: keymap.value,
  actions: {
    "counter.increment": (): void => {
      source.updateState((state) => ({ count: state.count + 1 }));
    },
  },
});

try {
  await app.run();
} finally {
  await app.close();
}
```

One action now handles both input routes, and the app owner closes the same
lifecycle on normal exit or failure. For embedded callers that must own every
host step, replace `run()`/`close()` with the `start()`/`step()`/`dispose()`
flow documented in [lifecycle].

## Checks before calling a slice migrated

- [ ] The app has exactly one terminal lifecycle owner and closes it on failure.
- [ ] Each retained widget has a matching public catalogue component or an
      explicitly deferred gap.
- [ ] Keyboard and pointer routes invoke the same semantic action; focus and
      disabled behavior remain observable.
- [ ] Layout and styles were checked at 20, 40, and 80 terminal columns, not
      inferred from browser pixels or familiar property names.
- [ ] The migrated TSX compiles and tests its public behavior, including the
      reduced-capability cell fallback when applicable.

[OpenTUI quickstart]: https://opentui.com/docs/getting-started/quickstart/
[renderables]: https://opentui.com/docs/core-concepts/renderables/
[layout]: https://opentui.com/docs/core-concepts/layout/
[React bindings]: https://opentui.com/docs/bindings/react/
[lifecycle]: ../concepts/lifecycle.md
[OpenTUI lifecycle]: https://opentui.com/docs/core-concepts/lifecycle/
[keyboard input]: https://opentui.com/docs/core-concepts/keyboard/
[colors]: https://opentui.com/docs/core-concepts/colors/
[OpenTUI image]: https://opentui.com/docs/components/image/
[OpenTUI embedded terminal]: https://opentui.com/docs/components/embedded-terminal/
[OpenTUI notifications]: https://opentui.com/docs/core-concepts/notifications/
[`sytui/ui` catalogue]: ../reference/ui.md
[terminal model]: ../concepts/terminal-model.md
[common workflows]: common-workflows.md
[keyboard and pointer routing]: keyboard-pointer-responsive.md
[testing]: testing.md
