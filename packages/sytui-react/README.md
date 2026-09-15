# @sytui/react

Private `0.0.0` React authoring adapter for SyTUI's canonical semantic host.
React owns component evaluation, hooks, and effect cleanup. The adapter keeps
only a bounded host tree and converts it to immutable `UIElement` values;
`@sytui/jsx` and the native host continue to own semantic lowering, layout,
focus, input routing, frame construction, and terminal lifecycle.

Interactive callbacks stay outside immutable props. Register stable command
handlers on the root and declare keyboard and pointer routes in `bindings`:

```tsx
/** @jsxImportSource @sytui/react */

import { useState } from "react";
import { createRoot } from "@sytui/react";

let updateCount: ((update: (current: number) => number) => void) | undefined;

function Counter() {
  const [count, setCount] = useState(0);
  updateCount = setCount;
  return (
    <view
      id={1n}
      semantics={{ role: "button", name: "increment" }}
      bindings={[{ commandId: "counter.increment", keyboardRoutes: [{ keys: ["Enter"] }] }]}
    >
      <text>{String(count)}</text>
    </view>
  );
}

const root = createRoot({
  actions: { "counter.increment": () => updateCount?.((current) => current + 1) },
});
root.render(<Counter />);

// Give root.source to the native host or a deterministic SyTUI test harness.
root.unmount();
```

`root.actionRegistry` dispatches against the committed semantic scene. Shared
registries use bounded action leases, so layered roots can mount and unmount in
any order without restoring another root's handler. `unmount()` is idempotent
and runs React effect cleanup before releasing the root's leases.

The adapter deliberately has no browser event model, direct terminal writer,
alternate layout engine, portal target, or framework-specific callback props.
Unsupported values fail closed at the React-to-SyTUI boundary.
