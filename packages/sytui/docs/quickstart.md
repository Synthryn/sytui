# SyTUI quickstart

SyTUI is a private incubation package for building terminal interfaces with
TypeScript and JSX. It is not published to a registry and is not a production
support promise yet. Use the local packed workflow below instead of asking npm
to resolve `sytui@0.0.0` from the public registry.

SyTUI requires Node `>=22.22.1 <23`. TypeScript and the Node host are the public
application path, while the host-native Rust renderer is the required runtime
engine. Native contributors should use the pinned toolchain and locked
workspace gate described below.

## Native development

From the repository root, run the native workspace checks with Cargo's normal
registry resolution:

```sh
npm run check:rust
```

The command uses `Cargo.lock` with `--locked`, so checks stay on the reviewed
dependency versions while Cargo downloads missing crates from its configured
registry. A checked-in dependency source tree is not required.

## Build from a checkout

Set `SYTUI_ROOT` to the root of this checkout. The build uses the repository's
existing development dependencies; it does not download or publish SyTUI
packages.

```sh
set -eu
export SYTUI_ROOT=/absolute/path/to/sytui
npm --prefix "$SYTUI_ROOT" run build
```

Generate a starter in a new directory. The command is available from the
freshly built facade package and never overwrites a non-empty directory.
Generation writes beside the destination first and publishes it only after
all files succeed; a failed run leaves an existing destination unchanged.

```sh
export APP_ROOT="$(mktemp -d)/hello-sytui"
node "$SYTUI_ROOT/packages/sytui/dist/cli.js" starter "$APP_ROOT"
```

The generated app contains `src/app.tsx`, `src/main.tsx`, a `sytui.config.ts`, a strict
`tsconfig.json`, and a `run` entrypoint. `app.tsx` is one React component: an
inline `componentThemeCss` theme (passed to `run` as `tailwind.theme`),
overview/activity `Tabs`, a `TextField` with a `TextArea`, `Button`s, and
responsive split cards laid out with Tailwind classes (`sm:flex-row`,
`sm:hidden`). Application sources import only `react` and `sytui`. The
generated test uses `render` and `user` from `sytui/testing`, queries roles and
names, drives keyboard and pointer routes at 120x24, 80x24, 40x18, and 20x18,
and covers the empty-task error without hard-coding scene coordinates.
Because SyTUI is private, install the local package archives in an offline
consumer rather than running a normal registry install:

```sh
export PACK_DIR="$(mktemp -d)"
for package in \
  sytui-spec sytui-core sytui-controllers sytui-host-node \
  sytui-jsx sytui-ui sytui-react sytui; do
  npm --prefix "$SYTUI_ROOT/packages/$package" run build --silent
  (cd "$SYTUI_ROOT/packages/$package" && npm pack \
    --ignore-scripts --pack-destination "$PACK_DIR" --silent
  )
done
npm --prefix "$APP_ROOT" install --offline --ignore-scripts \
  --no-audit --no-fund --package-lock=false --no-save \
  "$PACK_DIR"/sytui-*.tgz
npm --prefix "$APP_ROOT" run check
npm --prefix "$APP_ROOT" start
```

The installed facade executable is `sytui`. Use it when creating another
starter from the local installation:

```sh
npm --prefix "$APP_ROOT" exec -- sytui starter "$APP_ROOT/another-app"
```

The install command only uses the archives just created. The generated app's
TypeScript development dependencies must already be available in the checkout
or in the local npm cache; no network access is needed or attempted. Remove
`$PACK_DIR` and the temporary app when finished.

## Five minutes to a useful screen

The smallest useful app keeps state in ordinary React while `run` owns
rendering, focus, and terminal cleanup. Set `jsx: "react-jsx"` and
`jsxImportSource: "sytui"` in the consumer's `tsconfig.json`. `view` and `text`
are the layout and text elements; `className` takes Tailwind utilities.

```tsx
import { useState } from "react";
import { Button, run } from "sytui";

function Dashboard() {
  const [runs, setRuns] = useState(0);
  const status = runs === 0 ? "ready" : "completed";
  return (
    <view className="flex flex-col gap-1 p-1">
      <text className="font-bold text-primary">sytui dashboard</text>
      <view className="flex flex-col gap-1 p-1 border border-border">
        <text>{`runs: ${runs}`}</text>
        <Button
          className="px-2 bg-primary text-primary-foreground"
          onPress={() => setRuns((current) => current + 1)}
        >
          run build
        </Button>
      </view>
      <text className="text-success">{`status: ${status}`}</text>
    </view>
  );
}

await run(<Dashboard />).waitUntilExit();
```

`run` owns the process boundary. The generated starter is the next step up: it
adds a theme, tabs, a text field, responsive split cards, resize coverage,
keyboard/pointer parity, Escape cancellation, an actionable empty-state error,
and a deterministic `sytui/testing` test.

## Smallest app

```tsx
import { run } from "sytui";

await run(<text>hello from SyTUI</text>).waitUntilExit();
```

`run` installs the default interrupt handling: `SIGINT` and `SIGTERM` handlers,
terminal restoration and cleanup on a signal or fatal failure, and re-raising a
terminating signal after cleanup. Interrupt options, when needed, are nested
under `advanced.interrupts`. A component leaves the application with
`useApp().exit()` from `@sytui/react`; the handle returned by `run` offers the
same `exit()` from outside the tree:

```tsx
import { useApp } from "@sytui/react";
import { Button, run } from "sytui";

function Quit() {
  const app = useApp();
  return <Button onPress={() => app.exit()}>quit</Button>;
}

await run(<Quit />).waitUntilExit();
```

Handle input with component callbacks such as `onPress` and `onChange`. Do not
add a second terminal renderer or terminal lifecycle around the app.

## Test it

`sytui/testing` mounts the same tree on a real native session behind scripted
terminal streams. Queries read the accessible role and name; `user` drives
keyboard, pointer, resize and time.

```tsx
import assert from "node:assert/strict";
import { useState } from "react";
import { Button } from "sytui";
import { render } from "sytui/testing";

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <view className="flex flex-col">
      <text>{`count: ${count}`}</text>
      <Button onPress={() => setCount((value) => value + 1)}>increment</Button>
    </view>
  );
}

const view = await render(<Counter />, { columns: 40, rows: 10 });
try {
  await view.user.press(view.getByRole("button", { name: "increment" }));
  assert.match(view.frame(), /count: 1/u);
} finally {
  await view.unmount();
}
```

## Style a screen with utilities

`className` takes Tailwind v4 utilities. The official Tailwind compiler turns
the classes into style programs that the Rust engine evaluates, so variants
(`hover:`, `focus-visible:`, `data-[state]:`, `dark:`, `motion-reduce:`, and
breakpoints measured in cells) resolve in the engine. A class with no terminal
meaning is dropped with a diagnostic; `strictUtilities: true` turns it into an
error.

```tsx
import { cx } from "sytui";

export function StatusPanel({ connected }: { readonly connected: boolean }) {
  return (
    <view className="flex flex-col gap-1 p-2 bg-muted border border-border">
      <text className="font-bold text-primary">status</text>
      <view className="flex flex-row gap-1">
        <text className={cx("text-muted-foreground", connected && "text-success")}>
          {connected ? "connected" : "offline"}
        </text>
      </view>
    </view>
  );
}
```

Common utilities are `flex`, `flex-col`, `flex-row`, `flex-1`, `gap-N`, `p-N`,
`px-N`, `py-N`, `w-N`, `h-N`, `w-full`, `h-full`, `min-h-0`, `overflow-y-auto`,
`border`, `border-TOKEN`, `bg-TOKEN`, `text-TOKEN`, `font-bold`, `underline`,
`hidden`, `block`, and breakpoint prefixes such as `sm:`. Colors come from the
theme: add your own `@theme` entries with the `tailwind` option of `run`, or
switch them at runtime with `ThemeProvider`.

## Next steps

- Migrating an existing app? Follow the [migration guide](./migration-guide.md)
  for first-party TSX mappings, runtime cells, and unsupported-cell remedies.
- Read [the public API guide](./api.md) for lifecycle, source, and component
  usage.
- Read the package [support matrix](../STABILITY.md) before relying on a
  terminal route or sharing the package outside the checkout.
- Keep the generated starter private; it is an extraction aid, not an install
  script or release artifact.

## Packaging layout

Published packages ship `dist/*.bundle.js` entries plus a few shared `dist/chunk-*.js` files
(built by `packages/sytui/scripts/bundle-package.mjs` after `tsc`); `@sytui/*`, react, tailwindcss
and postcss stay external, and the native addon stays a runtime file. The `sytui` entries enable
the V8 compile cache before loading their bundle body.
