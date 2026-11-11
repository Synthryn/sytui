# sytui

The private SyTUI convenience entry point for TypeScript and React 19
applications. `run` owns one React root and connects its semantic
tree to the canonical `@sytui/host-node` lifecycle and renderer; React does not
implement a second terminal renderer.

Use catalogue bindings from `@sytui/react`; controllers and action helpers come
from `sytui/ui`.

For new React apps, set the compiler options in the consumer's `tsconfig.json`:

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "@sytui/react"
  }
}
```

Install the matching React 19 SDK dependencies from the private bundle and
follow the [React SDK guide](../sytui-react/README.md).

```tsx
import { run } from "sytui";
import { Text } from "@sytui/react";

await run(<Text text="hello" />).waitUntilExit();
```

## Tailwind-like terminal styling

UI components accept a `className` string containing SyTUI's bounded utility
vocabulary. It is inspired by Tailwind, but it is not browser Tailwind: there
is no DOM or browser stylesheet cascade. A separate bounded Tailwind/CSS
compatibility parser accepts selected theme, utility, and declaration inputs.
Utilities compile to typed native layout and paint before the scene is rendered.

Literal `className` values check one or two utility bodies and a small set of
three-body layout or paint forms. Use `cx` for other three-or-more utility
chains or dynamic values; a statically non-whitespace first value produces a
required composed class, while conditional-only compositions remain optional.

```tsx
import { Panel, Stack, Text } from "@sytui/react";
import { cx } from "sytui";

export const screen = (
  <Panel className={cx("col gap-1 p-2 bg-surface border-border")} label="status">
    <Text className="fg-accent bold" text="ready" />
    <Stack className="row gap-1" direction="row">
      <Text className="fg-muted" text="connected" />
    </Stack>
  </Panel>
);
```

The built-in utilities cover layout (`row`, `col`, `grow`, `gap-N`, directional
padding such as `p-N`, `px-N`, `py-N`, `pt-N`, `pr-N`, `pb-N`, `pl-N`, `pbs-N`,
and `pbe-N`, `w-N`, `h-N`, `w-full`, `h-full`, `min-w-N`, `min-h-N`, and
`overflow-clip`, `overflow-hidden`, `overflow-scroll`, `overflow-visible`),
alignment (`justify-start`, `justify-center`, `justify-end`, `justify-between`,
`justify-around`, `justify-evenly`, `items-start`, `items-center`, `items-end`,
`items-stretch`),
paint (`opacity-N`, `rounded`, `rounded-N`, named `rounded-sm` through
`rounded-full`, `fg-TOKEN`, `bg-TOKEN`, `border-TOKEN`),
emphasis (`bold`, `font-bold`, `dim`, `inverse`, `italic`, `underline`), text
alignment (`text-left`, `text-center`, `text-right`, `text-start`, `text-end`),
and behavior (`truncate`, `disabled`). State, capability, and named-condition variants are
available as prefixes such as `focus:`, `focus-within:`, `hover:`, `selected:`,
`active:`, `disabled:`, `ansi256:`, `mouse:`,
`reduced-motion:`, and `@compact:`. For an interactive control, combine
`mouse:hover:inverse`, `focus:underline`,
`active:inverse active:underline`, and `disabled:dim disabled:fg-muted` so
pointer hover, focus, press, and unavailable states remain distinct without
relying on color. `mouse:` gates pointer-only styling; `focus:` matches focus
from any modality and hover never implies focus. In a no-color environment,
`inverse`, `underline`, and `dim` survive while `fg-muted` lowers to the
terminal default. The corresponding condition name is supplied through
`style.conditions`.

Slider thumb drags emit a press callback even when the ancestor track exposes
an activation command. The track retains its combined activate/drag policy:
press does not invoke either command, movement starts drag, and an uncaptured
release activates the track.

`style.utilities` remains available for typed style objects. If both forms are
present, `className` utilities are applied first and `style.utilities` second.
Unknown utilities fail at the JSX boundary rather than being silently treated
as CSS.

Themes provide semantic color names and reusable utility aliases:

```ts
import { defineTheme } from "sytui";

const theme = defineTheme({
  id: "app",
  mode: "dark",
  colorDepth: "ansi256",
  tokens: { surface: "black", text: "white", brand: "cyan" },
  utilityAliases: { card: "col gap-1 p-1 bg-surface border-brand" },
  glyphs: {},
});
```

Pass it to `run(<App />, { theme })`. `fg-brand`, `bg-surface`, and
similar utilities refer to declared semantic tokens; `card` expands to its
bounded utility list. Aliases are acyclic terminal-style macros, not arbitrary
CSS or selector rules. See the [public API guide](./docs/api.md) for the full
vocabulary and theme contract.

Feedback surfaces include `Toast` for one-off content and `ToastStack` for a
bounded `ToastQueueController` with stable IDs, replacement, eviction, and
keyboard/pointer dismissal. `ToastStack` owns one system overlay and lays its
queued bodies out in normal flow so retained notices do not occlude one
another. The queue never starts hidden wall-clock timers; applications decide
when a notification expires or is dismissed.

The package remains private while the public contracts develop.
`run(element, options)` accepts theme, keymap, actions, interaction, and advanced
host options and returns a handle `{ exit(), waitUntilExit(), rerender(element) }`.
It installs process interrupt handlers, restores the terminal on a signal or
fatal failure, and consumes raw Ctrl-C before application handlers. A component
leaves through `useApp().exit()` from `@sytui/react`; there is no other close
path. Exiting unmounts React and cleans effects, subscriptions, and owned action
leases.

For a five-minute stateful dashboard using the same public contract, see
[`docs/quickstart.md`](./docs/quickstart.md). The example uses a semantic
action and a responsive `DataGrid`; the generated starter adds an inline theme,
compact Composer, overview/activity tabs, responsive split cards, resize
coverage at 120/80/40/20 columns, and a packed deterministic test.

For an existing terminal application, follow the
[`docs/migration-guide.md`](./docs/migration-guide.md). It maps former
framework adapter patterns to first-party TSX, documents Node/Bun and native
artifact cells, and includes compileable public-import examples.

See [the support and handoff matrix](./STABILITY.md) before choosing a package,
terminal route, or integration boundary. The matrix is explicit about what is
supported for controlled use versus what is not yet a release promise.

The [product guide](./docs/product-guide.md) lists the complete catalogue and
tested recipes for DataGrid, document editing, Markdown, media, diagnostics,
and accessibility.

A component that exits the application:

```tsx
import { run } from "sytui";
import { Button, useApp } from "@sytui/react";

function Quit() {
  const app = useApp();
  return <Button commandId="quit" label="quit" onAction={() => app.exit()} />;
}

await run(<Quit />).waitUntilExit();
```

The `sytui/ui` catalogue includes layout, input, navigation, feedback, and
rich-content surfaces such as `Markdown`, `CodeBlock`, `Transcript`, and
`VirtualizedList`. The root facade also exports the theme helpers
`defineTheme`, `createThemeCompiler`, `token`, and `glyph`.

The package root exports `run`, `RunOptions` and `SytuiHandle` for applications;
`run` is the only application entry point. Low-level terminal assembly stays private to the facade. After
building, run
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
import { render } from "sytui/testing";

const { user, getByRole, getByText, frame } = await render(<Counter />, {
  columns: 80,
  rows: 24,
});
await user.press(getByRole("button", { name: "Increment" }));
expect(getByText("count 1")).toBeDefined();
await user.keyboard("{Tab}{Enter}");
```

`render(element, { columns, rows, theme, strictUtilities })` resolves once the first
frame is settled and returns `user`, `screen`, the `getBy*`, `queryBy*` and `findBy*`
queries (text and role over the live frame and accessibility snapshot), `rerender`,
`unmount`, `frame()` (the visible text rows) and `legacyUsage()`. Queries return handles
that `user` accepts as targets. `user` offers `press`, `type`, `keyboard("{Enter}")`,
`pointer`, `hover` and `resize`; each resolves after the frame has settled.

## Starter application

While the package set is private, the facade includes an extraction-ready
starter generator. It writes a small TSX application: one React component with a
`run` entry point; it never
installs dependencies or overwrites a non-empty directory:

```sh
sytui starter ./my-terminal-app
```

The generated project contains a strict `tsconfig.json`, a responsive
`AppShell` with filled navbar/content/status regions, an inline semantic theme
extended with `withUIThemeGlyphs`, and a `run` entry point.
The generated component is built from `@sytui/react` and installs its handlers with
`useAction`. Its starter add-task action dispatches through one shared
keyboard/pointer command on the compact `Composer`, whose controlled input is
discovered automatically. No numeric scene ID or manual input binding is needed.
The generated application sources contain no scene-ID literals or manual
subscriptions; the companion test discovers the input by its accessible role
and drives it through the isolated `@sytui/testing` user-event API.
The root `inputBinding` and `inputBindings` options remain explicit advanced
escape hatches for integration adapters that already own scene identities.
The generated README contains the exact offline packed-package runbook for
this private incubation channel; it does not suggest a registry install.
The generated screen also demonstrates the typed `cx` composition helper and
visible loading and failure states, so strict packed consumers can start from
an honest async/error interaction pattern rather than only a happy path.
Its runtime imports resolve to the packed native facade, React bindings, and
`sytui/ui`. Generated tests run with `npm test` under Node or `npm run test:bun`
under Bun, including a native-backed start/run and EOF smoke.
Embedders can use the same deterministic generator via `sytui/starter`:

```ts
import { generateSytuiStarter } from "sytui/starter";

generateSytuiStarter({ directory: "./my-terminal-app", name: "my-terminal-app" });
```

Destination paths containing parent-directory segments are rejected. The
starter is an incubation aid, not a release or install script. Its generated
install command uses `npm pack` archives from this checkout with
`--offline --ignore-scripts`; it does not publish packages or run install
hooks.

For optional runnable local consumers, see `~/Projects/sytui-examples`; that
checkout is separate and is not a package dependency.

SyTUI alpha builds are on the private Forgejo registry (see
[`docs/getting-started.md`](../../docs/getting-started.md): `.npmrc` scope line and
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
`SYTUI_LOG` file, else `$TMPDIR/sytui-<pid>.jsonl`). Off, nothing is installed: no React `Profiler`,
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
