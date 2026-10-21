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
import { createRoot } from "@sytui/react";
import { runApp } from "sytui";

function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  return (
    <view
      id={1n}
      semantics={{ role: "button", name: "Increment" }}
      style={{
        interaction: { focusable: true },
        layout: {
          height: { kind: "cells", value: 1 },
          width: { kind: "cells", value: 16 },
        },
      }}
      bindings={[
        {
          commandId: "counter.increment",
          keyboardRoutes: [{ keys: ["Enter"] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ]}
      onAction={(context) => {
        // context is UIActionContext, not a browser event.
        if (context.commandId === "counter.increment") {
          setCount((current) => current + 1);
        }
      }}
    >
      <text>{String(count)}</text>
    </view>
  );
}

const root = createRoot();
root.render(<Counter />);
try {
  await runApp({ source: root.source, actions: root.actionRegistry });
} finally {
  root.unmount();
}
```

The host owns terminal setup and shutdown; interrupt the application normally
to exit. Pass the registry itself, not a copied command map: committed callback
registrations change as the React tree changes. `createApp` accepts the same
`source` and `actions` pair when explicit start/close control is needed.

## Supported surface

- `createRoot`, `ReactRoot`, root snapshots/listeners and `ReactAdapterError`.
  `render` and `flush` publish committed trees. `unmount` is idempotent and
  releases effects, subscriptions, listeners and owned action leases.
- Intrinsics: `view`, `text`, `input`, `scroll-area`, `overlay`, `portal`,
  `custom-paint` and `custom-surface`, with the canonical semantic prop types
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
- `actions`, `actionRegistry` and `registerAction` support application-owned
  stable command handlers without `onAction`. Exact leases prevent an old
  owner from unregistering a newer owner's handler.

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

## Transitional boundary

`ReactRoot.source` and `ReactAppSource` are migration-compatibility types for
connecting this React facade to the existing native host. They are marked
`@deprecated` to bound that transition, not to recommend a custom source API.
Applications should author React trees and pass the supplied bridge unchanged;
do not implement, subclass or extend an AppSource for React. AppSource retirement
and catalogue-wide component migration are separate changes. Existing
`@sytui/ui` functions return semantic elements, not React components; use the
intrinsics above rather than rendering those functions as React components.
