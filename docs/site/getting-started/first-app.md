# Build your first app

## Project JSX configuration

Author applications with React 19 and one persistent React root. Install the
private SDK bundle plus `react@19.3.0` and `@types/react@19.3.0`; configure:

```json
{
  "compilerOptions": {
    "strict": true,
    "jsx": "react-jsx",
    "jsxImportSource": "@sytui/react"
  }
}
```

If your build tool does not read `tsconfig.json`, configure its automatic JSX
runtime with the same import source. No file-level pragmas are needed.

```tsx
import { run } from "sytui";
import { Text } from "@sytui/react";

await run(<Text text="hello from SyTUI" />).waitUntilExit();
```

Save this as `src/main.tsx` in the app created by the
[checkout bootstrap](index.md#install-from-this-checkout), then run `npm start`.
`run` owns exactly one React root and transfers it to the terminal
app. Exiting the app unmounts the tree, cleans effects and subscriptions, and
releases the root's action registrations. Do not create a separate root or
manually pass a source and action registry.

`run(element, options)` takes theme, keymap, actions, interaction and advanced
host options, installs the default interrupt handlers, restores the terminal on
a signal or fatal failure, and returns a handle with `exit()`,
`waitUntilExit()` and `rerender(element)`. A component leaves with
`useApp().exit()` from `@sytui/react`.

## State and semantic input

React owns application state and effects. Catalogue callbacks receive semantic
action contexts, not browser events:

```tsx
import { useState } from "react";
import { Button } from "@sytui/react";

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <Button
      commandId="counter.increment"
      label={`Count ${count}`}
      onAction={() => setCount((current) => current + 1)}
    />
  );
}
```

Pass `<Counter />` to `run`. Keyboard and pointer routes
reach the same committed callback. Stable commands outside the component tree
can instead be registered in the application's `actions` option.

## Keep the terminal boundary explicit

This is not a browser or DOM renderer. React evaluates components; the native
Rust runtime owns retained semantics, layout, Unicode-safe text, input parsing,
terminal modes and output. Keep raw mode, cursor sequences and terminal writers
out of components. Do not add `onClick` or `onKeyDown` browser callbacks.

Use `useRenderContext` from `@sytui/react` for the live viewport.
`app.styleEnvironment` reports resolved color depth, no-color and ASCII output.
Cell output is the portable baseline; graphics require an admitted host
capability and a bounded fallback. See the
[terminal model](../concepts/terminal-model.md) and
[lifecycle](../concepts/lifecycle.md).

State that lives outside React, such as a controller or a store, is read with
`useSyncExternalStore` and stays caller-owned: dispose it separately after the
app closes. The generated starter is one React component hosted with
`run`.

Next: [Add state and actions](stateful-dashboard.md).
