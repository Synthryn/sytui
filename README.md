# SyTUI

A terminal UI library: you write React components styled with Tailwind v4 classes, and a Rust engine
renders them. There is no Chromium, webview or browser engine. It draws pixels through the Kitty
graphics protocol where the terminal answers for it, and terminal cells with the same layout
everywhere else.

[Documentation](https://synthryn.com/sytui/docs/) · Used by [SyPi](https://synthryn.com/sypi/docs/), a
terminal coding agent · MIT

![A SyTUI editor layout with a file tree, tabbed code pane and status bar, drawn with Kitty graphics](docs/public/media/hero.png)

_The [showcase](showcase) app drawn with Kitty graphics._

## Status

Alpha, pre-release: APIs can change between releases. Apps are written in TypeScript or JavaScript
with React; apps written in Rust alone are not supported in the first stable line.

## Install

You need Node.js 22.22.1+ (22.x), 24.15+ (24.x) or 26 and React 19.3 or newer. Native packages cover macOS and Linux
with glibc (arm64 and x64), Linux with musl such as Alpine (x64), and Windows (x64). See
[platforms](docs/platforms.md) for what has been tested.

```sh
npm i @synthryn/sytui react
```

To build from a checkout instead, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Example

`counter.tsx`:

```tsx
import { useState } from "react";
import { Button, run } from "@synthryn/sytui";

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <div className="flex flex-col gap-1 p-1 bg-background text-foreground">
      <span className="font-bold text-primary">Counter</span>
      <span>{`count: ${count}`}</span>
      <Button className="w-fit" onPress={() => setCount((value) => value + 1)}>
        Add one
      </Button>
    </div>
  );
}

await run(<Counter />).waitUntilExit();
```

```sh
npm i -D esbuild
npx sytui dev counter.tsx
```

`sytui dev` runs the entry and picks up every change (install `react-refresh` and `oxc-transform` to keep state across saves). Press Enter to count, or click the
button; the first Tab only shows where focus is. Ctrl+C quits. For type checking and tests, follow
[getting started](docs/getting-started.md).

## What is in it

- **Tailwind v4 classes**, compiled by the official Tailwind compiler. `hover:`, `focus-visible:`,
  `data-[state]:`, `dark:` and breakpoints measured in cells resolve in the Rust engine.
- **Components** with React Aria-shaped APIs: buttons, fields, select, combo box, menu, dialog,
  sheet, toast, tabs, table, tree, date and color pickers and more. They ship default styles; a
  `className` adds to them, and state is exposed as `data-*` attributes. To size one, see
  [size, width and words](docs/guides/sizing.md).
- **Content:** Markdown, code blocks, diff views, charts, canvas, images and virtualized lists.
- **Themes** that switch at runtime through `ThemeProvider`.
- **Testing** with `@synthryn/sytui/testing`: query by accessible role and name, drive keyboard,
  pointer, resize and time against a real native session.

![Browsing from the editor layout to the date field and settings form pages, drawn with Kitty graphics](docs/public/media/showcase.gif)

_Searching and switching pages._

| Date picker docs                                                                                | Settings form                                                                     |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| ![DatePicker documentation page with a live demo and source](docs/public/media/date-picker.png) | ![Account settings form with profile fields](docs/public/media/settings-form.png) |

A terminal cannot do everything a browser can (blur, blending, some utilities). See
[limitations](docs/limitations.md) and [the CSS you can write](docs/guides/css.md). Coming from
[Ink](docs/guides/from-ink.md) or [the web](docs/guides/from-web.md)? Read what differs.

`npx @synthryn/sytui-showcase` runs the component demo, without a checkout.

## License

[MIT](LICENSE)
