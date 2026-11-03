# sytui

The private SyTUI convenience entry point for TypeScript and React 19
applications. `createReactApp` owns one React root and connects its semantic
tree to the canonical `@sytui/host-node` lifecycle and renderer; React does not
implement a second terminal renderer.

Use catalogue bindings from `@sytui/react`. Existing native integrations can
continue using `sytui/ui` and source helpers, or embed a native source through
`NativeSource` while retaining its disposal ownership.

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
import { createReactApp } from "sytui";
import { Text } from "@sytui/react";

const app = createReactApp({ element: <Text text="hello" /> });
try {
  await app.run();
} finally {
  await app.close();
}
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

The native-tree snippets below use `jsxImportSource: "sytui"` and `sytui/ui`;
do not compile them with the React JSX runtime. New application trees instead
use `@sytui/react` bindings with the React configuration above.

```tsx
import { cx } from "sytui";
import { Panel, Stack, Text } from "sytui/ui";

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

Pass it to `createReactApp({ element, theme })`. `fg-brand`, `bg-surface`, and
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

For existing native-source integrations,
`createAppSource({ initialState, render })` provides a synchronous store. Call
`source.setState(next)` to replace the snapshot or `source.updateState(updater)`
to derive one. `createApp`/`runApp` consume this `AppSource` without exposing a
terminal writer. New React screens use React state and effects instead.

The package remains private while the public contracts develop.
`createReactApp` accepts theme, keymap, actions, interaction, and advanced host
options; callers own process signals and close the app in `finally`. Closing
unmounts React and cleans effects, subscriptions, and owned action leases.
The existing `runApp` source runner instead installs process interrupt handlers
and consumes raw Ctrl-C before application handlers.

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
accessibility, and extensions.

The following is an existing native-source lifecycle, not the new-app entry:

```tsx
import { createApp, createAppSource } from "sytui";
import { Text } from "sytui/ui";

const source = createAppSource({
  initialState: { message: "hello" },
  render: (state) => <Text>{state.message}</Text>,
});

const app = createApp({ source });
try {
  await app.run();
} finally {
  await app.close();
}
```

The source remains caller-owned; the facade calls its `dispose` hook once when
the application lifecycle closes.

`SytuiApp.interaction` is the typed programmatic keyboard, mouse, text, paste,
focus, and resize surface. `SytuiApp.styleEnvironment` reports the same
terminal-derived style constraints used by the renderer; terminal host
assembly remains private to the facade.

The `sytui/ui` catalogue includes layout, input, navigation, feedback, and
rich-content surfaces such as `Markdown`, `CodeBlock`, `Transcript`, and
`VirtualizedList`. The root facade also exports the theme helpers
`defineTheme`, `createThemeProvider`, `token`, and `glyph`.

The package root exports `createReactApp` and `ReactAppOptions` for applications.
Existing source and lower-level host entrypoints remain for controlled
integrations. Low-level terminal assembly stays private to the facade. After
building, run
`node --test test/public-import.test.mjs` to verify the compiled root import.

Takeover integrations can use `createSytuiAuthAdapter`,
`createSytuiSettingsSource`, `createSytuiSettingsForm`,
`createSytuiExtensionAdapter`,
`createSytuiExternalEditorAdapter`, and `runSytuiTransaction` for typed
application-owned auth, settings, extension lifecycle, editor, and rollback
receipts. Load a verified extension artifact with
`loadComponentRunnerHandle`, check its typed result, then pass the resulting
opaque handle to the extension adapter; the host runs the exact bytes in its
worker and does not accept a caller-supplied runner closure. Production
policies bind that artifact through the typed `trustedArtifact` policy field.
Production admission requires a
fail-closed OS/process boundary and Node permission checks on a supported
POSIX runtime; unsupported platforms and runtimes are refused before artifact
evaluation. Artifact code has no Node built-in imports or filesystem, network,
child-process, process, or environment authority. That restriction applies to
artifact code only: the SyTUI host itself opens private runtime paths and
spawns the isolated worker that executes it; those host operations are not
authority granted to artifact code. This is a defence-in-depth trust boundary,
not a formally verified sandbox. The extension bridge admits a
caller-owned manifest through the supervised host, checks its compatibility
range and required capabilities, and keeps lifecycle and protocol failures
redacted. These bridges are inert until the caller invokes them: SyTUI does not
read application secrets, open application paths, use the network, or install
signal handlers for them. Invalid or stale data fails closed. See the [adapter
contracts](./docs/api.md#application-takeover-adapters) for the handoff rules.

`npm run pack:check` builds the local runtime closure, installs its tarballs in
a fresh offline consumer, and verifies that the public imports resolve from
that consumer instead of workspace links or repository `dist`. The package
test command runs the compiled import check after the source suite.

## Starter application

While the package set is private, the facade includes an extraction-ready
starter generator. It writes a small TSX application with a `createReactApp`
entry point and a native source embedded through `NativeSource`; it never
installs dependencies or overwrites a non-empty directory:

```sh
sytui starter ./my-terminal-app
```

The generated project contains a strict `tsconfig.json`, a responsive
`AppShell` with filled navbar/content/status regions, an inline semantic theme
extended with `withUIThemeGlyphs`, and a caller-owned `createReactApp` lifecycle.
The generated entry imports React and `@sytui/react`; its native source module
uses `sytui/ui` and native JSX. Its starter add-task action dispatches through
one shared keyboard/pointer command on the compact `Composer`, whose controlled
input uses the public `createInputRef` API. No numeric scene ID or manual input
binding is needed at the app entry point.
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

SyTUI is not published to a registry yet. From this checkout, build and verify
the public facade with:

```sh
npm --prefix packages/sytui run build
npm --prefix packages/sytui run pack:check
```

The packed-consumer check is the install proof; do not depend on workspace
links or repository `dist` files when validating an application.
