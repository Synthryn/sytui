# @sytui/react

React 19 strict-TSX authoring for SyTUI. React owns component evaluation,
hooks, reconciliation and effect cleanup. The direct root (`createDirectRoot`)
mirrors the committed tree into SyTUI's retained scene, and Rust retains
layout, focus, hit testing, input routing, rendering and terminal lifecycle.
This is not React DOM or a second terminal renderer. Applications use `run`
and the components from `sytui`; this package is the React binding underneath.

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

## Run an interactive tree

```tsx
import { useState, type ReactElement } from "react";
import { Button, run } from "sytui";

function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  return (
    <Button onPress={() => setCount((current) => current + 1)}>
      <text>{`Increment ${String(count)}`}</text>
    </Button>
  );
}

await run(<Counter />).waitUntilExit();
```

The app owns one persistent React root and the host's terminal lifecycle.
Exiting the app unmounts React and releases effects and owned commands.

## Supported surface

- `createDirectRoot` and its `Direct*` types are the host-facing contract the
  `sytui` facade builds on. `DirectHandle` is the ref handle intrinsic elements
  and components expose.
- Intrinsics: `view`, `text`, `input`, `scroll-area`, `overlay`, `portal` and
  `custom-surface`, with the canonical prop types and React children/keys.
  Unknown props and incorrect callbacks are type errors.
- `useApp()` returns `{ exit() }` for the application the component runs in;
  `run`'s `waitUntilExit()` settles once the terminal is restored. It throws
  outside an application started with `run`. `useClipboard()` and
  `useCapabilities()` return the terminal clipboard (`write(text)`) and the live
  capability evidence (`supports(feature)`, `get(feature)`) of that application.
- `useRenderContext()` returns the context the host renders the root with: the
  live viewport and typed host fields. The default type is host-neutral; under
  the `sytui` facade call `useRenderContext<RenderContext>()` (`RenderContext`
  from `sytui`). Components re-render when the viewport changes.
- `useAction(commandId, handler)` binds a command to the component that owns
  it: the handler answers `commandId` from the commit that mounts the component
  until the commit that removes it, so a late dispatch from a frame that still
  showed the component is refused. Give each component instance its own command
  id, such as one per list row. The latest `handler` runs without re-registering.
- `useFocusRequest()` returns `(nodeId: bigint | string) => void`; the host
  focuses that node when the next frame commits. It throws on a host that does
  not accept focus requests.
- `run(element, { onCommitted })` reports each frame the host lowers as
  `{ viewport, nodeIds }`.
- `useSyncExternalStore`, re-exported from React, subscribes to application
  stores using stable `subscribe` and `getSnapshot` functions. State that lives
  outside React stays caller-owned: dispose it after closing the app.
