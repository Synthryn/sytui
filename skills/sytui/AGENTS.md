<!-- BEGIN:sytui -->

# This is not the web and not Ink

React and Tailwind v4 classes, drawn by a native engine in a terminal. There is no DOM.
Before you write UI, read the page you need in `node_modules/@synthryn/sytui/docs/`
(`node_modules/@synthryn/sytui/llms.txt` lists every page):

- `getting-started.md`: setup, `run()`, testing, `sytui dev` and `sytui test`
- `guides/api.md`: the public API
- `guides/product-guide.md`: which component to use
- `guides/sizing.md`: size, width and words
- `tailwind-support.md` and `limitations.md`: what a class does on each route

The skill in `node_modules/@synthryn/sytui/skills/sytui/SKILL.md` has the same rules at length.

- Use the package's component, never your own: Button, ToggleButton, TextField with Input or
  TextArea, Checkbox, Switch, RadioGroup, Select, ComboBox, Slider, Tabs, Table, Dialog in Modal,
  Menu, Toolbar, Chart, ProgressBar, VirtualFeed (long or streaming lists), Markdown, Notice,
  EmptyState, Sidebar, Pagination, TokenField, HoverCard, ResizablePanelGroup.
- Components come finished. A `className` string adds to the look; choose emphasis with
  `variant` and height with `size` (`small`, `default`, `large`, `icon`). Do not give a control
  padding or a height.
- Colours are names, not values: `bg-background bg-muted text-foreground text-muted-foreground
  text-destructive border-border`.
- Sizes count terminal cells, not pixels. Breakpoints are measured in columns.
- `onChange` gives the value, not an event. Key events have `key`, `modifiers` (`["shift"]`) and
  `shiftKey`, `ctrlKey`, `altKey`, `metaKey`.
- Give every control a name: `aria-label` or a `Label` child. Put `autoFocus` on the field the
  user types in first.
- Unlike a web page, the first focusable element has focus at start without showing it: the first Tab
  or Shift+Tab shows it there and moves nothing. Count that press in tests.

Done means: types, lint (`@synthryn/sytui/lint`) and tests pass; in a starter project that is
`npm run check`.
<!-- END:sytui -->
