# `sytui/ui` catalogue

Import application components from `sytui/ui`. The catalogue returns immutable
authoring values and shares JSX, semantic, focus, action, and responsive
contracts. Component names below are exports, not implementation import paths.

## Catalogue at a glance

| Job                     | Representative exports                                                                                      | Canonical detail                                                                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Layout and shell        | `AppShell`, `ResponsiveShell`, `Stack`, `Panel`, `ScrollArea`, `SplitPane`                                  | [Product guide: catalogue](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md#catalogue)                                 |
| Text and rich content   | `Text`, `RichText`, `Markdown`, `CodeBlock`, `Diff`, `Transcript`, `Chart`, `Media`                         | [Product guide: Markdown and rich content](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md#markdown-and-rich-content) |
| Process and terminal surfaces | `ProcessView`, `TerminalSurface`                                                                            | Caller-owned process/session and bounded child-cell presentation; no PTY or process supervision |
| Forms and editing       | `Button`, `Input`, `Editor`, `DocumentEditor`, `Form`, `Checkbox`, `Slider`, `Select`, `Combobox`           | [Product guide: controlled forms](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md#controlled-forms)                   |
| Navigation and commands | `List`, `Table`, `Tabs`, `Tree`, `Menu`, `ContextMenu`, `CommandPalette`                                    | [Product guide: catalogue](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md#catalogue)                                 |
| Overlays and feedback   | `Dialog`, `Drawer`, `Popover`, `Toast`, `ToastStack`, `Progress`, `StatusBar`, `EmptyState`, `FailureState` | [Product guide: catalogue](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md#catalogue)                                 |
| Agent workflow          | `AgentStream`, `ApprovalQueue`, `QuestionQueue`, `PromptTools`, `WhichKey`                                  | [Product guide: catalogue](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md#catalogue)                                 |
| Bounded data            | `DataGrid`, `VirtualizedList`, `ThemePicker`                                                                | [Product guide: DataGrid and large data](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md#datagrid-and-large-data)     |

The [full package README](https://github.com/Synthryn/sytui/blob/dev/packages/sytui-ui/README.md)
lists the complete catalogue and public component contracts without making
each export a separate site page.

## Shared rules

| Rule      | Contract                                                                                                                                       |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Semantics | Give interactive and status surfaces a stable `label`, state, and action route.                                                                |
| State     | Pass a caller-owned controller when a surface needs retained selection, editing, scrolling, or streaming.                                      |
| Styling   | Use bounded `className` utilities or typed `style`; selected Tailwind/CSS inputs have explicit terminal routes, not browser DOM compatibility. |
| Width     | Render and test at terminal widths, including the 20-column form; prefer responsive components over manual clipping.                           |
| Fallbacks | Rich content and media keep a bounded text or alt-text fallback when a capability is missing.                                                  |
| Overlays  | `Dialog`, `Popover`, `CommandPalette`, and `ConfirmDialog` are opaque by default; opt into `transparent` intentionally.                        |
| Placement | `Overlay`, `Toast`, and `ToastStack` accept owner-relative leading (`placementColumn`/`placementRow`) or trailing (`placementRight`/`placementBottom`) cell offsets; omit unused axes. |

## Choose the next document

- [Product guide](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/product-guide.md)
  for recipes, limits, accessibility, diagnostics, and complete component lists.
- [Public API guide: UI catalogue](https://github.com/Synthryn/sytui/blob/dev/packages/sytui/docs/api.md#ui-catalogue)
  for entry-point rules, controllers, actions, and authoring examples.
- [Facade reference](facade.md) for lifecycle, sources, themes, and application
  boundaries around the catalogue.
- [`@sytui/ui` package README](https://github.com/Synthryn/sytui/blob/dev/packages/sytui-ui/README.md)
  for the package-level status and packed-consumer check.
