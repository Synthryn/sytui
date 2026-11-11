# SyTUI showcase

The showcase is the component documentation. It was rebuilt in place (same package,
`examples/sytui-showcase`) on the direct path with the C5 components; the legacy kit gallery is gone.

- Sidebar grouped by `ComponentDoc.group`; below 48 columns the sidebar and the page take turns
  behind a Menu button.
- Filter field (focused at start): type a name, its CamelCase initials (`tg` is ToggleButtonGroup)
  or part of it, then Enter opens the first match: every component takes at most two letters and
  Enter. Click or Tab, arrows and Enter also work.
- Each page: description, live demos, props, keyboard map, accessibility notes, render props,
  data attributes and the demo source with "Copy source" (OSC 52).
- Dark/light switch through `ThemeProvider`.
- Tools: **Token editor** edits the colour tokens of the active mode live (ColorPicker, ColorField,
  ColorSwatchPicker) and exports a Tailwind v4 `@theme { ... }` block, copied over OSC 52. Radius and
  spacing tokens do not apply to a cell grid.
- Workflows: **Settings form** (validation, Toast), **Directory** (search, sort, selection, detail
  Sheet) and **Editor layout** (Tree, Tabs, Menu), built only from SyTUI components.
- Renderer switch (`kitty` / `cell`): the route is fixed when the terminal session starts, so the switch
  restarts the app on the other route (`SYTUI_RENDERER=cell`) with the same page, mode and tokens.

Pages come from `COMPONENT_DOCS` (`sytui/_internal/docs`, an internal entry, not public API).

```sh
npm --prefix examples/sytui-showcase run run
npm --prefix examples/sytui-showcase run test
```
