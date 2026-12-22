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

Alpha: APIs can change between releases. **Nothing is published to npm yet**, so for now you build
it from source.

## Install

You need Node.js 22.22.1+, 24.15+ or 26, React 19, and the build requirements in
[CONTRIBUTING.md](CONTRIBUTING.md). macOS and Linux (glibc), arm64 and x64, are the supported
targets.

```sh
# in a SyTUI checkout
pnpm install --frozen-lockfile
pnpm run build
(cd packages/sytui && npm pack)

# in your project
npm i /path/to/sytui/packages/sytui/synthryn-sytui-0.1.0-alpha.1.tgz react
```

## Example

`counter.tsx`:

```tsx
import { useState } from "react";
import { Button, run } from "@synthryn/sytui";

function Counter() {
  const [count, setCount] = useState(0);
  return (
    <div className="flex flex-col gap-1 p-1">
      <span className="font-bold text-primary">Counter</span>
      <span>{`count: ${count}`}</span>
      <Button
        className="w-fit px-2 bg-muted text-foreground data-[hovered]:bg-border data-[focus-visible]:underline"
        onPress={() => setCount((value) => value + 1)}
      >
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

`sytui dev` bundles the entry and restarts the app on every change. Press Tab then Enter to count, or
click the button; Ctrl+C quits. For type checking, set `"jsx": "react-jsx"` and
`"jsxImportSource": "@synthryn/sytui"` in `tsconfig.json`.

## What is in it

- **Tailwind v4 classes**, compiled by the official Tailwind compiler. `hover:`, `focus-visible:`,
  `data-[state]:`, `dark:` and breakpoints measured in cells resolve in the Rust engine.
- **Components** with React Aria-shaped APIs: buttons, fields, select, combo box, menu, dialog,
  sheet, toast, tabs, table, tree, date and color pickers and more. They are unstyled, with state
  exposed as `data-*` attributes.
- **Content:** Markdown, code blocks, diff views, charts, canvas, images and virtualized lists.
- **Themes** that switch at runtime through `ThemeProvider`.
- **Testing** with `@synthryn/sytui/testing`: query by accessible role and name, drive keyboard,
  pointer, resize and time against a real native session.

![Browsing from the editor layout to the date field and settings form pages in terminal cells](docs/public/media/showcase.gif)

_Searching and switching pages in terminal cells._

| Date picker docs                                                                                | Settings form                                                                     |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| ![DatePicker documentation page with a live demo and source](docs/public/media/date-picker.png) | ![Account settings form with profile fields](docs/public/media/settings-form.png) |

A terminal cannot do everything a browser can (blur, blending, some utilities). See
[limitations](docs/limitations.md).

`pnpm run showcase` runs the component demo from a checkout.

## License

[MIT](LICENSE)
