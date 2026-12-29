---
name: sytui
description: Build or modify terminal user interfaces (TUI, CLI interfaces, terminal apps) with SyTUI, the graphical terminal UI framework that runs React 19.3+ components styled with Tailwind v4 classes on a Rust engine. Use this whenever the user wants React in the terminal, Tailwind in the terminal, a web-style terminal app, Kitty graphics UI, or mentions sytui, `run(<App />)`, `@synthryn/sytui/testing` or the SyTUI showcase, even if they do not name the framework.
---

# Building terminal apps with SyTUI

SyTUI renders React components styled with Tailwind v4 classes in the terminal. A Rust engine draws them as Kitty graphics (pixels) when the terminal supports it and as terminal cells otherwise, with the same layout. Write the app once; do not branch on the route.

## Install

The package is `@synthryn/sytui`, an alpha; install it with `npm i @synthryn/sytui react` (React 19.3 or newer). macOS and glibc Linux, arm64 and x64; no Windows. Node must be 22.22.1+ (22.x), 24.15+ (24.x) or 26.

## Set up and write an app

Set the JSX runtime so TypeScript uses SyTUI's elements without per-file pragmas:

```json
{
  "compilerOptions": {
    "jsx": "react-jsx",
    "jsxImportSource": "@synthryn/sytui",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true
  }
}
```

```tsx
import { useState } from "react";
import { Button, run } from "@synthryn/sytui";

function App() {
  const [count, setCount] = useState(0);
  return (
    <div className="flex flex-col gap-1 p-1">
      <span className="font-bold text-primary">Counter</span>
      <span>{`count: ${count}`}</span>
      <Button className="px-2 bg-muted text-foreground" onPress={() => setCount((n) => n + 1)}>
        Add one
      </Button>
    </div>
  );
}

await run(<App />).waitUntilExit();
```

`run` owns the terminal (raw mode, signals, restore on exit) and returns a handle `{ exit(), waitUntilExit(), whenIdle(), rerender(element) }`. Do not start a second owner of raw mode, signals or stdin inside the app. Leave with `handle.exit()` or `useApp().exit()`.

Import everything for application code from `@synthryn/sytui` (and `@synthryn/sytui/testing` in tests); there are no other subpaths for app code.

## Elements and components

- Primitives are HTML tags: blocks (`div`, `section`, `nav`, `ul`, `table`, `tr`, ...), flow text (`p`, `h1`-`h6`, `a`, `button`, `label`, `code`, `kbd`, ...), text leaves (`span`, `img`, `progress`, `meter`), inputs (`input`, `textarea`), and `hr`/`br`. There is no DOM or browser layout; `className` utilities decide the rest.
- A string may sit directly inside any container. Text leaves (`span`) hold text only.
- `@synthryn/sytui` also exports React Aria-shaped components: `Button`, `ToggleButton`, `TextField`, `Select`, `ComboBox`, `Menu`, `Dialog`, `Popover`, `Tabs`, `Table`, `Tree`, `Calendar`, `DatePicker` and more. They are unstyled: style each part with `className` and the `data-*` state attributes (`data-[hovered]:`, `data-[focus-visible]:`). Import them by name from `@synthryn/sytui`: `import { Select } from "@synthryn/sytui"`.
- Give controls an accessible name with `aria-label` or a `Label` child.
- Focus differs from the web: at start the first focusable element already has focus without showing it, and the first Tab or Shift+Tab shows it there and moves nothing. Count that press in tests.

## Tailwind

`className` takes Tailwind v4 utilities, compiled to style programs the engine evaluates, so variants (`hover:`, `focus-visible:`, `data-[state]:`, `dark:`, breakpoints measured in cells) resolve in the engine. Sizes count terminal cells, not pixels.

- Use `flex flex-col gap-1`, not `flex-col gap-1` alone: as in a browser they only act on a flex or grid container.
- SyTUI adds `inverse` (reverse video) and `dim`.
- A class with no terminal meaning is dropped with a diagnostic (`SYTUI_STYLE_NO_EFFECT`, `SYTUI_STYLE_UNKNOWN_CLASS`; see them with `SYTUI_LOG=warn`). Check `docs/tailwind-support.md` for what works per route before relying on a utility.

### What differs by route

- Kitty route: text is proportional (the bundled sans face, shaped and drawn as pixels), and `text-xs` to `text-9xl` change glyph size; above `text-base` a size takes whole rows. `font-mono` keeps text on the cell grid in the terminal's font: use it for code blocks, `kbd` chips, terminal surfaces and editor panes.
- Cell route: one font and one size. Text sizes and font families have no effect, so never rely on `text-3xl` or `font-mono` to carry meaning there.
- Box utilities (layout, spacing, borders, colour) work on both routes. Details: `docs/limitations.md`.

### Control sizes

Vertical padding comes in whole rows. `Button`, text fields, selects and pickers take `size`: `"sm"` (one row), `"md"` (the default, three rows) or `"lg"` (five rows). Keep controls that sit in one row at the same size so they share a height. Buttons inside another control default to `"sm"`.

## Test

`@synthryn/sytui/testing` mounts the tree on a real native session behind scripted streams. Query by accessible role and name, drive input with `view.user`, read `view.frame()`, and always `unmount()`:

```tsx
import { render } from "@synthryn/sytui/testing";
import { App } from "./app.tsx";

const view = await render(<App />, { columns: 40, rows: 10 });
try {
  await view.user.press(view.getByRole("button", { name: "Add one" }));
} finally {
  await view.unmount();
}
```

Motion runs on a native clock that only moves with `user.advanceTime(ms)`.

## See and read more

- To see every component live with props, keyboard map and source, run `pnpm run showcase` from a SyTUI checkout (`pnpm run showcase DatePicker --light --cell` opens one page on a route).
- Site index for agents: `llms.txt` at the docs site root, with a Markdown copy of every page.
- In the repository: `docs/getting-started.md`, `docs/guides/api.md`, `docs/guides/product-guide.md`, `docs/tailwind-support.md`, `docs/limitations.md`.
