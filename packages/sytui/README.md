# sytui

The private SyTUI entry point for TypeScript and React 19 applications. `run`
owns one React root and connects it to the canonical native host and renderer;
React does not implement a second terminal renderer. SyTUI renders through a
Rust engine that prefers Kitty graphics and falls back to terminal cells with
the same layout.

Set the compiler options in the consumer's `tsconfig.json`:

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "sytui"
  }
}
```

```tsx
import { run } from "sytui";

await run(<span>hello</span>).waitUntilExit();
```

The intrinsic elements are HTML tags (`div`, `span`, `p`, `button`, `input`, ...;
see [HTML elements](./docs/api.md)); every other element is a component
exported from `sytui`. Install the matching React 19
dependencies from the private bundle.

## Tailwind styling

`className` takes Tailwind v4 utilities. The official Tailwind compiler turns
the classes into small style programs that the Rust engine evaluates, so
variants (`hover:`, `focus-visible:`, `data-[state]:`, `dark:`, `motion-reduce:`,
breakpoints measured in terminal cells) resolve in the engine, not in
JavaScript. There is no DOM and no browser stylesheet cascade. A class with no
terminal meaning is dropped with a diagnostic; `strictUtilities: true` turns it
into an error.

```tsx
import { Button, cx, run } from "sytui";

function Card({ busy }: { readonly busy: boolean }) {
  return (
    <div className="flex flex-col gap-1 p-2 bg-muted border border-border">
      <span className="font-bold text-primary">deploy</span>
      <span className={cx("text-muted-foreground", busy && "underline")}>
        {busy ? "running" : "idle"}
      </span>
      <Button className="px-2 bg-primary text-primary-foreground data-[hovered]:underline">
        start
      </Button>
    </div>
  );
}

await run(<Card busy={false} />).waitUntilExit();
```

Colors are semantic tokens (`bg-muted`, `text-primary`, `border-border`,
`text-destructive`). `componentThemeCss` returns a dark `@theme` default;
extend it with your own entries and pass it as `tailwind.theme`, or switch
tokens at runtime with `ThemeProvider`:

```tsx
import { componentThemeCss, run } from "sytui";

const theme = `${componentThemeCss({ "--color-primary": "#56d6c9" })}
@theme {
  --color-success: #57d88a;
}`;

await run(<span className="text-success">ready</span>, { tailwind: { theme } }).waitUntilExit();
```

See the [public API guide](./docs/api.md) for the theme contract and the
[migration guide](./docs/migration-guide.md#tailwind-v4-migration) for mapping
existing styles.

## Components

`sytui` exports React Aria-shaped components: `Button`, `ToggleButton`,
`TextField`, `Select`, `ComboBox`, `Menu`, `Dialog`, `Popover`, `Tabs`, `Table`,
`Tree`, `Calendar`, `DatePicker`, `Image`, `Chart` and more. They are unstyled;
style every part with `className`, with state exposed as `data-*` attributes
and render props. The [product guide](./docs/product-guide.md) lists them by
group; the showcase (`npm run showcase`) documents each with props, keyboard map
and accessibility notes.

## Lifecycle

`run(element, options)` accepts theme tokens (`tailwind`), a keymap, actions,
interaction observers, every `defineConfig` setting and advanced host options,
and returns a handle `{ exit(), waitUntilExit(), rerender(element) }`. It
installs process interrupt handlers, restores the terminal on a signal or fatal
failure, and consumes raw Ctrl-C before application handlers. A component
leaves through `useApp().exit()` from `sytui`; exiting unmounts React
and cleans effects, subscriptions and owned action registrations.

```tsx
import { Button, run, useApp } from "sytui";

function Quit() {
  const app = useApp();
  return <Button onPress={() => app.exit()}>quit</Button>;
}

await run(<Quit />).waitUntilExit();
```

For a five-minute dashboard, see [`docs/quickstart.md`](./docs/quickstart.md);
the generated starter adds a theme, tabs, a text field, responsive split cards,
resize coverage at 120/80/40/20 columns and a packed deterministic test. For an
existing terminal application, follow the
[`docs/migration-guide.md`](./docs/migration-guide.md); it also documents
Node/Bun and native artifact cells. The
[API guide](./docs/api.md) documents the full facade.

See [the support and handoff matrix](./STABILITY.md) before choosing a package,
terminal route or integration boundary. The matrix is explicit about what is
supported for controlled use versus what is not yet a release promise.

The package root exports `run`, `RunOptions`, `SytuiHandle`, the components,
`ThemeProvider`, `cx`, `defineConfig` and the keymap helpers. Low-level
terminal assembly stays private to the facade. After building, run
`node --test test/public-import.test.mjs` to verify the compiled root import.

Takeover integrations can use `createSytuiExternalEditorAdapter` and
`runSytuiTransaction` for typed application-owned editor and rollback receipts.
These bridges are inert until the caller invokes them: SyTUI does not read
application secrets, open application paths, use the network, or install signal
handlers for them. Invalid or stale data fails closed. See the [adapter
contracts](./docs/api.md#application-takeover-adapters) for the handoff rules.

`npm run pack:check` builds the local runtime closure, installs its tarballs in
a fresh offline consumer, and verifies that the public imports resolve from
that consumer instead of workspace links or repository `dist`. The package
test command runs the compiled import check after the source suite.

## Testing

`sytui/testing` mounts a React tree on the same direct path `run` uses, on a real
native session behind scripted terminal streams. Import it from test files only.

```tsx
import assert from "node:assert/strict";
import { useState } from "react";
import { Button } from "sytui";
import { render } from "sytui/testing";

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <div className="flex flex-col">
      <span>{`count ${count}`}</span>
      <Button onPress={() => setCount((value) => value + 1)}>Increment</Button>
    </div>
  );
}

const { user, getByRole, getByText, frame, unmount } = await render(<Counter />, {
  columns: 80,
  rows: 24,
});
try {
  await user.press(getByRole("button", { name: "Increment" }));
  assert.ok(getByText("count 1"));
  assert.match(frame(), /count 1/u);
  await user.keyboard("{Enter}");
} finally {
  await unmount();
}
```

`render(element, { columns, rows, theme, tailwind, strictUtilities })` resolves
once the first frame is settled and returns `user`, `screen`, the `getBy*`,
`queryBy*` and `findBy*` queries (text and role over the live frame and
accessibility snapshot), `rerender`, `unmount` and `frame()` (the visible text
rows). Queries return handles that `user` accepts as targets. `user` offers
`press`, `type`, `keyboard("{Enter}")`, `pointer`, `hover`, `scroll`,
`advanceTime` and `resize`; each resolves after the frame has settled.

## Starter application

While the package set is private, the facade includes an extraction-ready
starter generator. It writes a small TSX application (one React component with
a `run` entry point); it never installs dependencies or overwrites a non-empty
directory:

```sh
sytui starter ./my-terminal-app
```

The generated project contains a strict `tsconfig.json`, `src/app.tsx` and
`src/main.tsx`, a `sytui.config.ts`, and a test. The app is built from `sytui`
components: an inline `componentThemeCss` theme passed to `run` as
`tailwind.theme`, overview/activity `Tabs`, a `TextField` with a `TextArea`,
`Button`s, and responsive split cards laid out with Tailwind classes. Its
sources import only `react` and `sytui`. The companion test finds controls by
accessible role and name and drives them with the `user` of `sytui/testing`.
Generated tests run with `npm test` under Node or `npm run test:bun` under Bun,
including a native-backed start/run and EOF smoke. The generated README
contains the exact offline packed-package runbook for this private incubation
channel; it does not suggest a registry install. Embedders can use the same
deterministic generator via `sytui/starter`:

```ts
import { generateSytuiStarter } from "sytui/starter";

generateSytuiStarter({ directory: "./my-terminal-app", name: "my-terminal-app" });
```

Destination paths containing parent-directory segments are rejected. The
starter is an incubation aid, not a release or install script. Its generated
install command uses `npm pack` archives from this checkout with
`--offline --ignore-scripts`; it does not publish packages or run install
hooks.

SyTUI alpha builds are on the private Forgejo registry (see
[`docs/quickstart.md`](./docs/quickstart.md): `.npmrc` scope line and
`npm i sytui`);
source stays private at `0.0.0`. From this checkout, build and verify
the public facade with:

```sh
npm --prefix packages/sytui run build
npm --prefix packages/sytui run pack:check
```

The packed-consumer check is the install proof; do not depend on workspace
links or repository `dist` files when validating an application.

## Profiling

`SYTUI_PROFILE=1` (or `run(app, { profile: true })`, or `profile: { budgetMs, overlayKey, file }`)
turns on developer profiling; `SYTUI_PROFILE=file=<path>` also picks the output file (default: the
`SYTUI_LOG` file, else `sytui-<pid>.jsonl` in `$XDG_STATE_HOME/sytui`, or `~/Library/Logs/sytui` on
macOS and `~/.local/state/sytui` elsewhere). Off, nothing is installed: no React `Profiler`,
no timer, no log line.

- `sytui.profile.frame` (one JSONL record per frame): `trigger` (`key`/`pointer`/`resize`/`state`),
  `total_ms` (input to applied native commit), `js_ms`, `render_ms`, `react_render_ms`,
  `react_commits`, `components` (top by self ms: `name`, `renders`, `self_ms`; self times need a
  development React build), `ops`, `nodes`, `encoded_bytes` and `native` (the completion-receipt
  stages: apply, style, layout, composition, damage, output, receipt, scheduling). `output_bytes`
  is `null` until the native receipt reports it.
- `sytui.profile.slow` (warn) when a frame exceeds `budgetMs` (default 16), naming its top
  components and op counts.
- On exit, after the terminal is restored, `sytui.profile.summary` (p50/p95/max frame ms, slowest
  components, idle CPU %) goes to the log and stderr.
- `f12` (`overlayKey`, any chord such as `ctrl+shift+p`) toggles a corner box with the last frame, p95 and FPS. The key is
  consumed; the box refreshes on a 250 ms timer that runs only while it is shown.
