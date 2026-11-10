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

Pages come from `COMPONENT_DOCS` (`sytui/_internal/docs`, an internal entry, not public API).

```sh
npm --prefix examples/sytui-showcase run run
npm --prefix examples/sytui-showcase run test
```
