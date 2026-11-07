# `sytui/ui` catalogue

Import React application bindings from `@sytui/react`; native semantic factories
remain available from `sytui/ui` for existing integrations. Both use this local,
versioned catalogue of component names, authoring props, states, examples, and
replaceable surface contracts. Names below are public exports, not
implementation import paths.

## Catalogue identity and integrity

The checked-in catalogue currently has contract `sytui.component-catalogue`,
revision `0.52`, and hash
`00d174a062d39f1cd9323a0a063ab6eae214c196acdac15c4cc0e2a1a444919e`. The
digest uses `sha256` with the `canonical-json-with-hash-omitted` scope. It
covers the contract ID, revision, hash algorithm and digest scope, plus every
component's aliases, group, description, props, states, parts, data attributes,
events, semantics, recipes, and examples. Executable `component` and `render`
functions are deliberately excluded from the digest. `CATALOGUE_TRUSTED_HASHES`
is the trust ledger.

Use the manifest when a tool or documentation viewer needs the complete
catalogue. The canonical persisted projection is
`spec/sytui/component-catalogue.json`; `CATALOGUE_MANIFEST` is the frozen
runtime projection. Persist its metadata fields, not executable `component` or
`render` functions:

```ts
import { CATALOGUE_MANIFEST, getCatalogueContract, verifyCatalogueHash } from "sytui/ui";

if (!verifyCatalogueHash(CATALOGUE_MANIFEST)) {
  throw new Error("unsupported or modified SyTUI catalogue");
}

for (const entry of CATALOGUE_MANIFEST.components) {
  console.log(entry.name, entry.props, entry.states, entry.examples[0]?.source);
}

const dialog = getCatalogueContract("Dialog");
const documentEditor = getCatalogueContract("DocumentEditorView");
console.log(dialog?.parts, documentEditor?.parts);
```

`CATALOGUE_MANIFEST` has `revision`, `hash`, and frozen `components`. Each
component entry has `name`, `group`, `description`, `props`, `states`, `aliases`,
`examples`, and `contract`. An example supplies an `id`, `title`, source snippet,
and sample props. `getCatalogueContract(nameOrAlias)` returns the frozen contract
with these fields:

| Contract field     | Meaning                                                                         |
| ------------------ | ------------------------------------------------------------------------------- |
| `parts`            | Stable named surfaces that a replacement or renderer may style independently.   |
| `states`           | Lifecycle and interaction states projected by the native semantic runtime.      |
| `dataAttributes`   | Styling metadata such as `data-part` and `data-state`; not extra JSX transport. |
| `events`           | Observable interaction channels represented by bindings or controlled state.    |
| `semantics`        | Emitted terminal semantic roles for the component and stable child parts.       |
| `defaultRecipe`    | First-party theme recipe, or `null` when the component has none.                |
| `recipePrecedence` | Always `defaultRecipe`, `className`, `style`, then `partStyles`.                |

`verifyCatalogueHash(value?: unknown): boolean` accepts the shipped runtime
manifest or the persisted spec-shaped manifest. It validates the input shape,
trust anchor, and full canonical digest. Unknown revisions, untrusted hashes,
changed metadata, and malformed values return `false`; malformed input is never
allowed to throw through this boundary.

Check an untrusted persisted manifest before using it:

```ts
import { verifyCatalogueHash } from "sytui/ui";

declare const persisted: unknown;
if (!verifyCatalogueHash(persisted)) {
  // Refuse malformed or untrusted data and load the shipped catalogue instead.
  throw new Error("catalogue failed integrity verification");
}
```

A revision is `major.minor`; a changed public contract requires a new revision
and trusted hash. The non-executable metadata digest includes descriptions and
examples as well as the contract fields, so either can invalidate verification.
The executable examples in the manifest are the smoke path for all listed
components. For behavior and interaction recipes, use the local
[forms and editor guide](../guides/forms-editor.md),
[navigation and overlays guide](../guides/navigation-overlays.md),
[rich-content guide](../guides/markdown-code-transcript.md),
[responsive layout guide](../guides/responsive-layout.md),
[tables and virtualization guide](../guides/tables-virtualization.md), and
[theme utilities guide](../guides/themes-utilities.md).

## Shared rules

- Give interactive and status surfaces a stable `label`, state, and command
  route. Use caller-owned controllers for retained selection, editing,
  scrolling, or streaming.
- Use bounded `className`, typed `style`, and `partStyles`; terminal styling is
  not browser DOM compatibility. The contract precedence is default recipe,
  caller utilities, typed style, then the most-specific part override.
- Render and test at terminal widths, including 20 columns. Prefer responsive
  components over manual clipping, and keep useful labels in narrow layouts.
- Rich content and media keep a bounded text or alt-text fallback when a host
  capability is missing. Closed overlays are empty and non-interactive.
- `Dialog`, `Popover`, `CommandPalette`, and `ConfirmDialog` are opaque by
  default; opt into `transparent` intentionally. `Overlay`, `Toast`, and
  `ToastStack` accept owner-relative leading or trailing cell placement.

## Complete inventory

The tables below mirror the current manifest. `Props` lists the catalogue
metadata keys for each component; common `label`, `children`, style, binding,
and controller props appear only where accepted. `States` and `Parts` are the
exact values returned by `getCatalogueContract`.

### Layout and shell

| Component         | Props                                                                                                                                                                                                                                           | States                                       | Parts                                     |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- | ----------------------------------------- |
| `AppShell`        | `columns`, `rows`, `navbar`, `sidebar`, `children`                                                                                                                                                                                              | `default`, `focused`, `narrow`               | `root`, `content`, `item`                 |
| `Box`             | `children`, `label`, `partStyles`                                                                                                                                                                                                               | `default`, `focused`, `narrow`               | `root`, `content`                         |
| `CenteredStage`   | `children`, `label`, `maxWidth`                                                                                                                                                                                                                 | `default`, `focused`, `narrow`               | `root`, `content`                         |
| `Column`          | `children`, `gap`, `partStyles`                                                                                                                                                                                                                 | `default`, `focused`, `narrow`               | `root`, `content`                         |
| `Focusable`       | `children`, `role`, `disabled`                                                                                                                                                                                                                  | `default`, `focused`, `disabled`             | `root`, `content`                         |
| `Grid`            | `children`, `label`, `columns`, `rows`, `columnTracks`, `rowTracks`, `gap`, `rowGap`, `columnGap`, `viewportColumns`, `viewportRows`, `items`, `partStyles`                                                                                     | `default`, `focused`, `narrow`               | `root`, `row`, `cell`, `item`             |
| `Navbar`          | `children`, `columns`, `label`                                                                                                                                                                                                                  | `default`, `focused`, `narrow`               | `root`, `content`                         |
| `Overlay`         | `children`, `layer`                                                                                                                                                                                                                             | `default`, `focused`, `narrow`               | `root`, `content`                         |
| `Panel`           | `children`, `label`                                                                                                                                                                                                                             | `default`, `focused`, `narrow`               | `root`, `content`                         |
| `Card`            | `children`, `label`, `radius`, `elevation`                                                                                                                                                                                                      | `default`, `focused`, `narrow`               | `root`, `content`                         |
| `ResizableRegion` | `children`, `axis`, `edge`, `size`, `sizeCells`, `width`, `height`, `minSize`, `maxSize`, `minWidth`, `maxWidth`, `minHeight`, `maxHeight`, `partStyles`                                                                                        | `default`, `focused`, `narrow`               | `root`, `content`, `handle`               |
| `ResponsiveShell` | `columns`, `sidebar`, `children`, `narrowMode`                                                                                                                                                                                                  | `default`, `focused`, `narrow`               | `root`, `content`                         |
| `Row`             | `children`, `gap`, `partStyles`                                                                                                                                                                                                                 | `default`, `focused`, `narrow`               | `root`, `content`                         |
| `ScrollArea`      | `children`, `offsetRow`, `offsetColumn`                                                                                                                                                                                                         | `default`, `focused`, `narrow`               | `root`, `content`                         |
| `ScrollBar`       | `label`, `model`, `scrollbar`, `controller`, `contentSize`, `viewportSize`, `offset`, `trackSize`, `columns`, `rows`, `orientation`, `visibility`, `disabled`, `scrollCommandId`, `trackCommandId`, `dragCommandId`, `showCorner`, `partStyles` | `default`, `focused`, `dragging`, `disabled` | `root`, `track`, `thumb`, `corner`        |
| `ScrollBarCorner` | `semantics`                                                                                                                                                                                                                                     | `default`                                    | `root`                                    |
| `Sidebar`         | `children`, `width`, `expanded`                                                                                                                                                                                                                 | `default`, `focused`, `narrow`               | `root`, `content`                         |
| `Spacer`          | `style`, `className`                                                                                                                                                                                                                            | `default`                                    | `root`                                    |
| `SplitPane`       | `panes`, `orientation`, `split`, `splitCells`, `initialSplitCells`, `partStyles`                                                                                                                                                                | `default`, `focused`, `narrow`               | `root`, `primary`, `divider`, `secondary` |
| `Stack`           | `children`, `direction`, `gap`, `partStyles`                                                                                                                                                                                                    | `default`, `focused`, `narrow`               | `root`, `content`                         |

### Content, process, and terminal

| Component              | Props                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | States                                                | Parts                                                                                                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AsciiHeading`         | `text`, `label`, `font`, `columns`, `noColor`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `default`, `empty`, `truncated`                       | `root`                                                                                                                                                                                                                                  |
| `Avatar`               | `source`, `alt`, `label`, `fallback`, `initials`, `icon`, `status`, `statusLabel`, `badge`, `size`, `shape`, `noColor`, `loading`, `error`, `partStyles`                                                                                                                                                                                                                                                                                                                                                                                   | `default`, `empty`, `truncated`, `loading`, `failure` | `root`, `image`, `fallback`, `status`, `badge`                                                                                                                                                                                          |
| `Chart`                | `points`, `series`, `model`, `label`, `columns`, `height`, `width`, `maxValue`, `valueSuffix`, `emptyLabel`, `invalidLabel`, `filteredLabel`, `maxInputPoints`, `maxOutputPoints`, `showValues`, `cellFallback`, `mode`, `profile`, `unicodeProfile`, `maxRows`, `showAxes`, `showLegend`, `interaction`, `selection`, `activeId`, `focusedId`, `selectedId`, `selectedIds`, `pointerOrigin`, `interactive`, `disabled`, `tooltip`, `partStyles`                                                                                           | `default`, `empty`, `truncated`                       | `root`, `plot`, `axes`, `axis`, `ticks`, `tick`, `line`, `bar`, `area`, `series`, `legend`, `summary`, `fallback`, `target`, `focus`, `selection`, `tooltip`                                                                            |
| `CodeBlock`            | `code`, `language`, `label`, `maxLines`, `columns`, `wrap`, `lineNumberStart`, `linePrefix`, `showLineNumbers`, `selectable`, `focusCommandId`, `offsetColumn`, `offsetRow`, `copyCommandId`, `partStyles`, `truncated`, `highlighter`, `noColor`                                                                                                                                                                                                                                                                                          | `default`, `empty`, `truncated`                       | `root`, `line`, `lineNumber`, `token`                                                                                                                                                                                                   |
| `Diff`                 | `source`, `label`, `maxLines`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `default`, `empty`, `truncated`                       | `root`                                                                                                                                                                                                                                  |
| `Image`                | `source`, `alt`, `bounds`, `cellFallback`, `fit`, `crop`, `loading`, `error`, `loadingLabel`, `errorLabel`, `partStyles`                                                                                                                                                                                                                                                                                                                                                                                                                   | `default`, `empty`, `truncated`, `loading`, `failure` | `root`, `content`, `placeholder`                                                                                                                                                                                                        |
| `Canvas`               | `width`, `height`, `alt`, `shapes`, `cellFallback`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `default`, `empty`, `truncated`                       | `root`                                                                                                                                                                                                                                  |
| `Icon`                 | `name`, `size`, `label`, `nerdFont`, `glyph`, `cellFallback`                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `default`, `empty`, `truncated`                       | `root`                                                                                                                                                                                                                                  |
| `Inspector`            | `items`, `sections`, `columns`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | `default`, `empty`, `truncated`                       | `root`, `item`                                                                                                                                                                                                                          |
| `KeyboardLegend`       | `items`, `inspection`, `columns`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `default`, `empty`, `truncated`                       | `root`, `item`                                                                                                                                                                                                                          |
| `LogViewer`, `LogView` | `entries`, `lines`, `label`, `maxMaterialized`, `offset`, `followTail`, `controller`, `paused`, `filter`, `selection`, `activeId`, `focusedId`, `selectedId`, `selectedIds`, `selectionAnchorId`, `selectable`, `search`, `query`, `caseSensitive`, `columns`, `status`, `emptyLabel`, `loadingLabel`, `errorLabel`, `noColor`, `navigation`                                                                                                                                                                                               | `default`, `empty`, `truncated`                       | `root`, `item`                                                                                                                                                                                                                          |
| `Markdown`             | `source`, `chunks`, `controller`, `label`, `emptyLabel`, `streaming`, `highlighter`, `theme`, `partStyles`, `codeBlockIndent`                                                                                                                                                                                                                                                                                                                                                                                                              | `default`, `empty`, `truncated`                       | `root`, `heading`, `link`, `linkUrl`, `code`, `inlineCode`, `codeBlock`, `codeBlockBorder`, `quote`, `quoteBorder`, `hr`, `listBullet`, `bold`, `italic`, `underline`, `strike`, `strikethrough`, `paragraph`, `list`, `item`, `marker` |
| `ProcessView`          | `controller`, `snapshot`, `status`, `state`, `output`, `outputChunks`, `entries`, `lines`, `logController`, `label`, `outputLabel`, `maxMaterialized`, `offset`, `followTail`, `paused`, `filter`, `selection`, `activeId`, `focusedId`, `selectedId`, `selectedIds`, `selectionAnchorId`, `search`, `query`, `caseSensitive`, `selectable`, `noColor`, `navigation`, `showControls`, `cancelCommandId`, `restartCommandId`, `cancelLabel`, `restartLabel`, `emptyLabel`, `loadingLabel`, `errorLabel`, `message`, `partStyles`, `columns` | `default`, `empty`, `truncated`                       | `root`, `status`, `controls`, `control`, `cancel`, `restart`, `output`, `empty`, `error`                                                                                                                                                |
| `QRCode`               | `content`, `errorCorrectionLevel`, `quietZone`, `scale`, `columns`, `fallbackContent`, `label`                                                                                                                                                                                                                                                                                                                                                                                                                                             | `default`, `empty`, `truncated`                       | `root`                                                                                                                                                                                                                                  |
| `RichText`             | `runs`, `spans`, `label`, `children`, `selectable`, `selection`, `search`                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `default`, `empty`, `truncated`                       | `root`, `content`                                                                                                                                                                                                                       |
| `RichTextBlocks`       | `blocks`, `label`, `selectable`, `selection`, `search`, `columns`, `gap`, `wrap`, `noColor`, `partStyles`                                                                                                                                                                                                                                                                                                                                                                                                                                  | `default`, `empty`, `truncated`                       | `root`, `paragraph`, `list`, `item`, `marker`, `quote`                                                                                                                                                                                  |
| `Sparkline`            | `series`, `values`, `label`, `alt`, `description`, `columns`, `width`, `min`, `max`, `mode`, `emptyLabel`, `showSummary`, `profile`, `partStyles`                                                                                                                                                                                                                                                                                                                                                                                          | `default`, `empty`, `truncated`                       | `root`, `plot`, `summary`                                                                                                                                                                                                               |
| `TerminalSurface`      | `frame`, `surface`, `scrollback`, `controller`, `state`, `status`, `error`, `label`, `loadingLabel`, `exitedLabel`, `errorLabel`, `unsupportedLabel`, `closedLabel`, `disclosure`, `columns`, `rows`, `offsetColumn`, `offsetRow`, `selection`, `focused`, `profile`, `nativeAdmission`, `forceCell`, `focusCommandId`, `copyCommandId`, `captureCommandId`, `scrollCommandId`                                                                                                                                                             | `default`, `empty`, `truncated`                       | `root`                                                                                                                                                                                                                                  |
| `Text`                 | `text`, `tone`, `weight`, `family`, `size`, `italic`, `style`                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `default`, `empty`, `truncated`                       | `root`                                                                                                                                                                                                                                  |
| `ThemePicker`          | `themes`, `selectedId`, `columns`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `default`, `selected`, `empty`                        | `root`                                                                                                                                                                                                                                  |
| `ThemePreview`         | `theme`, `environment`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `default`, `empty`, `truncated`                       | `root`                                                                                                                                                                                                                                  |
| `Transcript`           | `entries`, `records`, `controller`, `measuredScroll`, `label`, `maxMaterialized`, `offset`, `followTail`, `status`, `message`, `emptyLabel`, `loadingLabel`, `errorLabel`, `columns`, `search`, `query`, `caseSensitive`, `selection`, `activeId`, `focusedId`, `selectedId`, `selectedIds`, `selectionAnchorId`, `selectable`, `navigation`, `renderRecord`, `renderAttachment`, `groupBy`                                                                                                                                                                  | `default`, `empty`, `truncated`                       | `root`, `item`                                                                                                                                                                                                                          |

### Navigation and commands

| Component        | Props                                                                                                                                                                                                                                                                                                             | States                          | Parts                                                                    |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------ |
| `Breadcrumb`     | `items`, `label`, `currentId`, `separator`, `children`                                                                                                                                                                                                                                                            | `default`, `selected`, `empty`  | `root`, `content`, `item`                                                |
| `CommandPalette` | `items`, `inspection`, `commandRegistry`, `commandContext`, `label`, `description`, `open`, `transparent`, `query`, `placeholder`, `queryLabel`, `selectedId`, `controller`, `queryController`, `emptyLabel`, `loadingLabel`, `errorLabel`, `status`, `maxResults`, `closeCommandId`, `dismissible`, `partStyles` | `default`, `selected`, `empty`  | `root`, `query`, `list`, `group`, `item`, `shortcut`, `empty`            |
| `CompactActions` | `items`, `columns`, `rows`, `expanded`, `open`                                                                                                                                                                                                                                                                    | `default`, `focused`, `narrow`  | `root`, `item`                                                           |
| `ContextMenu`    | `columns`, `label`, `items`, `selectedId`, `open`, `emptyLabel`, `loading`, `anchorId`, `controller`, `openCommandId`, `closeCommandId`, `selectCommandId`                                                                                                                                                        | `default`, `selected`, `empty`  | `root`, `item`                                                           |
| `KeyHint`        | `route`, `routes`, `hints`, `commandId`, `label`, `description`, `protocol`, `platform`, `available`, `disabled`, `separator`, `unavailableLabel`, `maxRoutes`, `wrap`, `noColor`, `columns`, `partStyles`                                                                                                        | `default`, `empty`, `truncated` | `root`, `key`, `separator`, `unavailable`                                |
| `Keymap`         | `inspection`, `commandRegistry`, `commandContext`, `items`, `label`, `description`, `query`, `queryController`, `queryLabel`, `placeholder`, `columns`, `maxItems`, `activeOnly`, `showGroups`, `showContext`, `protocol`                                                                                         | `default`, `selected`, `empty`  | `root`, `item`                                                           |
| `List`           | `items`, `selectedId`, `navigation`, `partStyles`                                                                                                                                                                                                                                                                 | `default`, `selected`, `empty`  | `root`, `item`                                                           |
| `Menu`           | `label`, `columns`, `items`, `selectedId`, `emptyLabel`, `loading`, `navigation`, `maxVisibleItems`, `controller`, `selectCommandId`, `closeCommandId`, `dismissible`, `submenuCommandId`, `submenuCloseCommandId`, `typeahead`, `submenuDelay`, `submenuCloseDelay`, `partStyles`, `role`                        | `default`, `selected`, `empty`  | `root`, `item`                                                           |
| `Table`          | `columns`, `rows`, `viewportColumns`, `viewportRows`, `offsetColumn`, `offsetRow`, `stickyHeader`, `stickyColumns`, `fixedColumns`, `resizeCommandId`, `resizeStep`, `selectedId`, `loading`, `loadingLabel`, `partStyles`                                                                                        | `default`, `selected`, `empty`  | `root`, `header`, `body`, `row`, `cell`, `separator`, `empty`, `loading` |
| `Tabs`           | `label`, `items`, `activeId`, `columns`, `emptyLabel`, `controller`, `partStyles`                                                                                                                                                                                                                                 | `default`, `selected`, `empty`  | `root`, `tablist`, `tab`, `tabpanel`                                     |
| `Tree`           | `items`, `selectedId`, `selectedIds`, `maxVisibleItems`, `controller`, `partStyles`                                                                                                                                                                                                                               | `default`, `selected`, `empty`  | `root`, `node`, `disclosure`, `indent`, `icon`, `label`, `empty`         |

### Forms and controls

| Component          | Props                                                                                                                                                                                                                                                                                      | States                           | Parts                                                                                                                        |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `Button`           | `children`, `label`, `variant`, `disabled`, `partStyles`                                                                                                                                                                                                                                   | `default`, `focused`, `disabled` | `root`, `content`                                                                                                            |
| `Checkbox`         | `label`, `checked`, `defaultChecked`, `indeterminate`, `disabled`, `loading`, `error`, `noColor`, `columns`, `unicodeProfile`, `commandId`, `partStyles`                                                                                                                                   | `default`, `focused`, `disabled` | `root`, `content`                                                                                                            |
| `Combobox`         | `items`, `selectedId`, `query`, `open`, `loading`, `error`, `disabled`, `controller`, `queryController`, `maxVisibleItems`, `freeForm`, `autocomplete`, `partStyles`                                                                                                                       | `default`, `selected`, `empty`   | `root`, `query`, `input`, `content`, `item`, `empty`, `loading`, `error`, `popover`, `panel`, `backdrop`                     |
| `Composer`         | `value`, `status`, `loading`, `submitKeyboardRoutes`, `partStyles`                                                                                                                                                                                                                                                 | `default`, `focused`, `disabled` | `root`, `editor`, `actions`, `status`, `tools`, `tool`, `attachments`                                                        |
| `Editor`           | `label`, `value`, `placeholder`, `disabled`, `height`, `columns`, `saveCommandId`, `cancelCommandId`, `loading`, `status`, `statusMessage`, `error`, `controller`, `cursor`, `selectionStart`, `selectionEnd`, `selection`                                                                 | `default`, `focused`, `disabled` | `root`                                                                                                                       |
| `Form`             | `children`, `label`                                                                                                                                                                                                                                                                        | `default`, `focused`, `disabled` | `root`, `content`                                                                                                            |
| `FormField`        | `children`, `label`, `description`, `help`, `required`, `error`, `warning`, `success`, `pending`, `invalid`, `disabled`, `partStyles`                                                                                                                                                      | `default`, `focused`, `disabled` | `root`, `label`, `control`, `description`, `help`, `error`, `warning`, `success`, `pending`                                  |
| `Input`            | `value`, `placeholder`, `multiline`, `cursor`, `selectionStart`, `selectionEnd`, `selection`, `label`, `disabled`, `readOnly`, `error`, `invalid`, `controller`, `partStyles`                                                                                                              | `default`, `focused`, `disabled` | `root`, `input`                                                                                                              |
| `Radio`            | `label`, `checked`, `selected`, `disabled`, `loading`, `error`, `columns`, `unicodeProfile`, `commandId`, `value`                                                                                                                                                                          | `default`, `focused`, `disabled` | `root`                                                                                                                       |
| `RadioGroup`       | `items`, `selectedId`, `label`, `orientation`, `columns`, `disabled`, `loading`, `navigation`, `partStyles`                                                                                                                                                                                | `default`, `selected`, `empty`   | `root`, `group`, `item`, `indicator`, `label`                                                                                |
| `SecretInput`      | `label`, `value`, `placeholder`, `disabled`, `error`, `controller`, `revealed`, `revealMode`, `revealCommandId`, `allowCopy`, `allowCut`, `copyCommandId`, `cutCommandId`, `maxLength`, `mask`, `columns`, `unicodeProfile`, `cursor`, `selectionStart`, `selectionEnd`, `selection`       | `default`, `focused`, `disabled` | `root`                                                                                                                       |
| `SegmentedControl` | `items`, `activeId`, `orientation`                                                                                                                                                                                                                                                         | `default`, `selected`, `empty`   | `root`, `item`                                                                                                               |
| `Select`           | `label`, `items`, `selectedId`, `selectedIds`, `selectionMode`, `multiple`, `open`, `placeholder`, `emptyLabel`, `maxVisibleItems`, `typeahead`, `clearable`, `clearCommandId`, `error`, `disabled`, `controller`, `openCommandId`, `closeCommandId`, `selectCommandId`, `partStyles`      | `default`, `selected`, `empty`   | `root`, `trigger`, `triggerContent`, `content`, `clear`, `popover`, `panel`, `options`, `item`, `group`, `backdrop`, `error` |
| `Slider`           | `value`, `defaultValue`, `min`, `max`, `step`, `label`, `disabled`, `loading`, `error`, `noColor`, `columns`, `width`, `showValue`, `commandId`, `decreaseCommandId`, `increaseCommandId`, `minCommandId`, `maxCommandId`, `setCommandId`, `trackCommandId`, `dragCommandId`, `partStyles` | `default`, `focused`, `disabled` | `root`, `track`, `fill`, `thumb`, `value`                                                                                    |
| `Switch`           | `label`, `checked`, `defaultChecked`, `disabled`, `loading`, `error`, `noColor`, `forceCell`, `reducedMotion`, `columns`, `unicodeProfile`, `commandId`, `partStyles`                                                                                                                      | `default`, `focused`, `disabled` | `root`, `track`, `thumb`, `label`                                                                                            |

### Overlays

| Component | Props                                                                                                                                               | States                           | Parts                                                                     |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------- |
| `Dialog`  | `children`, `open`, `modal`, `dismissible`, `closeOnEscape`, `closeOnOutsideClick`, `title`, `descriptionContent`, `close`, `partStyles`            | `default`, `focused`, `disabled` | `root`, `overlay`, `content`, `backdrop`, `title`, `description`, `close` |
| `Drawer`  | `children`, `label`, `open`, `columns`, `invokerId`, `side`, `size`, `panelWidth`, `rows`, `motion`, `reducedMotion`, `remoteSession`, `partStyles` | `default`, `focused`, `disabled` | `root`, `content`, `backdrop`                                             |
| `Popover` | `children`, `open`, `role`, `partStyles`                                                                                                            | `default`, `focused`, `disabled` | `root`, `content`, `backdrop`                                             |
| `Sheet`   | `children`, `open`, `side`, `size`, `rows`, `motion`, `reducedMotion`, `remoteSession`, `partStyles`                                                | `default`, `focused`, `disabled` | `root`, `content`, `backdrop`                                             |

### Feedback and status

| Component       | Props                                                                                                                                                                             | States                                   | Parts                                                                       |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | --------------------------------------------------------------------------- |
| `Accordion`     | `items`, `expandedIds`                                                                                                                                                            | `default`, `selected`, `empty`           | `root`, `item`                                                              |
| `Alert`         | `message`, `tone`, `label`                                                                                                                                                        | `default`, `loading`, `failure`          | `root`                                                                      |
| `Badge`         | `children`, `label`, `count`, `maxCount`, `tone`, `status`, `variant`, `removable`, `disabled`, `focusable`, `noColor`, `partStyles`                                              | `default`, `loading`, `failure`          | `root`, `icon`, `label`, `count`, `remove`                                  |
| `ConfirmDialog` | `message`, `open`, `severity`                                                                                                                                                     | `default`, `loading`, `failure`          | `root`                                                                      |
| `Divider`       | `orientation`, `length`, `columns`                                                                                                                                                | `default`, `loading`, `failure`          | `root`                                                                      |
| `EmptyState`    | `label`, `message`, `description`, `partStyles`                                                                                                                                   | `default`, `loading`, `failure`          | `root`                                                                      |
| `FailureState`  | `label`, `message`, `description`, `partStyles`                                                                                                                                   | `default`, `loading`, `failure`          | `root`                                                                      |
| `Gauge`         | `value`, `min`, `max`, `range`, `label`, `description`, `orientation`, `columns`, `width`, `showValue`, `tone`, `thresholds`, `threshold`, `noColor`, `reducedMotion`, `noMotion` | `default`, `loading`, `failure`          | `root`                                                                      |
| `LoadingState`  | `label`, `message`, `description`, `partStyles`                                                                                                                                   | `default`, `loading`, `failure`          | `root`                                                                      |
| `Meter`         | `value`, `min`, `max`, `label`, `columns`, `width`, `unit`, `showValue`                                                                                                           | `default`, `loading`, `failure`          | `root`                                                                      |
| `Pagination`    | `page`, `pageCount`, `label`, `columns`, `disabled`, `showEdges`, `selectCommandId`, `previousCommandId`, `nextCommandId`, `firstCommandId`, `lastCommandId`                      | `default`, `selected`, `empty`           | `root`                                                                      |
| `Progress`      | `value`, `min`, `max`, `indeterminate`, `label`, `description`, `orientation`, `columns`, `width`, `showValue`, `frame`, `animated`, `reducedMotion`, `noMotion`, `noColor`       | `default`, `loading`, `failure`          | `root`                                                                      |
| `Spinner`       | `label`, `active`, `frame`, `frames`                                                                                                                                              | `default`, `loading`, `failure`          | `root`                                                                      |
| `StatusBar`     | `items`, `label`, `separator`, `emptyLabel`, `compact`, `columns`, `noColor`, `left`, `center`, `right`, `partStyles`                                                             | `default`, `loading`, `failure`          | `root`, `left`, `center`, `right`, `item`, `value`, `separator`, `overflow` |
| `StatusState`   | `kind`, `label`, `message`, `description`, `partStyles`                                                                                                                           | `default`, `empty`, `loading`, `failure` | `root`, `message`, `description`                                            |
| `Toast`         | `message`, `tone`, `label`, `open`, `dismissible`, `reducedMotion`, `partStyles`                                                                                                  | `default`, `loading`, `failure`          | `root`, `content`, `title`, `message`, `description`, `dismiss`             |
| `ToastStack`    | `items`, `columns`, `emptyLabel`, `reducedMotion`, `partStyles`                                                                                                                   | `default`, `loading`, `failure`          | `root`, `item`, `toast`, `content`, `dismiss`                               |
| `Tooltip`       | `content`, `label`, `open`, `controller`, `reducedMotion`, `children`                                                                                                             | `default`, `focused`, `disabled`         | `root`, `content`                                                           |

### Agent workflow

| Component             | Props                                  | States                          | Parts          |
| --------------------- | -------------------------------------- | ------------------------------- | -------------- |
| `AgentStream`         | `entries`, `status`, `followTail`      | `default`, `loading`, `failure` | `root`, `item` |
| `ApprovalQueue`       | `requests`, `maxVisible`, `emptyLabel` | `default`, `loading`, `failure` | `root`         |
| `PromptCompletion`    | `items`, `open`, `columns`             | `default`, `selected`, `empty`  | `root`, `item` |
| `PromptHistory`       | `entries`, `open`, `columns`           | `default`, `selected`, `empty`  | `root`, `item` |
| `PromptTools`         | `completion`, `history`                | `default`, `loading`, `failure` | `root`         |
| `QuestionQueue`       | `pending`, `history`, `columns`        | `default`, `loading`, `failure` | `root`         |
| `StructuredToolParts` | `parts`, `entries`, `followTail`       | `default`, `loading`, `failure` | `root`, `item` |
| `WhichKey`            | `inspection`, `prefix`, `columns`      | `default`, `selected`, `empty`  | `root`         |

### Data and documents

| Component                              | Props                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | States                                               | Parts                                     |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | ----------------------------------------- |
| `DataGrid`                             | `columns`, `rows`, `source`, `dataSource`, `queryResource`, `viewportColumns`, `label`, `filterQuery`, `filterColumnIds`, `sortColumnId`, `sortDirection`, `sort`, `filter`, `sorts`, `filters`, `state`, `sortCommandId`, `renderFilter`, `filterContent`, `transformRows`, `renderCell`, `offsetColumn`, `queryOffset`, `sourceOffset`, `offsetRow`, `selectedId`, `activeId`, `activeRowId`, `maxMaterializedRows`, `maxVisibleRows`, `maxVisibleItems`, `rowCommandId`, `loadingLabel`, `errorLabel`, `emptyLabel`, `navigation`, `controller`, `columnModel`, `columnState`, `initialColumnState`, `columnResizeCommandId`, `columnResizeStep` | `default`, `selected`, `empty`, `loading`, `failure` | `root`, `item`                            |
| `DataGridColumnHeader`                 | `column`, `viewportColumns`, `compact`, `disabled`, `focusable`, `resizeCommandId`, `resizeStep`, `label`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | `default`, `focused`, `disabled`, `narrow`           | `root`, `content`, `resizeHandle`         |
| `DocumentEditor`, `DocumentEditorView` | `controller`, `viewport`, `selection`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | `default`, `focused`, `disabled`                     | `root`                                    |
| `VirtualizedList`                      | `source`, `viewport`, `renderItem`, `selection`, `selectionController`, `activeId`, `focusedId`, `selectedIds`, `selectionAnchorId`, `partStyles`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `default`, `selected`, `empty`                       | `root`, `viewport`, `item`, `placeholder` |

## Focused recipes and ownership boundaries

### Layout and generic cell composition

`Grid` arranges visual regions in bounded terminal-cell tracks; it is not a
data table. Numeric tracks are fixed cells and fraction tracks share the
viewport. `items` accepts one-based `GridItem` placements and bounded spans:

```tsx
import { Grid, Text } from "@sytui/react";

const dashboard = (
  <Grid
    label="dashboard"
    columns={[8, 8]}
    rows={[3, 3]}
    gap={1}
    viewportColumns={20}
    items={[
      { row: 1, column: 1, children: <Text text="Jobs" /> },
      { row: 2, column: 1, columnSpan: 2, children: <Text text="Activity" /> },
    ]}
  />
);
```

Use [`sytui` facade](facade.md) for app lifecycle and
[responsive layout](../guides/responsive-layout.md) for measured shell recipes.

`CenteredStage` centers caller-owned content inside a bounded terminal-cell
stage. Its `maxWidth` defaults to 80 cells and falls back to the full viewport
for narrow terminals; the stage preserves the caller's `label`, `id`, and
semantic `region` boundary.

### Controls and forms

`Input`, `Editor`, `Composer`, `Select`, `Combobox`, `RadioGroup`, `Slider`, and
`DocumentEditor` keep retained state in caller-owned controllers. `Button`,
`Checkbox`, `Radio`, `Switch`, and `SegmentedControl` expose the same semantic
action boundary to keyboard and pointer routes. Start with the
[forms and editor recipe](../guides/forms-editor.md); use the
[controller reference](controllers.md) for retained state and action dispatch.

### Overlays and feedback

`Dialog`, `Drawer`, `Sheet`, and `Popover` are controlled by `open`; they do not
own application state. `Alert`, `ConfirmDialog`, `Toast`, `ToastStack`,
`StatusState`, `EmptyState`, `LoadingState`, and `FailureState` keep status
visible without implying that an action completed. `Progress`, `Gauge`,
`Meter`, `Spinner`, `Divider`, `Badge`, `Pagination`, `Accordion`, and
`Tooltip` are bounded feedback or utility surfaces. Use the
[navigation and overlays recipe](../guides/navigation-overlays.md) and the
[animation and motion recipe](../guides/animation-and-motion.md) for command,
dismissal, and reduced-motion behavior.

Use `StatusState` with `kind: "empty" | "loading" | "failure"` when one
caller-owned surface transitions between lifecycle messages. The
`EmptyState`, `LoadingState`, and `FailureState` helpers select the matching
kind while accepting the same `label`, `message`, `description`, and
`partStyles` fields.

### Process and terminal surfaces

`ProcessView` is observational: pass a caller-owned `ProcessSessionController`
snapshot or already-drained output. It renders lifecycle status, bounded output,
and cancel/restart commands but never starts, stops, drains, or supervises a
process. `TerminalSurface` presents a caller-owned bounded child `CellFrame` or
`CellSurface` and optional scrollback. It never parses a PTY, owns a child
process, emits parent terminal protocol bytes, or replaces host lifecycle.
Input, resize, copy, cleanup, and native admission remain explicit host or
controller boundaries. Unsupported admission retains the labelled fallback.

### Content, agents, and data

`Markdown`, `RichText`, `RichTextBlocks`, `CodeBlock`, `Diff`, `Transcript`, and
`LogViewer` keep bounded source text on the terminal-native path. `Chart`,
`Sparkline`, `Image`, `Avatar`, `Inspector`, `ThemePreview`, and
`ThemePicker` expose semantic summaries or fallbacks for constrained hosts.
`AgentStream`, `StructuredToolParts`, `ApprovalQueue`, `QuestionQueue`,
`PromptCompletion`, `PromptHistory`, `PromptTools`, and `WhichKey` project
caller-owned workflow state. Use [rich content](../guides/markdown-code-transcript.md),
[large data](../guides/tables-virtualization.md), and
[testing](testing.md) for bounded streams, query resources, and deterministic
inspection.

`DataGrid` owns tabular semantics and supports eager rows or a bounded source;
`VirtualizedList` owns indexed windows; `DocumentEditor` consumes a retained
document controller. Do not substitute `Grid` for `DataGrid`, and do not put
process supervision or terminal ownership in a catalogue component.

## Related local reference

- [Facade and application boundary](facade.md)
- [Controllers, actions, and retained state](controllers.md)
- [Deterministic testing and visual inspection](testing.md)
- [Stability and release terminology](stability.md)
