# SyTUI quickstart

SyTUI makes terminal applications look and behave like modern web applications:
you write React components styled with Tailwind classes, and a Rust engine
renders them, preferring Kitty graphics and falling back to terminal cells.

The showcase is the component documentation (see
[Run the showcase](#run-the-showcase)). This page covers install, a first app,
and tests. Every package is a private `0.0.0` incubation alpha; nothing is on the
public npm registry and this is not a production support promise yet.

## Requirements

- Node.js `>=22.22.1 <23` and npm (Node 22 reaches end of life in 2027; the supported line will move)
- A terminal. Kitty graphics terminals (such as Kitty and Ghostty) get the
  graphical route; any other terminal gets the cell route with the same layout.

### tmux

Behind tmux SyTUI stays on the cell route, because tmux re-renders the screen and does not
forward Kitty graphics by default. To opt in, when the outer terminal supports Kitty graphics
(Kitty, Ghostty, WezTerm), enable passthrough in `~/.tmux.conf` and declare the route:

```tmux
set -g allow-passthrough on
set -as terminal-features ",xterm-kitty:RGB:usstyle"
```

The `usstyle` feature matters: the placeholder cells carry the placement in their underline
colour, and tmux drops that colour without it, which leaves black cells where images belong.
Replace `xterm-kitty` with the outer terminal's `TERM` if it differs.

<!-- docs-example: skip -->

```ts
run(<App />, { renderer: "kitty" }); // or SYTUI_GRAPHICS=kitty / SYTUI_RENDERER=kitty
```

The opt-in skips the capability probes (tmux forwards passthrough one way, so no reply can
come back) and draws images with Kitty Unicode placeholders wrapped in tmux passthrough. If the
outer terminal does not support Kitty graphics, leave it off. Mosh and Zellij always use cells.

## Install

SyTUI stays private on Forgejo for now: there is no public registry, no npmjs
package and no rename planned until it is released publicly. Alpha builds are on
the private Forgejo npm registry of the `Synthryn`
organisation (`https://git.jarodschupp.com/api/packages/Synthryn/npm/`). Create an
access token with `read:package` and add to the project's `.npmrc`:

```ini
@sytui:registry=https://git.jarodschupp.com/api/packages/Synthryn/npm/
//git.jarodschupp.com/api/packages/Synthryn/npm/:_authToken=${FORGEJO_NPM_TOKEN}
```

The `@sytui` line routes the native platform packages (`@sytui/native-<cell>`). The
main package is the unscoped `sytui`, which npm cannot route per name, and the
registry does not proxy npmjs, so fetch the tarball from the registry and install it
as a file; its other dependencies and `react` still come from npmjs. npm, pnpm and Bun
all read the `.npmrc` above; `npm pack` only downloads the tarball, so use it with any manager:

```sh
export FORGEJO_NPM_TOKEN=...   # never commit it
TARBALL="./$(npm pack sytui@alpha --registry=https://git.jarodschupp.com/api/packages/Synthryn/npm/ --silent)"
npm i react "$TARBALL"          # npm
pnpm add react "$TARBALL"       # pnpm
bun add react "$TARBALL"        # Bun
```

The registry packages carry the native addon for Linux x64 glibc only, so on that
platform you need no Rust compiler. On any other platform (for example macOS
arm64) the addon has to be built from a checkout, which needs the Rust toolchain
pinned in `rust-toolchain.toml`:

```sh
pnpm install --frozen-lockfile
pnpm run bootstrap ./hello-sytui
```

The bootstrap builds the checkout, packs the local packages, creates a starter
app in the new directory, and installs the archives offline. Use
`pnpm run bootstrap ./my-terminal-app` for another destination. It refuses to
overwrite a non-empty directory. The starter has a theme, tabs, a text field,
responsive split cards and a `sytui/testing` test; its sources import only
`react` and `sytui`. To generate one from an installed package, run
`npx sytui starter ./another-app` (`pnpm exec sytui` and `bunx sytui` work the same).

## A first app

Set the JSX runtime in `tsconfig.json`:

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "sytui",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true
  }
}
```

`src/main.tsx`:

```tsx
import { useState } from "react";
import { Button, run } from "sytui";

function App() {
  const [count, setCount] = useState(0);
  return (
    <div className="flex flex-col gap-1 p-1">
      <span className="font-bold text-primary">Counter</span>
      <span>{`count: ${count}`}</span>
      <Button
        className="px-2 bg-muted text-foreground data-[hovered]:bg-border data-[focus-visible]:underline"
        onPress={() => setCount((value) => value + 1)}
      >
        Add one
      </Button>
    </div>
  );
}

await run(<App />).waitUntilExit();
```

`run` starts the app, owns the terminal (raw mode, signals, restore on exit),
and returns a handle. Leave with `handle.exit()` or `useApp().exit()` from
`sytui`. Ctrl+C follows the default interrupt policy.

## Styling

`className` takes Tailwind v4 utilities. The official Tailwind compiler turns
the classes into small style programs that the Rust engine evaluates, so
variants (`hover:`, `focus-visible:`, `data-[state]:`, `dark:`, `motion-reduce:`,
breakpoints measured in cells) resolve in the engine, not in JavaScript.
Classes with no terminal meaning are dropped with a diagnostic;
`strictUtilities: true` turns them into errors. Add your own `@theme` entries
and `@custom-variant` rules with the `tailwind` option of `run`. `ThemeProvider`
switches theme variables (the showcase uses `bg-background`, `text-primary` and
other semantic tokens for dark and light).

As in a browser, `flex-col` and `gap-*` only act on a flex or grid container: write
`flex flex-col gap-1`. With `SYTUI_LOG=warn` a class that does nothing is logged as
`SYTUI_STYLE_NO_EFFECT`.

Terminal emphasis has two SyTUI utilities Tailwind lacks: `inverse` swaps foreground and
background (reverse video; the Kitty route fills the text's cells) and `dim` fades the text. They
combine (`inverse dim`), inherit like `font-bold` and `italic`, and take variants such as
`data-[selected]:inverse`.

In development (`NODE_ENV` is not `production`) a class Tailwind compiles to nothing, other than
the `group` and `peer` markers, is logged once per element and token as `SYTUI_STYLE_UNKNOWN_CLASS`
(visible with `SYTUI_LOG=warn`), naming the token and the element. Production neither warns nor
throws for it. A class a route cannot honour (`float-right`, `blur-sm`, `text-[5vw]`) is logged the
same way with a `SYTUI_LIMIT_*` id and its cause; [Limitations](limitations.md)
explains each id.

[Tailwind support](tailwind-support.md) lists, utility by utility and for each route (cells
and Kitty pixels), what works, what has no effect and what is rejected.

## Components

`sytui` exports React Aria-shaped components: Button, ToggleButton, TextField,
Select, ComboBox, Menu, Dialog, Popover, Tabs, Table, Tree, Calendar,
DatePicker and more. They are unstyled; style every part with `className`, with
state exposed as `data-*` attributes and render props. Every component is
documented on its showcase page with props, keyboard map, accessibility notes
and a demo.

## Develop with `sytui dev`

```sh
npx sytui dev src/main.tsx [--watch ../shared] [-- <app arguments>]
```

`sytui dev` runs the entry under Node with `--enable-source-maps`, watches the
entry's directory (plus any `--watch` path) and restarts the app on every
change. The old process gets `SIGTERM`, so `run()` restores the terminal before
the new one starts. Ctrl+C ends the session; so does the app exiting cleanly.
A crash or a failed build keeps the watcher alive until the next edit.

`.ts`, `.tsx` and `.jsx` entries are bundled with `esbuild` (automatic JSX,
`sytui` as the import source, packages external, linked source maps) into
`.sytui-dev/` beside the entry, so stack traces point at your source lines.
`esbuild` is resolved from your project and is not a dependency of `sytui`;
install it (`npm i -D esbuild`) to use TypeScript or JSX entries. Plain `.js` and
`.mjs` entries run as they are.

`SYTUI_DEVTOOLS=1 npx sytui dev src/main.tsx` connects the app to a running
React DevTools standalone UI when `react-devtools-core` is installed
(`npm i -D react-devtools-core`); without it a notice is printed and the app
starts normally. The app sees `SYTUI_DEV=1`.

## Run the showcase

The showcase is a SyTUI app that documents every component with live demos and
copyable source. From a checkout:

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm run showcase
```

In the app, the filter field has focus at start: type a name (or its CamelCase
initials, `tg` for ToggleButtonGroup) and press Enter. `pnpm run showcase:fresh`
rebuilds everything first.

To open a page directly, name it, with a theme and a route if you like:

```sh
pnpm run showcase DatePicker --light --cell
```

## Run in production

Run released apps with `NODE_ENV=production` so React uses its production
build and skips development-only checks. The benchmark
harness (`pnpm run bench:pty`, `pnpm run check:perf`) already does.

## Test your app

`sytui/testing` mounts your tree on a real native session behind scripted
terminal streams. Queries read the accessible role and name; a user object
drives keyboard, pointer, resize and time.

```tsx
import assert from "node:assert/strict";
import test from "node:test";
import { render } from "sytui/testing";
import { App } from "./app.tsx";

test("counts presses", async () => {
  const view = await render(<App />, { columns: 40, rows: 10 });
  try {
    await view.user.press(view.getByRole("button", { name: "Add one" }));
    assert.match(view.frame(), /count: 1/u);
    await view.user.keyboard("{Enter}");
    assert.match(view.frame(), /count: 2/u);
    await view.user.resize(20, 10);
  } finally {
    await view.unmount();
  }
});
```

Motion runs on the native clock, which only moves when you call
`user.advanceTime(ms)`, so transition and animation tests are deterministic.

## Next steps

- Migrating an existing app? Follow the [migration guide](guides/migration-guide.md).
- Read [the public API guide](guides/api.md) for lifecycle, source, and component usage.
- Read the [support matrix](reference/stability.md) before relying on a terminal route.
- To change SyTUI itself, see [development](development.md) and
  [architecture](architecture.md).

## Packaging layout

Published packages ship `dist/*.bundle.js` entries plus a few shared `dist/chunk-*.js` files
(built by `packages/sytui/scripts/bundle-package.mjs` after `tsc`); `@sytui/*`, react and tailwindcss
stay external, postcss (a stateless parser with three small dependencies) is inlined because forty
loose CommonJS files load slower than one cached chunk, and the native addon stays a runtime file. The `sytui` entries enable
the V8 compile cache before loading their bundle body.
