# Showcase

The showcase (`showcase/`, package `@synthryn/sytui-showcase`) is the component documentation, built only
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
- At start the focus is on the Overview link. Typing a letter there, or in the lists, starts a search
  with it; `/` opens an empty search. Type a name, its CamelCase initials (`tbg` is
  ToggleButtonGroup) or part of it, then Enter opens the first match.
- A component page has the tabs Preview, Code, Props and Keyboard and access. Preview holds a
  playground (row, size and state switches), a grid of all sizes and states, and examples. Code has
  the sources with "Copy source" (OSC 52).
- The Theme dropdown switches among the seven themes through `ThemeProvider`.

## Tools and workflows

- **Token editor** edits the colour tokens of the active mode live (ColorPicker, ColorField,
  ColorSwatchPicker) and exports a Tailwind v4 `@theme { ... }` block, copied over OSC 52. Radius
  and spacing tokens do not apply to a cell grid.
- **Terminal environment** shows what `useEnvironment()` detects (SSH, multiplexer, terminal,
  graphics, keyboard protocol, Super key, clipboard, notifications), each with its confidence and
  source, and sends a test notification or copies the report from the terminal it runs in.
- **Dashboard** (navigation, period switch, figures, chart, meters, a searchable table),
  **Settings form** (validation, Toast), **Directory** (search, sort, selection, detail Sheet) and
  **Editor layout** (Tree, Tabs, Menu) are workflows built only from SyTUI components.

## Renderer routes

The renderer switch (`kitty` / `cell`) changes the route, which is fixed when the terminal session
starts. The switch therefore restarts the app on the other route (`SYTUI_RENDERER=cell` for the cell
route) with the same page, mode and tokens.

## Source layout

Pages come from `COMPONENT_DOCS` (`showcase/src/docs/docs-registry.ts`); each component's doc module
lives under `showcase/src/docs/`. The Tools and Workflows pages are listed in
`showcase/src/pages.tsx`.

## Sizes and states

A page's playground and grid come from its `StateAxes` (`showcase/src/docs/shared/axes.ts`): rows
times sizes times states. Put them in the family file under `showcase/src/docs/axes/` and name the
component's slug in `axes/index.ts`, or set `axes` on its doc.

`showcase/test/coverage.test.ts` reads every size, variant and state prop from the library's types
and fails when a page neither lists nor shows one; record why in `axes.omitted` where it cannot be
shown. `packages/sytui/test/components/doc-props.test.ts` fails when a component's own prop is
missing from its props table.
