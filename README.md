# SyTUI

**React and Tailwind for the terminal.** SyTUI is a terminal UI library: you write React components
styled with Tailwind v4 classes, and a Rust engine renders them. No Chromium, webview or browser
engine. It draws pixels through the Kitty graphics protocol where the terminal supports it, and falls
back to terminal cells with the same layout everywhere else.

[Documentation](https://synthryn.com/sytui/docs/) · Powers [SyPi](https://synthryn.com/sypi/docs/), a
terminal coding agent · MIT

![A SyTUI editor layout with a file tree, tabbed code pane and status bar, drawn with Kitty graphics](docs/public/media/hero.png)

_The [showcase](showcase) app on the Kitty graphics route._

## Install

```sh
npm i @synthryn/sytui react
```

SyTUI is in alpha: APIs can change between releases. It needs Node.js 22.22.1+, 24.15+ or 26, and React 19.
Native addons are prebuilt for macOS (arm64, x64) and Linux with glibc (arm64, x64), so no Rust
toolchain is needed.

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

## Features

- **Tailwind v4 classes**, compiled by the official Tailwind compiler. `hover:`, `focus-visible:`,
  `data-[state]:`, `dark:` and breakpoints measured in cells resolve in the Rust engine.
- **Accessible components** with React Aria-shaped APIs: buttons, fields, select, combo box, menu,
  dialog, sheet, toast, tabs, table, tree, calendar and date pickers, color pickers and more. They are
  unstyled, with state exposed as `data-*` attributes.
- **Rich content:** Markdown, code blocks, diff views, charts, canvas, images and virtualized lists.
- **Themes** switch at runtime through `ThemeProvider`.
- **Testing** with `@synthryn/sytui/testing`: query by accessible role and name, drive keyboard,
  pointer, resize and time against a real native session.

![Browsing from the editor layout to the date field and settings form pages in terminal cells](docs/public/media/showcase.gif)

_Searching and switching pages on the terminal-cell route._

| Date picker docs                                                                                | Settings form                                                                     |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| ![DatePicker documentation page with a live demo and source](docs/public/media/date-picker.png) | ![Account settings form with profile fields](docs/public/media/settings-form.png) |

Terminals cannot do everything a browser can (blur, blending, some utilities); the
[documentation](https://synthryn.com/sytui/docs/) lists what works on each route.

## Contributing

Building from source, the gates and the media in this README are covered in
[docs/development.md](docs/development.md). `pnpm run showcase` runs the component demo from a
checkout.

## License

[MIT](LICENSE)
