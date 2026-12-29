# Showcase

The showcase (`showcase/`, package `sytui-showcase`) is the component documentation, built only
from the public `@synthryn/sytui` API.

```sh
pnpm --dir showcase run run
pnpm --dir showcase run test
```

Command line: `sytui-showcase [page] [--theme=<id> | --light | --dark] [--cell | --kitty]`.
The page is a component name; the theme ids are `dark`, `light`, `nord`, `dracula`, `gruvbox`,
`solarized-light` and `high-contrast`.

## Navigation

- The sidebar is grouped by `ComponentDoc.group`. Below 110 columns the sidebar and the page take
  turns behind a Menu button.
- The filter field is focused at start. Type a name, its CamelCase initials (`tbg` is
  ToggleButtonGroup) or part of it, then Enter opens the first match: every component takes at most
  two letters and Enter. Click, or Tab, arrows and Enter, also work.
- Each page shows the description, live demos, props, keyboard map, accessibility notes, render
  props, data attributes and the demo source with "Copy source" (OSC 52).
- The Theme dropdown switches among the seven themes through `ThemeProvider`.

## Tools and workflows

- **Token editor** edits the colour tokens of the active mode live (ColorPicker, ColorField,
  ColorSwatchPicker) and exports a Tailwind v4 `@theme { ... }` block, copied over OSC 52. Radius
  and spacing tokens do not apply to a cell grid.
- **Terminal environment** shows what `useEnvironment()` detects (SSH, multiplexer, terminal,
  graphics, keyboard protocol, Super key, clipboard, notifications), each with its confidence and
  source, and sends a test notification or copies the report from the terminal it runs in.
- **Settings form** (validation, Toast), **Directory** (search, sort, selection, detail Sheet) and
  **Editor layout** (Tree, Tabs, Menu) are workflows built only from SyTUI components.

## Renderer routes

The renderer switch (`kitty` / `cell`) changes the route, which is fixed when the terminal session
starts. The switch therefore restarts the app on the other route (`SYTUI_RENDERER=cell` for the cell
route) with the same page, mode and tokens.

## Source layout

Pages come from `COMPONENT_DOCS` (`showcase/src/docs/docs-registry.ts`); each component's doc module
lives under `showcase/src/docs/`.
