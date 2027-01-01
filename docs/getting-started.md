# SyTUI quickstart

SyTUI makes terminal applications look and behave like modern web applications:
you write React components styled with Tailwind classes, and a Rust engine
renders them, preferring Kitty graphics and falling back to terminal cells.

This page covers install, a first app and tests; every component has its own page under
[Components](https://synthryn.com/sytui/docs/components/). SyTUI is alpha: the `0.x` API can change between releases.

## Requirements

- Node.js 22.22.1+ (22.x), 24.15+ (24.x) or 26
- React 19.3 or newer (below 20)
- macOS or Linux with glibc 2.28 or newer, the same floor as Node (arm64 or x64), Linux with musl
  such as Alpine (x64), or Windows (x64). On an older Linux the app fails to load the native module.
- A terminal. Kitty graphics terminals (such as Kitty and Ghostty) get the
  graphical route; any other terminal gets the cell route with the same layout.

### tmux

Behind tmux SyTUI stays on the cell route, because tmux re-renders the screen and does not
forward Kitty graphics by default. To opt in, when the outer terminal supports Kitty graphics
(Kitty or Ghostty), enable passthrough in `~/.tmux.conf` and declare the route:

```sh
set -g allow-passthrough all
set -as terminal-features ",xterm-kitty:RGB:usstyle"
```

With `on` instead of `all`, tmux drops the images an app sends while another window is in front, and
they stay missing when you come back.

Under `sytui dev`, an app in tmux inside Kitty or Ghostty that has no renderer chosen prints a
reminder of this when it exits.

The `usstyle` feature matters: the placeholder cells carry the placement in their underline
colour, and tmux drops that colour without it, which leaves black cells where images belong.
Replace `xterm-kitty` with the outer terminal's `TERM` if it differs.

<!-- docs-example: skip -->

```ts
await run(<App />, { renderer: "kitty" }).waitUntilExit(); // or SYTUI_GRAPHICS=kitty
```

The opt-in skips the capability probes (tmux types a reply into the focused pane, which may belong
to another program) and draws images with Kitty Unicode placeholders wrapped in tmux passthrough. Mosh
and Zellij always use cells.

SyTUI asks tmux whether the images can arrive, at start and again after a resize or an attach. It uses
cells when `allow-passthrough` is off, when an attached client has no true colour (neither the `RGB`
feature nor `Tc`), when a control-mode client (`tmux -CC`) is attached, and, with tmux 3.3 or newer, when
an attached terminal is one that shows no such images or never told tmux its name. With `SYTUI_DEV=1`, the app prints the reason when it exits.

## Install

```sh
npm i @synthryn/sytui react
```

The native engine comes as a prebuilt package for your platform; see [Platforms](platforms.md).
To build SyTUI from a checkout instead, see the [contributing guide](../CONTRIBUTING.md).

Yarn 4.19.0 installed the package from a local tarball and drew a test screen with both of its
linkers (Plug'n'Play and `node-modules`), on macOS arm64 with Node 22. Installing from the registry
with Yarn, including its minimum-age setting for new releases, is not tested.

To start from a working app (theme, tabs, a text field, responsive cards and a test), generate the
starter. It refuses to overwrite a non-empty directory:

```sh
npx @synthryn/sytui starter ./my-terminal-app
```

`--template chat`, `--template logs` or `--template settings` writes a smaller app instead, with its
test: a streaming chat, a log viewer with a filter, or a settings form.

## TypeScript

The project is an ES module, needs React's and Node's types, and takes its JSX runtime from SyTUI:

```sh
npm pkg set type=module
npm i -D typescript @types/react @types/node esbuild
```

`tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2023"],
    "types": ["node"],
    "jsx": "react-jsx",
    "jsxImportSource": "@synthryn/sytui",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true
  },
  "include": ["src"]
}
```

Without `"dom"` in `lib`, keep `skipLibCheck`.

## A first app

`src/app.tsx`:

```tsx
import { useState } from "react";
import { Button } from "@synthryn/sytui";

export function App() {
  const [count, setCount] = useState(0);
  return (
    <div className="flex flex-col gap-1 p-1 bg-background text-foreground">
      <span className="font-bold text-primary">Counter</span>
      <span>{`count: ${count}`}</span>
      <Button onPress={() => setCount((value) => value + 1)}>Add one</Button>
    </div>
  );
}
```

`src/main.tsx`:

```tsx
import { run } from "@synthryn/sytui";
import { App } from "./app.js";

await run(<App />).waitUntilExit();
```

```sh
npx sytui dev src/main.tsx   # run it; Ctrl+C quits
npx tsc                      # type-check
```

The colours on the root matter with Kitty graphics: text in the terminal's own default colour stays in
the terminal's font, because the engine is never told that colour. The first frame draws in character
cells while SyTUI asks the terminal about graphics, and repaints in pixels when the answer arrives.
`SYTUI_LOG=info` records each route change as `sytui.terminal.route`.

`run` starts the app, owns the terminal (raw mode, signals, restore on exit),
and returns a handle. Leave with `handle.exit()` or `useApp().exit()` from
`@synthryn/sytui`. Ctrl+C follows the default interrupt policy.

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

Lengths are cells, not pixels: one spacing step is half a column (`w-60` is 30 columns) and `rem`
is 2 columns by 1 row. Controls are sized by `size`, not by padding: see
[size, width and words](guides/sizing.md).

As in a browser, `flex-col` and `gap-*` only act on a flex or grid container: write
`flex flex-col gap-1`. With `SYTUI_LOG=warn` a class that does nothing is logged as
`SYTUI_STYLE_NO_EFFECT`.

Terminal emphasis has two SyTUI utilities Tailwind lacks: `inverse` swaps foreground and
background (reverse video; the Kitty route fills the text's cells) and `dim` fades the text. They
combine (`inverse dim`), inherit like `font-bold` and `italic`, and take variants such as
`data-[selected]:inverse`.

`caret-block`, `caret-underscore` and `caret-bar` (the default) give the caret of a field its shape.
Set on a box they apply to every field in it, and they go with a colour such as `caret-blue-500`.

In development (`NODE_ENV` is not `production`) a class Tailwind compiles to nothing, other than
the `group` and `peer` markers, is logged once per element and token as `SYTUI_STYLE_UNKNOWN_CLASS`
(visible with `SYTUI_LOG=warn`), naming the token and the element. Production neither warns nor
throws for it. A class a route cannot honour (`float-right`, `blur-sm`, `text-[5vw]`) is logged the
same way with a `SYTUI_LIMIT_*` id and its cause; [Limitations](limitations.md)
explains each id.

[Tailwind support](tailwind-support.md) lists, utility by utility and for each route (cells
and Kitty pixels), what works, what has no effect and what is rejected.

## Components

`@synthryn/sytui` exports React Aria-shaped components: Button, ToggleButton, TextField,
Select, ComboBox, Menu, Dialog, Popover, Tabs, Table, Tree, Calendar,
DatePicker and more. They ship default styles; a `className` on any part adds to them (see
[size, width and words](guides/sizing.md)), with state exposed as `data-*` attributes and render props. Every component is
documented on its showcase page with props, keyboard map, accessibility notes
and a demo.

At start the first element that can take focus has it without showing it: the first Tab or Shift+Tab
shows it there and moves nothing. Give the field the person types in `autoFocus`. A `Markdown`
document is focusable so it can be copied; pass `copyable={false}` where it should not take focus.

## Develop with `sytui dev`

```sh
npx sytui dev src/main.tsx [--watch ../shared] [--inspect[=<port>]] [-- <app arguments>]
```

`sytui dev` runs the entry under Node with `--enable-source-maps` and `--max-semi-space-size=4` and watches
the files the app is built from, plus any `--watch` path. Ctrl+C ends the session; so does the app exiting
cleanly. A crash or a failed build keeps the watcher alive until the next edit. The app sees `SYTUI_DEV=1`:
an error thrown while rendering shows on screen instead of ending the app, and a failed update or build is
printed over the top of the running app with its file and line.

With `react-refresh` and `oxc-transform` installed (`npm i -D react-refresh oxc-transform`), saving a `.ts`
or `.tsx` file updates the running app and keeps its component state. As in React Refresh, state survives in
files that export only components; a change to the entry, or to a file that no component file imports,
restarts the app. Module hooks run your source directly, so `tsconfig` `paths` are not applied.

Without those two packages, `.ts`, `.tsx` and `.jsx` entries are bundled with `esbuild`
(`npm i -D esbuild`; automatic JSX, `@synthryn/sytui` as the import source, packages external) into
`.sytui-dev/` beside the entry and the app restarts on each change. The old process gets `SIGTERM`, so
`run()` restores the terminal before the new one starts. Plain `.js` and `.mjs` entries run as they are.

`--inspect` is passed to the app process only, so a debugger attaches to your app and not to the watcher.
`SYTUI_DEVTOOLS=1 npx sytui dev src/main.tsx` connects the app to a running React DevTools standalone UI when
`react-devtools-core` is installed (`npm i -D react-devtools-core`); set it to a port number to use another
port than 8097.

## Run the showcase

The showcase is a SyTUI app that documents every component with live demos and
copyable source. One command starts it:

```sh
npx @synthryn/sytui-showcase
```

From a checkout of the repository:

```sh
pnpm install --frozen-lockfile
pnpm run build
pnpm run showcase
```

In the app, the filter field has focus at start: type a name (or its CamelCase
initials, `tbg` for ToggleButtonGroup) and press Enter. `pnpm run showcase:fresh`
rebuilds everything first.

To open a page directly, name it, with a theme and a route if you like:

```sh
npx @synthryn/sytui-showcase date-picker --light --cell
```

## Run in production

Run released apps with `NODE_ENV=production` so React uses its production
build and skips development-only checks. The benchmark
harness (`pnpm run bench:pty`, `pnpm run check:perf`) already does.

## Test your app

`@synthryn/sytui/testing` mounts your tree on a real native session behind scripted
terminal streams. Queries read the accessible role and name; a user object
drives keyboard, pointer, resize and time.

```tsx
import assert from "node:assert/strict";
import test from "node:test";
import { render } from "@synthryn/sytui/testing";
import { App } from "./app.js";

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

Save it as `src/app.test.tsx` and run `npx sytui test`. It bundles the `*.test.*` files with
`esbuild` and runs them with `node --test`. More in [testing in CI](guides/testing-ci.md).

Motion runs on the native clock, which only moves when you call
`user.advanceTime(ms)`, so transition and animation tests are deterministic.

## Next steps

- Copy one of [three worked apps](guides/worked-apps.md): a to-do list, a chat and a dashboard.
- Read [the public API guide](guides/api.md) for lifecycle and component usage.
- Coming from [Ink](guides/from-ink.md) or from [the web](guides/from-web.md)? Read what differs.
- When something looks wrong, see [debugging](guides/debugging.md).
- Read the [support matrix](reference/stability.md) before relying on a terminal route.
- To change SyTUI itself, see [development](development.md) and
  [architecture](architecture.md).
