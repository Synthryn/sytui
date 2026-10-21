# Build your first app

## Project JSX configuration

This tutorial uses native sytui JSX. Set your app's `tsconfig.json` to use the
automatic JSX runtime with `sytui` as its import source. React is also supported:
use `jsxImportSource: "@sytui/react"` and the
[React SDK setup](https://git.jarodschupp.com/Synthryn/sytui/src/branch/dev/packages/sytui-react/README.md) instead.

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "sytui"
  }
}
```

If your build tool does not read `tsconfig.json`, configure the same automatic
runtime and import source there. This project-level setting means TSX files do
not need file-level `@jsxImportSource` directives.

```tsx
import { runApp, staticSource } from "sytui";
import { Text } from "sytui/ui";

await runApp({
  source: staticSource(<Text text="hello from SyTUI" />),
});
```

Save this as `src/main.tsx` in the app created by the
[checkout bootstrap](index.md#install-from-this-checkout), then run `npm start`
from that app directory.
The two imports are the application boundary: `sytui` owns the lifecycle and
`sytui/ui` supplies catalogue components; application code does not import an
implementation package.

`runApp` owns the run and the default interrupt handling. It resolves when the
source or host closes. Keep one lifecycle owner; do not add another raw-mode,
signal, or terminal writer layer around it.

For a caller-managed lifecycle, use `createApp` and close it in `finally`:

```tsx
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

## Keep the terminal boundary explicit

This is a terminal-cell application, not a browser or drop-in DOM renderer.
TSX describes a semantic component tree through the public facade; the native
Rust runtime owns retained scene semantics, layout in terminal cells,
Unicode-safe text, input parsing, terminal modes, and output. Keep raw mode,
cursor sequences, and terminal writers out of components.

The host resolves route and capability evidence. `app.styleEnvironment` reports
observable style choices such as color depth, no-color, and ASCII output. Cell
output is the portable baseline; graphics and other rich output require an
explicitly admitted host capability and a bounded cell or text fallback. Do
not infer a capability from `$TERM` or a browser-like viewport. See the
[terminal model](../concepts/terminal-model.md) and
[lifecycle](../concepts/lifecycle.md) for the ownership details.

Interactive controls use semantic command IDs rather than browser event
handlers:

```tsx
import { Button } from "sytui/ui";

<Button commandId="build.run" label="Run build">
  Run
</Button>;
```

Register `build.run` once in the app's `actions` map. Keyboard and pointer
routes can then reach the same handler, which updates application state and
performs its effects. Do not add `onClick` or `onKeyDown` callbacks that write
terminal bytes or maintain a second action route.

React is optional. `@sytui/react` is a supported React 19 strict-TSX facade in
the private `0.0.0` SDK bundle: it evaluates React components, hooks, and effects,
then converts supported primitives into SyTUI elements. It does not provide a DOM, browser event model,
browser layout engine, or direct terminal writer. The native host still owns
semantic lowering, terminal rendering, input routing, and lifecycle; this
tutorial uses the public `sytui` path. React consumers select
`jsxImportSource: "@sytui/react"` and React `>=19.3.0 <20`; publication remains
unauthorized.

Next: add state and a command in [Add state and actions](stateful-dashboard.md).
