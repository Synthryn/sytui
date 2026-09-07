# Build your first app

```tsx
/** @jsxImportSource sytui */

import { runApp, staticSource } from "sytui";
import { Text } from "sytui/ui";

await runApp({
  source: staticSource(<Text text="hello from SyTUI" />),
});
```

Save this as `src/main.tsx` in the app created by the checkout install step.
The two imports are the application boundary: `sytui` owns the lifecycle and
`sytui/ui` supplies catalogue components. The JSX directive selects SyTUI's
public JSX runtime; application code does not import an implementation package.

`runApp` owns the run and the default interrupt handling. It resolves when the
source or host closes. Keep one lifecycle owner; do not add another raw-mode,
signal, or terminal writer layer around it.

For a caller-managed lifecycle, use `createApp` and close it in `finally`:

```tsx
/** @jsxImportSource sytui */

import { createApp, staticSource } from "sytui";
import { Text } from "sytui/ui";

const app = createApp({
  source: staticSource(<Text text="caller-owned lifecycle" />),
});

try {
  await app.run();
} finally {
  await app.close();
}
```

Use `createApp` when the surrounding program owns shutdown or needs to call
`start`, `step`, `invalidate`, or `whenIdle`. The next page keeps this same
public boundary and adds state plus a command.

The [Reference](../reference/index.md) page links to the current public API
and support boundaries.
