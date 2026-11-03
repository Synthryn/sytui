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

The generated app contains `src/app.tsx`, `src/main.tsx`, a strict
`tsconfig.json`, and a caller-owned `runApp` entrypoint. Its inline semantic
theme is extended with `withUIThemeGlyphs`, and its filled `AppShell` includes
overview/activity tabs, responsive split cards, and the compact public
`Composer`. The add-task action uses one command for keyboard and pointer
routes; the Composer input uses the public `createInputRef` API, so application
sources do not import `@sytui/*` packages or author numeric scene IDs or manual
controller subscriptions. The generated `runApp` call discovers the attached
input automatically. The generated test queries roles and names, exercises
keyboard tab/submit/Escape and pointer tab/submit routes at 120x24, 80x24,
40x18, and 20x18, and covers the empty-task error without duplicating facade
attachment bookkeeping or hard-coding scene coordinates. At 20 columns, its
compact hint stays bounded while retaining left/right tab discoverability.
Because SyTUI is private, install the local package archives in an offline
consumer rather than running a normal registry install:

```sh
export PACK_DIR="$(mktemp -d)"
for package in \
  sytui-spec sytui-core sytui-controllers sytui-extension-sdk \
  sytui-extension-host sytui-host-node sytui-jsx \
  sytui-ui sytui-react sytui-testing sytui; do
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

The smallest useful app keeps state and commands in ordinary TypeScript while
the facade owns rendering, focus, and terminal cleanup. This example has a
responsive shell, a real action, semantic status, and a data surface without
numeric scene IDs or manual subscriptions:

```tsx
import { createApp, createAppSource, type UIActionContext } from "sytui";
import { AppShell, Button, DataGrid, Panel, Stack, StatusBar, Text } from "sytui/ui";

interface State {
  readonly runs: number;
  readonly status: string;
}

const source = createAppSource<State>({
  initialState: { runs: 0, status: "ready" },
  render: (state, context) => {
    const columns = context?.viewport.columns ?? 80;
    return (
      <AppShell
        className="col gap-1 bg-surface"
        columns={columns}
        label="build dashboard"
        navbar={<Text className="fg-accent bold" text="sytui dashboard" />}
        statusBar={
          <StatusBar
            items={[{ id: "status", label: "status", value: state.status, tone: "success" }]}
          />
        }
      >
        <Stack className="col gap-1" direction="column">
          <Panel className="col gap-1 p-1 border-border" label="overview">
            <Text text={`runs: ${state.runs}`} />
            <Button commandId="build.run" label="run build">
              run build
            </Button>
          </Panel>
          <DataGrid
            label="recent jobs"
            viewportColumns={columns}
            navigation={false}
            columns={[
              { id: "job", label: "job" },
              { id: "state", label: "state" },
            ]}
            rows={[{ id: "build", cells: ["build", state.status] }]}
          />
        </Stack>
      </AppShell>
    );
  },
});

const actions = {
  "build.run": (_context: UIActionContext): void => {
    source.updateState((state) => ({ runs: state.runs + 1, status: "completed" }));
  },
};

const app = createApp({ source, actions });
try {
  await app.run();
} finally {
  await app.close();
}
```

Use `runApp({ source, actions })` when the application does not need to own
the lifecycle. The generated starter is the next step up: it adds a semantic
theme, compact Composer, tabs, responsive split cards, resize coverage,
keyboard/pointer parity, Escape cancellation, an actionable empty-state error,
and a deterministic `@sytui/testing` test while keeping application imports on
the same two public entry points.

## Smallest app

For native JSX, the public facade and UI catalogue are enough for a minimal
application. Set `jsx: "react-jsx"` and `jsxImportSource: "sytui"` in the consumer's
`tsconfig.json`; TypeScript selects the facade runtime without internal imports.
React authoring instead uses `jsxImportSource: "@sytui/react"` with the same
native host; follow the [React SDK guide](../../sytui-react/README.md).

```tsx
import { runApp, staticSource } from "sytui";
import { Text } from "sytui/ui";

await runApp({
  source: staticSource(<Text text="hello from SyTUI" />),
});
```

`runApp` owns the high-level run and installs the default interrupt handling.
Interrupt options, when needed, are nested under `advanced.interrupts` so the
ordinary application contract remains semantic.
Use `createApp` when the caller owns the surrounding lifecycle:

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

For a stateful view, `createAppSource` supplies a small synchronous state
store. State and rendering stay in application code:

```tsx
import { createApp, createAppSource } from "sytui";
import { Button, Stack, Text } from "sytui/ui";

interface State {
  readonly count: number;
}

const source = createAppSource<State>({
  initialState: { count: 0 },
  render: (state) => (
    <Stack direction="column">
      <Text text={`count: ${state.count}`} />
      <Button commandId="increment">increment</Button>
    </Stack>
  ),
});

const app = createApp({ source });
try {
  await app.run();
} finally {
  await app.close();
}
```

The example renders a button but does not bind an action. Add an `actions`
map or an explicit UI binding when the application has an input flow. Do not
add a second terminal renderer or terminal lifecycle around the app.

## Style a screen with utilities

SyTUI supports a small Tailwind-like `className` vocabulary for terminal
components. These classes are compiled into terminal cells and layout; they
do not load Tailwind, parse CSS, or create a browser-style cascade.

```tsx
import { cx } from "sytui";
import { Panel, Stack, Text } from "sytui/ui";

export function StatusPanel() {
  return (
    <Panel className={cx("col gap-1 p-2 bg-surface border-border")} label="status">
      <Text className="fg-accent bold" text="ready" />
      <Stack className="row gap-1" direction="row">
        <Text className="fg-muted" text="connected" />
      </Stack>
    </Panel>
  );
}
```

Common utilities are `row`, `col`, `grow`, `gap-N`, directional padding such
as `p-N`, `px-N`, `py-N`, `pt-N`, `pr-N`, `pb-N`, `pl-N`, `pbs-N`, and `pbe-N`,
`w-N`, `h-N`, `w-full`, `h-full`, `min-w-N`, `min-h-N`, `overflow-clip`,
`overflow-hidden`, `overflow-scroll`, `overflow-visible`, `opacity-N`,
`rounded`, `rounded-N`, named `rounded-sm` through `rounded-full`, `fg-TOKEN`,
`bg-TOKEN`, `border-TOKEN`, `bold`, `dim`, `inverse`, `italic`, `underline`,
`font-bold`, `text-left`, `text-center`, `text-right`, `text-start`, `text-end`,
`truncate`, and `disabled`. Alignment utilities include `justify-*` and
`items-*`. Variants include state
prefixes such as `focus:`, `focus-within:`, `selected:`, and `active:`,
capability prefixes such as `mono:`, `ansi256:`, `truecolor:`, `mouse:`, and
`reduced-motion:`, and named conditions such as `@compact:`. Add a named
condition to `style.conditions` when the component should evaluate one:

```tsx
import { cx } from "sytui";

<Panel
  className={cx("col gap-1 p-2", "@compact:p-1", "focus-within:border-accent")}
  style={{ conditions: ["compact"] }}
  label="responsive panel"
>
  <Text className="fg-text" text="content" />
</Panel>;
```

`className` and `style.utilities` use the same bounded compiler. If both are
provided, `className` is applied first. Unknown utilities are reported as
input errors instead of being ignored.

## Next steps

- Migrating an existing app? Follow the [migration guide](./migration-guide.md)
  for first-party TSX mappings, runtime cells, and unsupported-cell remedies.
- Read [the public API guide](./api.md) for lifecycle, source, and component
  usage.
- Read the package [support matrix](../STABILITY.md) before relying on a
  terminal route or sharing the package outside the checkout.
- Keep the generated starter private; it is an extraction aid, not an install
  script or release artifact.
