# Changelog

All notable changes to SyTUI are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## Unreleased

### Breaking changes

- The core contract `sytui.core` is 0.16, and `ExtensionManifest` and the stylesheet packet are gone. Native packages built for 0.15 are refused: install matching package versions.
- Tailwind breakpoints use two columns per rem: `sm:` starts at 80 columns and `md:` at 96. Check screens that rely on a breakpoint and use a smaller one where needed.
- `ch` is the width of a column on both axes, so `h-[3ch]` is half as many rows as before and `translate-y` in `ch` moves half as far. Use `lh` for rows.
- Fixed widths follow the terminal's real cell proportions: `w-md` is 62 columns at a 9 by 20 cell instead of 56. Use `ch` where you need an exact column count.
- Text and inline elements of a block share its lines, as in a browser, so two or more `span`, `text`, `a`, `Label`, `Icon`, `Badge`, `Chip`, `Button`, `Spinner`, `Link`, `Checkbox` or `Switch` directly in a plain `div` no longer stand on rows of their own. Stack them with `flex flex-col` or `block`.
- `overflow-hidden` boxes ignore the wheel and the scroll keys, and content before a scroller's start cannot be reached. Use `overflow-y-auto` where a box should scroll; `scrollTo` still works.
- A box with `overflow-y-auto` also scrolls sideways when its content is too wide. Add `overflow-x-hidden` or let the content wrap.
- `flex-col-reverse` scrollers open at the newest row and stay there. Remove code that scrolled them to the end.
- `h-fit`, `h-min` and `h-max` no longer stretch, and `items-baseline` aligns a box without text by its bottom edge. Use `h-full` or set the alignment you want.
- A positioned box paints above its plain siblings, as in a browser, so a fill written before its text covers the text. Give the text `relative`.
- A fixed width or height shrinks in a row or column that is too small, as in a browser. Add `shrink-0` to keep it.
- A string `className` on a library component adds to its default classes instead of replacing them. To replace them, pass a function (`className={() => "..."}`); `python3 scripts/string-classes.py SRC --fix`, from the SyTUI repository, rewrites a source tree to keep its screens as they were.
- The control sizes are `small`, `default`, `large` and `icon`: rename `sm`, `md` and `lg`. Controls of one size share one height and are lower on pixel terminals, and `Input` is a box around its text field.
- `CodeBlock`'s `copyLabel` and `copyIcon` receive the copy state (`idle`, `copied`, `sent` or `failed`) instead of a boolean, and `copyIcon` returns a React node. Update custom functions.
- `ToggleButton` reports `aria-pressed`, or `aria-checked` in a single-selection group, instead of `aria-selected`. Update tests that look for selected toggles.
- `TagGroup` wraps focus from the last tag to the first by default. Pass `shouldFocusWrap={false}` for the old behaviour.
- `Image` and `Canvas` without `cellFallback` draw in block glyphs on a terminal without graphics instead of showing `alt`. Pass `cellFallback` to show text.
- Enter on a collection item that has an action runs only the action and no longer selects the item. Select with Space or Ctrl+Space.
- An upper-case letter in a key binding or key event means Shift plus the letter, so a binding on `g` no longer fires for Shift+G. Bind `G` for that.
- One name per key: Shift+Tab is `Tab` with `shift` (no `Previous`), and keypad keys have their main names with `location: "numpad"` (no `kp-` names except `kp-begin`). Update key checks.
- `mod` in a binding is Ctrl on Linux and Windows and Command (`super`) on macOS, where many terminals keep Command for themselves; it was `meta`. Write `meta` where you meant it.
- A keymap in which one route is a prefix of another, such as `ctrl+k` beside `ctrl+k ctrl+s`, fails to compile. Change a binding or pass `prefixConflicts: "diagnose"`.
- A keymap is refused for an unknown key name and for `ctrl-k`, `C-k` or `^k`, and `run()` refuses an option it does not have. Fix the name the error gives.
- The error codes `SYTUI_KEYMAP_PARSE_FAILED`, `SYTUI_KEYMAP_TIMING_CHANGED` and `SYTUI_SSH_RESIZE_UNAVAILABLE` are gone. Remove checks for them.
- A chord's `transportTimeoutMs` defaults to 1000 ms instead of following `timeoutMs`. Set it to keep the old value.
- An app ended by an error prints why and exits with status 1, also with `advanced.interrupts.enabled: false`. Check scripts that relied on ignored failures.
- A second `run()` on a terminal that already has an app throws. Close the first app before starting another.
- On the alternate screen, stdout writes are held and printed after the app leaves it. An app that writes its own escape codes needs `advanced.externalOutputMode: "passthrough"`, or `writeSequence` for OSC strings.
- `screenMode: "main-screen"` is refused with a message before the terminal is touched. Use the alternate screen or `"split-footer"`.
- In split-footer mode, mouse capture defaults to `"passthrough"`. Set `advanced.mouseCapture` to take the mouse.
- `file:` addresses are no longer written as links. Set `SYTUI_FILE_LINKS=1` to link local files.
- `assessStyleContrast` returns `readable: null` instead of `true` when it cannot compute a ratio. Handle `null`.
- Ctrl+Z suspends a full app when no handler takes the key; a focused text field keeps it for undo.
  Handle the key and call `preventDefault()` to keep the app in the foreground.
- `app.suspend()` throws when a custom `jobControlSource` is given without `jobControlStop`. Pass both.
- Leading, repeated and trailing spaces collapse in text beside inline elements. Keep them with `whitespace-pre`.
- Width, height and `text-center` have no effect on an inline `span` or `text`. Add `block` or `inline-block`.
- `input` and `textarea` stay on the line of the text around them and are 20 columns wide unless a class sizes them. Use `w-full` to fill the row.
- The class maps of `CodeBlock` and `DiffView` have no `tokenWrapped`. Use `codeWrapped`.
- `SYTUI_LINEAR` with a value other than `1`, `0`, `true` or `false` is now an error; before, `true` was ignored without a word.
- Tab passes every control in a table cell, not only buttons, so a table is one Tab stop; reach the controls with the arrow keys.
- The contrast helpers read `red`, `yellow`, `blue` and other bare names as CSS colours; use `ansi16:red` for the terminal's colour. They also read hue units, `hwb()`, `lab()` and `lch()`.
- Items in a flex box that clips or scrolls shrink when space is short, as in a browser. Add `shrink-0` to keep a size.
- An item with a percentage size no longer gets smaller than its content. Add `min-w-0` or `min-h-0` to allow it.
- `break-words` no longer lets a flex item get narrower than its longest word. Use `min-w-0` or `wrap-anywhere`.
- `DIFF_VIEW_DEFAULTS.emptyLabel` is removed; the `emptyLabel` prop stays.
- Remove `rtl:flex-row-reverse` where it mirrored a row; the row now reverses twice.
- A `SearchField` with `onSubmit` no longer submits its `Form` on Enter. To keep that, call `submit()` of `FormStateContext` from `onSubmit`.
- `toIntrinsicProps`, `dataAttrs`, `useStepperRepeat` (with its types and constants) and `createSlotContext` are no longer exported. For a slot context use `createContext<ContextValue<Props, Ref>>(null)`; write `data-*` props or a timer yourself for the others.
- a keymap command or layer with an unknown field is refused; remove or respell the field.

### Added

- `sytui test` bundles and runs TypeScript tests, and `sytui editor-css` writes a stylesheet for Tailwind class completion.
- `@synthryn/sytui/lint`, a plugin for oxlint and ESLint with class, focus, keymap and component rules.
- `sytui starter --template chat|logs|settings` writes a tested example app, and new projects get `dev`, `lint` and `check` scripts, agent notes and the SyTUI skill.
- `@synthryn/sytui/bundler` with `writeRuntimeAssets`, which makes a bundled application run from its output directory. A bundler now takes unbundled modules and drops the ones an app does not use.
- Testing: `expectUsable`, queries by test id with their laid-out boxes, `AllBy` and focus queries, paste, tap, sideways `user.scroll`, ANSI and HTML output, cell colours, real-time waiting, and component timers in `user.advanceTime`.
- Every package entry loads with `require()`, and the package imports under Deno.
- Native packages for Alpine/musl Linux (x64) and Windows (x64).
- A Node newer than the tested range runs with a warning instead of being refused, and the native packages no longer declare `engines`, so an install on an unsupported Node is repaired by switching Node.
- The npm package ships the documentation, `llms.txt`, the agent skill and the examples.
- New guides for CSS, debugging, CI testing, running other programs, updating from outside React, serving over SSH and moving from Ink or the web, and a [threat model](docs/threat-model.md).
- A linear mode for screen readers: `run({ linear: true })` or `SYTUI_LINEAR=1`. It takes keys and echoes the focused text field, with passwords hidden.
- `SYTUI_SCREEN_READER=1` draws everything as terminal text with ASCII borders and no animation.
- `Chip`, `Notice`, `EmptyState`, `ResizablePanelGroup`, `Sidebar`, `TokenField`, `HoverCard` and `Pagination` components, and a `warning` theme colour.
- `Badge`, `Card` with its header, title, description, content and footer, and `DialogHeader`, `DialogDescription` and `DialogFooter`.
- `ErrorBoundary` component, and the `run` options `onError`, `strictHandlers` and `advanced.interrupts.failures`.
- `ScrollPanel`, a scrolling column with a thumb that can be dragged, with `useScrollPanelWidth`; `Spinner`; `Skeleton`; and a moving indeterminate `ProgressBar`.
- `ContextMenuTrigger`; submenus open on hover.
- `ColumnResizer`, `Column defaultWidth`, `Table onResize` and `size`: resize table columns by dragging or with Shift+Left and Shift+Right.
- `Select` takes a function child, `Input` takes `maxLength`, `Canvas` takes `fit="contain"` to keep circles round, `CodeBlock` takes `tabSize`, and `DateField` and `TimeField` take increment and decrement buttons.
- `Checkbox`, `Switch`, `RadioGroup` and `NumberField` take part in forms.
- Calendar ranges can be selected by dragging, and a `Chart` without a width fills its container.
- Diffs list renamed, binary and mode-only files, mark changed words, note a missing final newline, and wrap long lines with `wrap`.
- `Markdown` draws footnotes, links localhost and email addresses, sizes table columns by content and stacks a table too wide for the screen. Capped code blocks can be opened, and clipped code lines end in an ellipsis.
- The command palette shows results from every source and supports a debounce and hover focus.
- Apps can supply the words components use, and POSIX and system locales are read.
- `Link` takes `href`, which the terminal can open; where text is drawn as pixels a press opens it.
- `cn` and `variants` join classes so that a later one replaces an earlier one that sets the same thing.
- `run(<App />, { density })` and `--density` choose how parts of a cell round.
- `tailwind: { preflight: true }` drops the default look of plain HTML tags and uses the theme's border, background and text colours.
- Tailwind variants `cell:` and `pixel:` follow the drawn route, and `open:`, `enabled:`, `only:`, `vi` and `vb` work. Grid lines can be counted from the end, and attribute variants match empty and multi-word values.
- `nth-*:` and `nth-last-*:` variants, attribute `^=`, `$=` and `*=`, `required:`, `optional:`, `read-only:` and `placeholder-shown:`, container queries from CSS, and the `transition` shorthand with `animation-delay`.
- Scrolling boxes scroll sideways, a focused scroller pages with Space, and `scroll-m*`, `scroll-p*`, `overscroll-*`, `snap-*` and `overflow-anchor` work. A side given to `scrollIntoView` as `margin` or `padding` replaces the class for that side.
- Grids accept `auto-fill`, `auto-fit` and named areas and lines; `w-min`, `w-max`, `w-fit`, `safe` alignment, `vmin` and `vmax` work.
- `background-clip` boxes, percentage and large radii, repeating and sized radial gradients, `tabular-nums`, and `decoration-double`, `-wavy`, `-dotted` and `-dashed` on terminals that support them and in pixel text.
- Logical edges and text alignment follow the reading direction, and checkbox, switch and radio rows mirror right to left.
- `notify` rings the bell where the terminal shows no notification (`bell` setting, on by default).
- `useTerminalProgress()` and `terminalProgress` on the app report progress to the terminal.
- `withTerminal` on the app and `useApp()` gives the terminal to another program, such as `$EDITOR` or a pager, and draws the app again when it is done.
- `useProgramStatusSupport()` and `programStatusSupport` on the app ask the terminal whether it keeps the status a program reports with `OSC 7501`.
- `useTerminalColors()` and `terminalColors` on the app read the terminal's own foreground, background and first sixteen palette colours.
- `writeSequence` on the app and `useApp()` sends the app's own OSC strings in order with frames.
- `setMouseReporting` on the app and `useApp()` hands the mouse back to the terminal and takes it again while the app runs.
- Split-footer options `footerAnchor`, `footerMaxHeight`, `exitFooter`, `shellIntegration`, `resizeScrollback` and `resizeScrollbackLimit`, a footer one row high, `<Scrollback mark>`, and `setWorkingDirectory` on `useApp()`.
- `TerminalSurface` has `onTitle`, `onBell`, `onClipboardWrite` and `onError`, scrolls back with the wheel, and tells its program whether the app is light or dark.
- `useClipboard().read({ localHelper: true })` asks a program of the local machine (`wl-paste`, `xclip`, `pbpaste`, PowerShell) where the terminal offers no clipboard read.
- `select()` and `setSelectionRange(start, end)` on the ref of an input select its text.
- `ref.focus({ preventScroll: true })`, `scrollTo` and `scrollBy` on both axes, `autoFocus` on HTML elements, and `terminalSafe` for text from outside.
- `useFocusRequest` moves focus by element `id`, and `isFocusVisible` turns on when the user switches to the keys.
- `assessThemeContrast(theme)` checks the colour pairs of a theme.
- Pointer events report held `buttons` and a `clickCount`; `onDoubleClick`, `onContextMenu` and `onAuxClick` are new; press and key events have `shiftKey`, `ctrlKey`, `altKey` and `metaKey`, and hover events `pointerType`.
- Where the terminal reports the mouse in pixels (mode 1016), sliders, colour areas and small targets follow the pointer within a cell, and pointer events carry `columnFraction` and `rowFraction`.
- In a text field a click places the caret, a drag selects, a double click selects a word and a triple click a line, and typing replaces the selection. Ctrl+click extends a selection, and the wheel scrolls a `TextArea`.
- `onPaste` on an input receives the whole paste before it is inserted and can take it over; `onInputCut` reports text a field or the 4 MiB paste limit dropped, with a default notice; `rawPaste` keeps a field's pasted text as it arrived.
- In terminals that take pointer shapes, the pointer is a hand over a link or button, a beam over a text field and "not allowed" over a disabled control; every `cursor-*` class sets it.
- `SYTUI_SHIFT_CLICK=1` asks the terminal for Shift+click, which otherwise stays with the terminal's own selection.
- Key events carry `shortcutKey`, the key to compare with your own shortcuts: the US key at the pressed position when a modifier other than Shift is held on a non-Latin layout.
- `SYTUI_ESCAPE_TIMEOUT_MS` sets how long a lone Escape waits for the rest of a key sequence, for slow SSH links.
- The terminal window's focus is followed: `onFocus` receives its reports, `notify` stays quiet while the window has the focus (`always: true` sends anyway), animations slow down in a background window, and hover ends when it loses the focus.
- On Windows the mouse and bracketed paste are requested by default, and an app follows a window resize in Windows Terminal and WezTerm.
- A guide with three complete apps: a to-do list, a chat and a dashboard.
- `display: inline`, `inline-block` and `inline-flex` place an element in the line of text around it.
- `ScrollPanel` takes `autoFocus`; the focused panel scrolls with the keys.
- Cell charts draw in sextants (`mode="sextants"`), by default on terminals known to draw them.
- Right-to-left layout: `dir="rtl"`, CSS `direction` and a right-to-left locale mirror flex rows, grid columns, logical sides and alignment, and mixed text stands in the order a browser gives it.
- `tailwind: { preset: "web" }` mounts a page written for a browser with its HTML tags and classes.
- The `required` attribute type-checks on HTML form elements.
- `layout: "pixels"` (or `SYTUI_LAYOUT=pixels`) places boxes at their CSS pixels where Kitty graphics draw the text. The default stays whole cells.
- With `layout: "pixels"`, `font-mono` text stands where its box is. Clicks, drags and the pointer shape follow a box or popup to its last pixel. Code keeps the terminal's cells.
- `pixelRect` on `onFrameAccessibility` nodes and `getByTestId` matches: the box in device pixels, or `null` with the cell layout.
- `@synthryn/sytui/testing/pixels`: `capture` runs an app behind a scripted Kitty terminal, `pixelGolden` and `diffPixels` compare its pictures, `renderToSvg` writes them. It needs the optional peer `node-pty` and does not run on Windows.
- `SYTUI_SETTLED_FD=N`: the app writes `settled` to that file descriptor once its first screen is final.
- `SYTUI_HIDDEN_TEXT=1` puts the words of text drawn as pictures into the cells under them, unseen, so Kitty's own selection and copy find them. Off by default, needs Kitty 0.40 or newer, never inside tmux.
- `render()` of `@synthryn/sytui/testing` takes `renderer: "kitty"` to test `pixel:` classes and code for the pixel route without a terminal.
- `SidebarItem` accepts an `Icon`.
- `usePixelLayout()`, true when the app lays out in device pixels.
- Linear mode says the highlighted row, with its state and place ("Banana, 2 of 7"), while a field or list keeps the focus. For rows of your own, set `aria-activedescendant` on the focused element and `role="option"`, `aria-posinset` and `aria-setsize` on the rows.
- Linear mode says slider values, mixed, required, read-only, current, level and place, and an invalid field with its error.
- Items of `ListBox`, `Menu`, `Tabs`, `GridList` and `TagGroup` publish their place in the set.
- `Image` and `Canvas` can take their size from the layout: `bounds`, `width` and `height` are optional, and `Canvas` has `onLayoutChange`. A chart series may leave out its `id`.
- `ResizablePanelGroup` takes `sizes`, a `ResizablePanel` can be `collapsible`, and a double click on a handle restores the default sizes.
- `Chip` and `Notice` accept `id`, `ref`, `aria-label` and data attributes.
- `MARKDOWN_CLASSES.alignStart`, and the notes of `DiffView` in every shipped language.
- `Switch` takes `isInvalid`, with `data-invalid` and a render value.
- Showcase pages show every size and state, with grids for `HoverCard`, `ResizablePanelGroup`, `Sidebar` and `TokenField`, and an `ErrorBoundary` page.
- the types `Key`, `Selection` and `DirectKeyEvent`, and a list of every public name in the reference.
- `ColorField` takes part in a `Form` with `name` and `validationBehavior`.
- the theme colours `code-keyword` and `code-number`; unset, they follow `ring` and `warning`.
- the caret shapes `caret-bar`, `caret-block` and `caret-underscore`, and caret colours in text mode.
- calendar cells carry `data-chosen` where they take the fill of a choice.
- the error code `SYTUI_HOST_OUTPUT_FAILURE` names a write that the output refused, such as a full disk.
- terminal progress shows in Kitty 0.47 and newer.
- `sytui dev` in tmux says how to turn pictures on.

### Changed

- `sytui dev` keeps state across saves with Fast Refresh, stays up after an error or a native crash, and keeps the running app when an edit has a syntax error. It limits V8's young generation to use less memory.
- `run(<StrictMode>…)` runs effects twice on the first mount.
- Text, links, code and bold or italic runs in a paragraph, list item, heading, table cell or `div` wrap together word by word; copying keeps the space between styled words, and a link on two lines stays one link.
- Borders of 2px or more are heavy lines on cells, touching cell borders join, cell shadows end in half cells, and linear gradients show two colours per cell.
- `translate` moves boxes by whole cells on cell terminals.
- A transition takes its own duration, delay and curve per property, `linear()` and overshooting curves work, and it starts when its first frame is drawn.
- A closing `Sheet` stays until its slide has ended, on cell terminals too.
- `inline-block`, `inline-flex`, `inline-grid` and `w-fit` are as wide as their content.
- A closed `Select` steps through its options with Left and Right, and Space opens it after a typed letter unless it continues an option's name.
- An empty required date or colour field is judged only after an edit.
- Lists scroll to their focused row only when the keys or the program move focus; hovering scrolls nothing.
- `ToggleButtonGroup` is one Tab stop and the arrow keys move between its buttons. In single mode it is a `radiogroup` of `radio`s.
- Table rows are compact, and a table is one Tab stop whose arrow keys reach controls in cells.
- Tab into a list whose selection follows focus selects the focused item when nothing is selected.
- Ctrl+Space toggles the focused collection item in the selection.
- Selectable menu items also run their action.
- Markdown links are not Tab stops when the document has no `onOpenLink`.
- Tab in an open menu closes it and moves on; in an open select it also chooses the focused option.
- The first Tab or Shift+Tab on a control that has never shown `focus-visible`, such as the one that holds focus at start, shows it there and moves nothing; the next one moves on.
- `app.setKeymap` accepts a keymap with another chord time-out and applies it at once. A time-out of `0` waits for the next stroke.
- `ctrl+k` in a keymap means Ctrl+K, whatever the letter's case, `plus` names the `+` key, `ctrl` works in object form and a command may have no keys.
- Bracketed paste and the enhanced keyboard flags are on whenever the app owns input, also with mouse tracking off.
- Pasted text is normalised (line endings become LF, control characters are removed, single-line inputs take line breaks as spaces and lose surrounding ones), one paste may be 4 MiB, and malformed UTF-8 arrives as U+FFFD.
- `parsePastedPaths` reads Windows, UNC and escaped forms correctly, and `receivePaste` reads one unquoted path per line when the files exist.
- Selected text takes the theme's `--color-selection` and `--color-selection-foreground` colours, on cells and on pixels, and keeps bold and italic. Inverse video is used only without colours.
- `type="password"` on `Input` and `<input>` draws bullets, copies nothing and keeps the value out of the accessibility tree; it was drawn in clear text before.
- `NO_COLOR` removes colour and selects the cell renderer unless `SYTUI_RENDERER` is set: borders stay Unicode unless ASCII is asked for, and an explicit colour setting outranks it.
- `contrast-more:` and `contrast-less:` follow a contrast preference and no longer match under `NO_COLOR`; `forced-colors:` still does.
- `SYTUI_REDUCED_MOTION`, `SYTUI_CONTRAST`, `SYTUI_COLOR_SCHEME` and the macOS or GNOME accessibility settings are honoured.
- A clipboard write receipt says whether the terminal is known to take it (`acceptance`: `expected` or `unconfirmed`), and `CodeBlock`'s copy button reads Sent or reports failure instead of Copied. Konsole is no longer counted as taking OSC 52.
- The external editor has no time limit unless one is set.
- A slider thumb shows on its track in the showcase Nord, Gruvbox and High contrast themes, which have new border colours.
- `THIRD-PARTY-NOTICES` carries the licence texts of the syntax grammars built into the native module, and the CJK font licence opens with its copyright line.
- Tailwind snapshots carry style records ready to use, so an app that has one starts faster. Regenerate snapshots to get it.
- With pixel graphics in Kitty and Ghostty, moving a box with `translate` sends no new image when nothing else is under it.
- The native module no longer accepts the eight mutation kinds that nothing sends.
- The clear button of an empty `SearchField` calls `onClear` and focuses the field.
- Tab into a `ListBox` or `GridList` with replace selection selects the focused item.
- Frames with large pictures that did not change cost far less time and memory. Small pictures are sent inline, and large ones first take the faster way through files.
- `pnpm media` makes every documentation picture from the repository alone; the animation needs `ffmpeg`.
- The documentation site has a description per page, a sitemap, a link preview picture and a picture on each component page.
- Scrolling output in a terminal pane is drawn 3 to 30 times faster.
- `TextArea` and `<textarea>` wrap before whole words, as on the web. `wordWrap={false}` breaks lines at the edge of the box.
- Programs in a terminal pane can no longer send control sequences as raw 8-bit C1 bytes; the `ESC` forms work as before.
- Rex 1.0.1 and newer gets pictures by default. Older versions stay on cells; `SYTUI_RENDERER=cell` still forces cells.
- A `Group` leaves a one-cell gap between its controls.
- With pixel text, a `Link` shows hover, press and focus by colour and underline instead of a fill.
- `copyOnSelect: "auto"` copies wherever text is drawn as pictures, also in hosts that copy a selection themselves, such as Rex.
- The `target` of an `onContextMenu` event is the element that was hit, as in a browser, not the one with the handler.
- Text in a tooltip can no longer be selected by dragging; a click on a tooltip reaches the control under it.
- An `@import` other than `tailwindcss` is skipped and logged instead of stopping the app.
- Charts take their default colours from the theme's `--color-chart-1` to `-5`.
- Text fields, selects and token inputs on cells keep their whole filled block when focused, invalid or disabled; a disabled one has the muted fill of a disabled button. A field that is focused and invalid shows both.
- The knob of a switched-on `Switch` lies inside its track on pixels, and stands out in light themes.
- Table rows on cells fill one row and there is no empty row at the bottom. A windowed table has a line under its header, and an empty table pads its message.
- `GridList` rows have no gap with pixels.
- On cells the x axis of a chart has a row of its own, and with pixels axis labels use the page font.
- The command palette opens near the top and stays there while you type. A row that is too narrow drops its shortcut instead of cutting the name.
- The mouse wheel moves through `less` and editors in a terminal pane.
- Toasts that do not fit the window are counted instead of drawn off the screen.
- Task boxes in Markdown are written `[ ]` and `[✓]` on cells.
- The "more rows" note of `DiffView` is a button, and each press of the note under a long `CodeBlock` opens more lines.
- A focused one-row primary or destructive button keeps its fill and shows brackets on cells. Large fields on cells have wider padding, and small controls on pixels have smaller corners.
- The tracks of `ProgressBar` and `Meter`, skeletons and the spinner's frames are easier to see.
- Showcase cards, tabs and component stages share one look, and the editor page colours code like `CodeBlock`.
- a `StrictMode` deeper than the app's top element no longer makes the whole app strict.
- `onClick` on a control that has `onPress` is a type error that names `onPress`.
- a dialog has the same space above and below its content as beside it.
- a quiet small button no longer centres itself in a taller row or a column.
- the focused day of a calendar is underlined in text mode.
- the edge of a field is an outline on pixels, so tokens and date parts never cover it. Classes that changed it with `inset-ring-*` use `outline-*` now.
- `ref.focus()` from a press handler scrolls to its target, for every element, as in a browser. Pass `{ preventScroll: true }` to stay where the page is scrolled.
- a class that restyled a range's middle days through `data-[selected]` may now need `data-[band-middle]`.
- the empty text of Tree and TagList is muted and inset, and `SidebarTrigger` no longer centres itself.
- on pixels `OverlayArrow` is a drawn triangle in the box's colours; a box or arrow with its own `className` or `style` keeps the character.
- on cells, headings of level 1 and 2 use the text colour, in Markdown too.
- a `Link`, `<a href>` or Markdown link without a handler of its own opens an http, https or mailto address on a click or Enter, not over SSH; `run({ openLinks: false })` turns it off.
- the app draws ASCII where the locale is `C`, `POSIX` or names another character set than UTF-8.
- a Markdown link whose address is refused shows the address after its label.

### Fixed

- `TerminalSurface` draws more as Kitty and xterm do: the lines of a shorter pane and of a region that starts at the top go to the scrollback, the alternate screen keeps none, unreadable bytes show as `�`, soft reset and the alignment pattern work, controls inside an escape sequence are carried out, an unknown style code no longer discards the others, and a large burst of short lines is no longer cut.
- Long text without spaces no longer freezes the app; lines break where a browser breaks them, and
  every line-break character ends a line.
- In hand-written CSS, layer order, selector lists, `:root`, `:host` and `html` variables and
  `@import "tailwindcss"` work, and one unusable rule no longer drops the others.
- Boxes no longer keep an old size after a flex child or `calc()` goes away, fractional columns no
  longer lose a last line, and an absolute box is clipped by its containing block only.
- A transition turned back part way takes only the time already played.
- A pending style snapshot is kept when a signal ends the app.
- Notifications: none is sent while you are typing in a terminal that reports no focus, a long or
  non-ASCII one arrives whole inside GNU screen, and closing the app during `withTerminal` still
  puts your window title back.
- The clipboard helper reads text copied by `xclip` or `xsel`, and a clipboard read can name the
  application in the terminal's permission prompt (`appName`).
- A selection is copied by default inside tmux.
- Split-footer rows that have not reached the terminal are printed when the process exits.
- Bar charts start at zero, place series side by side and hang negative bars below zero. Value ticks
  are evenly labelled, and series differ in colour and mark on cells.
- Date and time fields respond to clicks on their whole box, and right-to-left dates, times and
  calendars read and navigate correctly.
- Selected, disabled and focused states stay visible on today and on invalid fields.
- A `Group` inside a picker's popover no longer ends the app.
- Sliders move by their step, and progress bars and meters handle values that are not numbers.
- With pixel graphics, the label of a slider, meter or progress bar lines up with its value instead of
  sitting a few pixels above it.
- A scroll closes the tooltip of a scrolled-away trigger and moves hover to what is now under the
  pointer. A wheel step no longer runs twice when an anchored overlay follows its trigger.
- Arrow keys that scroll a menu, or a list with `shouldFocusOnHover`, under a resting pointer keep the
  focus they set. `hoverstart` events carry `keyboardScroll` when that is why they fired.
- The wheel and clicks on the border or padding of a popover, menu or toast stay with it instead of
  reaching a control behind it.
- A second mouse button pressed during a drag no longer breaks the first press.
- Clicks and drags work in terminals without any-motion mouse reporting.
- The Back and Forward mouse buttons are ignored instead of clicking like the left and middle ones.
- With mouse tracking off, pasted text still arrives as one paste, and Shift+Enter and the other
  modified keys are still told apart.
- On terminals that draw text as pixels, a field value longer than its box keeps its size and
  scrolls to the caret instead of shrinking to fit.
- A drag that starts on a button or other pressable element no longer selects text.
- A selection drag held past the edge of a scrolling area scrolls it, so text out of view can be
  selected and copied.
- An app that exits through `process.exit()` or an uncaught error also switches colour-scheme
  reports off again.
- Streamed `Markdown` draws exactly what the finished text draws: a table or a list no longer
  shows as raw text partway through, and a link whose definition arrives later resolves at once.
  Streamed code is highlighted from its last line instead of from the top.
- `VirtualFeed` keeps a reader where they scroll: a jump no longer moves them back, several
  `scrollBy` calls in a row add up, and a jump to the newest item stays at the tail while a reply
  arrives.
- `Markdown` wraps a word wider than the line (a path, a URL, a hash) in paragraphs, headings,
  lists, quotes, tables, links and styled text instead of cutting it.
- A mouse wheel notch that a terminal reports as several events scrolls three rows again, and fast
  trackpad streams move one row per report.
- Clicks pass through `invisible` elements and the children of a `pointer-events-none` box, and a
  restyle that changes stacking, visibility or `pointer-events` takes effect for the next click.
- Suspending with `Ctrl+Z` stops the whole process group, so a wrapper such as a package script
  stops with the app and the shell gets its prompt back.
- A suspend requested while a frame waits for the host to drain events no longer hangs.
- A suspend that cannot finish, or a process that cannot be stopped, leaves the app running
  instead of closing it.
- Closing the terminal no longer reports that its modes could not be restored.
- A long table with a sticky header settles under the wheel instead of flipping between positions.
- Ctrl and Alt shortcuts, Ctrl+C included, work on Russian, Greek and other non-Latin keyboard
  layouts. Dvorak and Colemak keep their own letters.
- A bare terminal without the Kitty keyboard protocol reports Alt+Enter, Alt+Backspace, Alt+Tab,
  Ctrl+Alt+letter, the keypad's Enter, Menu, modified F3 and Ctrl+Space as keys, and `Ctrl+X` is no
  longer read out of Konsole's Super prefix. Where the protocol is on, a slow link no longer splits
  a key into an Escape press.
- With the Kitty keyboard protocol on, arrows and other function keys work while Caps Lock or Num
  Lock is on, and F1, F2 and F4 are no longer dropped.
- `process.exit()`, or an app that ends at once, leaves the terminal usable: modes are reset and
  start-up replies no longer appear at the prompt.
- Negative percentage offsets such as `-left-1/3` are no longer treated as zero.
- `calc()` with a percentage is resolved inside `flex-1`, stretched and grid parents instead of
  counting as auto.
- A content-sized row is wide enough for its `flex-1` items, so their text is no longer cut off.
- On the pixel route a plain fill hides text under it, so rows no longer show through a sticky
  header.
- Windows: the console modes and code page come back after a closed window and a blocked
  write at exit; closing the window runs the app's shutdown; a failed start no longer
  mentions terminfo; logs go under `%LOCALAPPDATA%`; old picture files are removed; cache files
  inside `%LOCALAPPDATA%` are used.
- With mouse capture off, the wheel scrolls on the alternate screen.
- A session that falls back to cells now tells the app: the renderer reads `cell`, and the images
  capability reads `unsupported` once the proof has settled.
- `console.log`, warnings and crash reports no longer paint over the page or vanish with it. After a
  crash or a kill the terminal is restored and what went to stderr is printed, when stderr goes to
  the terminal; held `console.log` output is lost then.
- Ticks and radio dots are centred, unselected checkboxes and radios read differently in cell
  terminals, and ListBox, Menu, GridList and Tree share one frame.
- Keyboard focus is visible on every component, and hover, pressed, read-only and disabled
  states have their own looks.
- Hovered, pressed, read-only and invalid controls keep readable text in every built-in theme.
- White text no longer lands on white backgrounds in toggle buttons and diff views.
- A label inside a field is lifted only on terminals that draw pixels.
- The border colour of the showcase light, Solarized Light and Dracula themes reaches 3 to 1 on the
  page and on a card.
- `assessStyleContrast` also reads `#rgb`, `rgb()`, `oklch()` and `color-mix()` in `srgb` or `oklab`, and mixes a translucent text colour over the background.
- A missing or self-referencing `var()` in a `@theme` passed as `tailwind.theme` now leaves that
  colour at its default.
- Text copied from a selection is the source text: tabs stay tabs, a soft-wrapped line is one line
  and the screen's indentation is not added. A click that selects only the cell under it no longer
  replaces the clipboard. Markdown paragraphs can be selected, and in a split diff a drag within one
  side copies that side.
- Inside tmux a clipboard write also reaches `set-clipboard on` when `load-buffer` fails, and a
  write tmux would silently drop fails.
- Errors thrown by commands, `useAction` handlers and `onKey` no longer end the app.
- A control character or odd value in an ARIA attribute, or a screen with many thousands of list
  items, no longer ends the app.
- Suspend is refused when no shell could continue the app.
- A package file touched while the app runs no longer refuses the start; the native library is
  checked once per start.
- Apps start with `TERM=vt100` and `TERM=ansi`, and a locale with a non-UTF-8 character set gets
  ASCII drawing.
- A failed run releases the terminal and its log. After exit, `rerender` does nothing and `whenIdle`
  resolves.
- Cursor shape and colour are restored on `process.exit()`, and `caret-*` colours the caret in cells
  too.
- An unanswered clipboard probe no longer turns clipboard reads off.
- A focused `TerminalSurface` receives Ctrl+C. It keeps new colours after many styles, queues input
  instead of dropping it, stays responsive under fast output, and does not hold up the app when it
  closes.
- Clicking the edge of a scroll area no longer scrolls it, and a selection is dropped when its text
  moves away.
- On Windows, stderr no longer writes over the page.
- Themes read older shadcn HSL triplets, keep class rules beside `:root`, and name `tailwind.theme`
  in CSS syntax errors.
- Redirected runs no longer leak stdout listeners, and the profiler reports frames while overlays
  are open.
- Disabled fields are neither submitted nor block a form, and a corrected form submits on one Enter.
- A tag's remove button removes only that tag.
- Live region text is announced once, when it changes; toggle buttons report whether they are
  pressed.
- Split footer no longer erases earlier terminal output when it starts or leaves its first footer in history, and growing, shrinking or resizing no longer erases scrollback lines or leaves old footer rows behind.
- Tall menus, lists and popovers stay inside the window and scroll to the focused item.
- Overlays stack in the order they opened, and a closing modal ignores keys.
- Tab and arrow keys work in popovers and in controls placed inside a `Toolbar`.
- Popover and modal content no longer inherits size or field state from its trigger.
- Toasts all close on time, keep keyboard focus among them and are capped with a count of the rest.
- Long tooltips wrap, stay while hovered and close on Escape.
- Items can be dropped onto one-row items, and a tree item cannot be dropped into its own child.
- Search finds accented text and prefers word starts.
- Long code and diffs are highlighted once instead of on every render, and large pictures are no
  longer decoded on every frame.
- Changed pictures sent through temporary files update in one frame instead of flashing to plain
  cells.
- Kitty before 0.40 shows headings at normal size instead of dropping them.
- A stray size report no longer repaints the screen without end, and a lost button release no longer
  leaves hover stuck.
- Closing an app on a terminal that stopped reading ends promptly.
- Terminals that fail a picture check are laid out for cells; a refused upload is tried again a few
  times.
- Scrolled fields redraw their picture, and focused date and time parts keep their first character.
- Text colour opacity applies, and the spinner of a pending button turns on terminals that draw
  pixels.
- Tabs no longer collapse, large corner radii are honoured, and translucent borders paint evenly.
- Copied selections leave out drawn lines.
- Text wraps where a browser does, long words in HTML elements break, and Thai, Lao, Khmer and Burmese wrap between words.
- Arabic, Hebrew and Hindi text keeps all its letters; direction marks and zero-width spaces take no cell.
- Text cut through an emoji, control characters in labels and oversized text or boxes no longer end the app; a text over 65,536 bytes is replaced by a notice.
- An emoji that a terminal draws narrower than expected no longer leaves old characters beside it.
- Photos are shown upright, and a picture that cannot be decoded says why beside its alt text and calls `onError`.
- Images with empty alt text print nothing on terminals without graphics.
- Translucent pictures and drawings keep their opacity on cells.
- Pictures and drawings stay in place when something opens or closes over them, and only what changed is sent.
- After a terminal resize, text or surfaces drawn as pictures no longer stay in their plain cell form in a busy app.
- With the tmux opt-in, a terminal that shows no pictures gets cells, and pictures are sent again when one that does attaches.
- Typing, hovering and moving focus in large apps does work only for the elements that changed, and keys are handled before the next frame.
- Popups are placed in the frame that opens or moves them, and at the drawn position of a translated trigger.
- A large picture is sent over several frames, so a key no longer waits for the whole upload.
- Scrolling on terminals without pictures sends far fewer bytes.
- The window margin takes the page's background, and the margin colour and cursor shape are put back on exit.
- Replies meant for an earlier program are not taken as the terminal's answers at start or after `fg`, and keys typed ahead are kept.
- On a slow SSH link, quitting or suspending no longer leaves the terminal's answer at the shell prompt.
- The caret keeps its colour after a theme change.
- Links refuse addresses that open another host or hide characters, and forged terminal replies typed into input are ignored.
- Titles and notifications are ASCII under GNU screen, and `FORCE_COLOR=3` gives 24-bit colour there.
- C1 controls from captured output above a split footer are treated as their escape forms.
- A program in an embedded terminal can no longer stall the app with terminal queries or end itself with endless combining marks.
- Content that overflows a nested box can be scrolled to, and a long unwrapped line scrolls sideways to its end.
- Reversed rows and columns that do not scroll keep their items in place when one overflows.
- A menu escapes a clipped box that is not its containing block, and a fixed box without insets stays still while content around it scrolls.
- Gradients mix in the named colour space as a browser does; off-centre radial and conic gradients draw centred instead of nothing; `bg-clip-text` headings stay readable.
- A state stacked inside a variant with a media query, such as `group-hover:focus:`, is no longer refused.
- A negative scale is reported as unsupported instead of hiding the box.
- Text stays readable against its background on 16-colour terminals, and a changed selection colour repaints the selection.
- Tall text can be selected from any row it covers.
- Copying keeps list markers, and table rows copy with a tab between cells and without drawn rules.
- `normal-case`, `not-italic` and `break-normal` override inherited styles.
- Cell layout uses the terminal's real cell size when the terminal answers no query.
- `useEnvironment().graphics.renderer` says what frames are laid out for, also over SSH.
- Dragging at the edge of a list keeps scrolling, and dragging over a horizontal list or between items keeps one drop target.
- An HTML element with `autoFocus` in a `Modal` or `Sheet` keeps focus over `initialFocus`.
- A small pending button shows its spinner on terminals without graphics.
- A size on a `Select`'s trigger `Button` sizes the trigger, and a coloured child of a focused filled control takes the fill's text colour.
- The focus ring of a filled `Button` shows on cells and on pixels.
- With pixel graphics, a popover's arrow points from outside the popover.
- An async `app.interaction` dispatch that finishes after the app was asked to close rejects.
- Ctrl+C after a plain click on text interrupts the app; an invisible selection of one cell no longer
  takes it.
- Warnings of the native engine about a class name the class string it came from.
- Inline styles read theme variables such as `var(--color-red-500)`, also inside `calc()` and after a theme change.
- A `Sheet` slides in and out with a theme that sets the motion variables.
- `autoFocus` in a `Sheet` that is open at mount takes the focus.
- Program output without line breaks no longer grows memory while a split footer is shown.
- Many screen clears from a program no longer stop a split footer from drawing.
- Wrapped code and diff lines break between words, not where the colour changes.
- Copying text over a line break keeps the space between two styled words.
- A page that changes is laid out exactly like one drawn from scratch when inline elements are added, removed or hidden.
- `whitespace-nowrap` on an inline element holds its children together, and `break-all` breaks only its own text.
- A truncated or clamped line keeps the inline boxes that fit.
- Pictures no longer disappear on a terminal that does not answer status queries.
- Controls keep their size at start on a terminal that shows no pictures.
- `user.press` in tests presses the words of an element that spans several lines.
- In tmux, see-through text and dialogs over pictures no longer cut holes or turn the page black.
- A terminal resized while the app is suspended is followed when it resumes.
- With pixel graphics, `ProgressBar` and `Meter` fill from the start of the track, and an empty bar shows no fill.
- In tmux, pictures no longer go missing when a sheet or palette opens.
- An app in tmux no longer ends when the `tmux` program is missing or a copy to it fails.
- A kept split footer stays whole when the app ends or suspends right after printing a row.
- `tailwind.theme` may use `prefix(...)`, `--*: initial` and colour resets without breaking the built-in components.
- With a split footer, a printed line is no longer lost when a WezTerm pane gets narrower.
- An app that calls `process.exit()` right after its start no longer leaves terminal answers at the shell prompt.
- Percentage and `calc()` heights, and minimum and maximum heights, work on inputs, text areas and inline boxes in a plain block. A text area with `h-full` stays in its box and scrolls to the caret.
- Selecting or reading text with a tab in it no longer throws.
- With pixel graphics, a split footer no longer draws over printed lines, survives suspend and resize, and stays readable after exit.
- Linear mode says a dialog's name and its description or text when it opens, and where focus returns when it closes.
- `caret-*` on `Input`, or any element around a field, colours the terminal cursor.
- `onLayoutChange` under `run()` runs after the frame's focus is published, as in tests.
- A column resize handle stays visible and draggable at any column width.
- With pixel graphics, table rows are centred between their lines and a vertical tab panel is level with its first tab.
- The error for a picture that is too large names the limit.
- The cursor colour is no longer sent again on every frame.
- A form reset asks controlled fields for their first value through `onChange`.
- Up, Down, PageUp and PageDown at the ends of a `TextArea` move the caret as in a browser.
- A Space typed inside a list's type-ahead search no longer selects.
- Shift+Space selects the range in a list, an empty `GridList` or `ListBox` takes focus, and Up and Down move along a single line of tags.
- With a split footer, lines printed while the window gets shorter are kept, and no old footer row stays behind.
- On cells, the focus ring is visible in the light theme.
- With pixel graphics, a double click selects the word under the pointer.
- A form reset calls a `CheckboxGroup`'s `onChange` once, with its first value.
- With a split footer, the caret stays in its field while lines are printed, and an item added just before `exit()` is printed.
- With pixel graphics, a `Menu`, `ListBox` or `GridList` in the page keeps a space above the first and below the last row.
- With a split footer, items printed while the window is resized, or more than 2 MiB at once, are no longer lost, and the app no longer stands still for seconds.
- With pixel graphics, a filled child meets the border of its rounded parent, and a very tall box keeps its border and corners.
- With a split footer, a window that gets narrower no longer erases printed lines in Kitty, WezTerm, tmux and terminals that cut lines, and the footer is drawn again after a line taller than the room above it.
- Scrolling a translucent panel sends only the parts at the edges of the view again, not the whole panel.
- A box in the terminal's own background colour stays opaque where the terminal makes its own background translucent: the colour is sent one level off.
- Right-to-left text on terminal cells reads correctly in xterm and Alacritty, which do not reorder it; the caret, clicks and text selection follow the order shown.
- A split footer keeps its place when the terminal refuses or cuts short a write: a refused print or height is asked again, and a very large print no longer blocks the ones after it.
- `TMUX` in the environment alone is no longer taken for tmux, which could erase printed lines when the window was made narrower.
- An app with a precompiled class snapshot no longer ends with "retired style program is still attached" when a new class appears while others are in use.
- `@synthryn/sytui/testing/pixels`: `capture` no longer fails, or drops rows, on a redraw that edits more than one chunk of an image.
- `SYTUI_SETTLED_FD` and `capture` report a settled screen after a picture that was sent late.
- Fields line up with buttons, selects and labels in Kitty: they no longer stand half a row higher.
- The caret of a field drawn in pixels stands exactly between two letters, in the caret colour. The terminal's cursor is hidden there and still follows for input methods.
- Split footer: printed items are no longer lost when only the height of the terminal changes in quick succession, as in tmux.
- Split footer: a filled first row of the footer no longer colours the rows printed above it.
- Split footer: closing the app during a slow write clears or keeps the footer as configured, with the prompt outside it.
- A terminal window opened from a tmux shell shows pictures again. The terminal's own name now decides whether an app runs in tmux, not the inherited `TMUX` variable.
- With `SYTUI_GRAPHICS=kitty` or `SYTUI_RENDERER=kitty`, a window that only inherited `TMUX` no longer gets sequences meant for tmux.
- `useEnvironment()` reports tmux over SSH, and no longer reports it for a window that only inherited `TMUX`.
- Text printed above an inline footer has the page's background, like the rest of its row. Text with a background of its own keeps it.
- A terminal pane no longer ends its program when output repeatedly clears the history and then sets or scrolls a region, or repeats the alignment pattern.
- Malformed UTF-8 in the output of a terminal pane no longer hides everything after it, and text after many unreadable bytes in one read is kept.
- With `text: "terminal"` on a Kitty terminal, `pixel:` classes apply to the pixel surfaces and `cell:` classes no longer do.
- An inline footer whose first rows are blank no longer erases printed lines.
- A stray high byte in the output of a terminal pane, for example from `cat` on a binary, no longer hides everything after it; it shows as `�`.
- Resizing a terminal pane near its memory limit drops the oldest history instead of failing.
- A split footer in Rex no longer leaves old footer rows in the scrollback when the window gets narrower.
- A Kitty window opened from a Rex pane is treated as Kitty.
- VS Code's terminal and older versions of Rex keep synchronized frames while they are drawn as cells.
- In Rex, a rounded scrollbar or footer at the window's edge no longer shows a coloured strip beside it.
- Braille characters are drawn as dots where text is drawn as pixels, instead of a missing-glyph box.
- The select-all checkbox of a multiple-selection table no longer stretches to the header's height.
- Table rows, including the last, and Markdown tables stand evenly between their lines where text is drawn as pixels.
- Invalid date and time fields keep normal text; the red edge marks them.
- A pressed, selected `ToggleButton` darkens its own colour instead of turning grey.
- `Keyboard` centres its words.
- `color: inherit` (`text-inherit`) no longer warns, and library classes no longer raise style warnings.
- Closing an app while the terminal has taken only part of a write no longer erases printed lines, leaves rows of a cleared footer or puts the prompt inside a kept one; the rest of a print is still written if the terminal takes it within half a second.
- An inline footer is whole again after another program wrote a line over it while the caret was above its last row (not in tmux).
- Printed rows take the background of a translucent page on terminal cells, and styles such as `ESC[00m` go back to the page's background.
- A terminal without a version that was opened from a tmux shell is no longer taken for tmux.
- Copy on select works in a Kitty opened from a tmux or Rex shell.
- Closing or suspending an inline app during a large print on a slow terminal no longer hangs or leaves terminal modes on; rows the terminal does not take in time are dropped.
- `useEnvironment()` no longer reports tmux for a terminal without a version that was opened from a tmux shell, if it answers the secondary attributes request.
- With `layout: "pixels"`, tables and Markdown tables are no longer squashed or cut through by their lines, separators no longer cross text, notices, hover cards and popovers keep their text off the border, the autocomplete list stands clear of its input, and the picked colour's dot stays inside its swatch.
- In inline mode, resizing the window in Kitty no longer erases messages marked as prompts.
- In inline mode, an app with `footerHeight: "auto"` keeps its full room after a terminal resize, so menus and pages are no longer squeezed.
- Bursts of console output in inline mode appear complete, in order and right away. Of more than 1 MiB that waits for the terminal, the oldest lines are dropped and a line says how many.
- An invalid exit code in `<Scrollback mark>` no longer stops later items from being written.
- Linear mode no longer writes the field's prompt again after every spoken line.
- Invalid checkboxes and selects, and required selects, are published as such.
- A `<span>` may hold components, fragments and content that changes between text and elements; the app no longer ends.
- A streamed Markdown table draws the same columns as the finished one.
- A Markdown table in a box as wide as its content no longer redraws for ever, and shows as a table when there is room.
- Rows no longer show through the header of a `Table` that scrolls by its own classes; the header has the page's background there.
- On pixels, table rows without a bottom line stand on their hover and selection band.
- A new starter passes its own `npm test`, and its tabs wrap in a narrow terminal instead of sliding the page sideways.
- Saving a file under `sytui dev` keeps typed text in the default starter and the logs template.
- The logs template's filter also matches the level (`warn`, `error`).
- A local bundle includes the templates, the coding-agent files and the docs, and can be made with npm 10 (Node 22).
- The GitHub release shows the written changelog.
- In inline mode in tmux, changing the height of the window while a reply is written leaves no copies of it in the scrollback.
- A dialog taller than the window stays inside it. Its body scrolls, and `DialogHeader` and `DialogFooter` stay visible.
- Moving focus inside a dialog, popover or other overlay scrolls the focused control into view, and a text input shows its whole box. A date picker's calendar scrolls to the focused day.
- Forms no longer show errors after a reset or a successful submit that empties a field, and a date the server rejected can be submitted again after one edit.
- Text typed in a `TokenField` becomes a token when you leave the field or submit.
- Toast focus stays on its toast when another arrives, and returns where it came from after a mouse press, Tab or F6.
- A right click or Shift+F10 in a dialog inside a `ContextMenuTrigger` no longer opens the area's menu behind it.
- Invalid calendars show the chosen days in the error colour. Hovered and focused date parts, and selected and disabled items and tags, show the right colours whatever the class order.
- A waiting key sequence is no longer lost when a command appears or disappears.
- A focused field with a long value shows its end and caret from the start.
- A theme with `:root` or `.dark` keeps its `@layer` order and its class rules inside `@media`, `@supports` and `@container`; nested rules with a selector list apply.
- Strict mode accepts classes that name `svg`, and combined number styles.
- Terminal panes draw all 16 ANSI colours in readable shades; bright colours were drawn as plain text.
- A focused read-only field shows its focus, and the placeholder of a small invalid field is readable.
- `Switch` and `Radio` are not stretched in a tall row, and a `ToggleButton` of size `icon` is as wide as an icon `Button`.
- In 16 colours the edges of fields are visible. Without colour buttons keep their width, empty bars show a line, and current, invalid and selected are told apart.
- The pointer reaches the whole of a control that stands on half a row with pixels.
- Small controls without a label keep their size in a bordered box of one row, and the highlight of a focused date part lies on its text.
- Rows filled right under a line of text keep their full height, and text cut at the edge of a scroll area no longer shows letters of the terminal's font.
- A box on a text line with a maximum width shows all its rows.
- Paragraphs, headings, list items, table cells and summaries in a flex row no longer break inside words.
- A keyboard drag scrolls every target into view, also in windowed lists and tables, and Page Up and Page Down move by a page of rows. In right-to-left lists the columns that insert before a row are on the right.
- An item of two rows can be dropped onto with the pointer.
- A table beside other content is as wide as its values need, and sorted or wide-letter headers are no longer cut.
- A table with grouped headers logs no key warning.
- Area charts fill from zero, braille areas are filled, and axes are no longer painted over.
- Removing a focused row with its own button keeps the focus on the neighbouring row.
- `DiffView` reads quoted file names, keeps its width in a box as wide as its content, shows renames, binary files and a changed last line break, marks cut lines, and draws long edited lines much faster.
- Markdown table cells in right-to-left text start at the right, and the rows of a stacked narrow table are told apart.
- A popover that holds only text keeps the keyboard and closes with Escape, also from a toolbar.
- An error in a terminal pane's handlers no longer ends the app; it goes to `onError`.
- A drag can finish a date range started with a click.
- `ErrorBoundary` reports one failure once.
- `SidebarContent` keeps its id and data attributes, and a sidebar group is named only by a label it has.
- Rows and tags no longer read their buttons as part of their name.
- A focused `Switch` on cells keeps its knob, and states set with `data-*` attributes show on checkbox, radio and switch marks.
- Selected toggles keep their width, a pending icon button shows its spinner, and the current page of a disabled `Pagination` is dimmed.
- Disabled slider thumbs and colour swatches are dimmed, a narrow `NumberField` keeps both buttons, and a resize grip sits on an unbroken line.
- A date part keeps its focus colour under the pointer, and a focused chosen day keeps its fill on pixels.
- Showcase table rows are centred with pixels, copied code is complete, `/` opens search from page controls, search knows everyday names, and sample toasts no longer cover the footer.
- text that mixes Arabic or Hebrew with Latin words stands in the right order on pixels.
- a cell inside a coloured box no longer stays unpainted where words of two styles meet.
- borders with different side colours, or with one transparent side, draw every side on pixels.
- strong colours keep their hue in 16 colours, so a red button is red and no longer grey.
- short text in buttons, keycaps and navigation items stands in the middle on pixels.
- bold Chinese, Japanese, Korean and Arabic text is bold on pixels.
- a very tall box or a very long text no longer ends the app.
- half of a cut emoji in a tab no longer ends the app.
- titles and notifications keep Sinhala and other Indic words whole.
- a transition turned round several times takes only the way it still has to go.
- selected text takes a new selection colour at once.
- the focus ring of a day in a date picker is whole at the edge of the popup.
- the calendar of a date picker fits a low window with its month and weekday names.
- the focused part of an empty date field is readable.
- every row of a small table is one row high on pixels.
- tokens that wrap in a small `TokenInput` keep clear of its edge.
- a `NumberField` keeps both buttons in a narrow box and shows its whole value in a box sized by its content.
- the wheel steps a `ColorField` the way it steps a `NumberField`, also for a single channel.
- a single `Checkbox` shows its error in a `FieldError`, also one from the server.
- a read-only required `ComboBox` no longer blocks its form, and a disabled date range submits neither end.
- an empty tag list can be focused.
- a read-only calendar shows its chosen days differently from one that can be changed.
- an invalid field stays readable when the terminal's background is not known.
- `Markdown`, `CodeBlock` and `DiffView` keep data attributes and `aria-label`.
- the label of a horizontal `RadioGroup` stands on the line of its choices on pixels.
- `user.keyboard` sends Ctrl with Shift, signs and digits as named.
- `sytui test` runs tests in source folders named `build`, `dist`, `target` or `coverage`, and keeps `import.meta` of each source.
- errors of a keymap name the faulty field, `capture()` says why the app failed, and a file that is no picture is reported as such.
- in tmux, a menu or page that closes in inline mode leaves no blank rows above the footer.
- a window that was too short for the footer leaves no footer rows behind once it is taller again.
- the shell's background, cursor shape and keyboard flags come back after every kind of exit.
- text written right before `process.exit()` is printed once.
- progress the terminal refused is not cleared at exit.
- `ref.focus({ preventScroll: true })` is kept for text fields, and while the focus is still on the pressed control.
- Ctrl+C, `exit()`, SIGTERM and SIGHUP end an app that is still animating on a slow machine.
- in 16-colour terminals, secondary, disabled and pending buttons, toggle buttons that are off, secondary badges, chips, keycaps and tags keep their shape with brackets.
- in 16-colour terminals, hover and press show as underline and bold where their fill would disappear, and selected rows and inline code stay visible.
- in ASCII mode, Markdown bullets, the note of a capped code block, the submenu mark, palette hints, the popover arrow, the chosen colour swatch and chart legend marks are ASCII.
- the days inside a chosen range are drawn as a band, apart from its two ends.
- a disabled range calendar shows its range as one band, with a muted month name.
- in 16 colours, focused rows and muted words in selected rows can be read, and a selected Table row is marked.
- Left and Right leave a Select that stands in a Toolbar.
- a wrong `footerAnchor`, `exitFooter`, `resizeScrollback`, `resizeScrollbackLimit`, `screenMode` or input binding is refused by name before the terminal opens.
- `setWorkingDirectory` also reports the folder of an app that uses the whole screen.
- an app starts in a deleted folder and in a folder whose name holds a control character.
- an app that is closed while its terminal is lent closes cleanly.
- a notification also rings where the terminal may ignore OSC 777, such as Alacritty and xterm.
- a pane's window title over 256 bytes is cut instead of dropped, and a refused clipboard text is written to the log.
- reading the clipboard while the terminal is lent says so, with `SYTUI_CLIPBOARD_UNAVAILABLE`.
- in tmux no printed line is lost, and drawing goes on, when the pane is resized while a tall footer draws.
- a Button joins its label across `false` and `null` children, and the command palette's empty note stands clear of the field.
- a ColorField with `channel` runs `validate`.
- in 16 colours, text on a focus-ring fill is readable.
- an app ends at once after Ctrl+C or `exit()` instead of waiting up to a second for answers it had already read.
- page keys, Escape and shortcuts no longer light up a focus ring at the start, before the focus was shown.
- Apple Terminal over SSH no longer prints the picture questions on the screen.
- links go on working after 65,535 different addresses.
- in tmux, height changes leave fewer old copies of a streaming reply in the scrollback, and two rare orders of events no longer lose a line.
- `focus()` in a press handler scrolls a button into view, as it does a text field.
- A server error on a date or time field stays until the value is edited.
- On a cell terminal an invalid field stays red while it is pressed.

## [0.1.0-alpha.1](https://github.com/Synthryn/sytui/releases/tag/v0.1.0-alpha.1) - 2026-12-23

Initial public release.

SyTUI is a terminal UI library: React components styled with Tailwind v4 classes, rendered by a Rust
engine. It is published as `@synthryn/sytui`, with prebuilt binaries for macOS (Apple silicon and
Intel) and glibc Linux (x64 and arm64). APIs can change between alpha releases. See the
[documentation](https://synthryn.com/sytui/docs/).
