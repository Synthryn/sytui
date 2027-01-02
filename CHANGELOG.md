# Changelog

All notable changes to SyTUI are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## Unreleased

Read this first when updating from 0.1.0-alpha.1:

- Install matching package versions: native packages built for the old core contract are refused.
- Layout follows the browser more closely: inline elements share lines, fixed sizes shrink, breakpoints and `ch` changed. Check your screens.
- A string `className` now adds to a component's classes, and the sizes are `small`, `default`, `large` and `icon`.
- Some keys and key bindings are named differently, and faulty keymaps and `run()` options are refused.
- New: many components, `sytui test`, `sytui console` and an inspector for running apps, a lint plugin, a linear mode for screen readers, `layout: "pixels"` and picture tests.
- `sytui dev` keeps state across saves and stays up after errors.
- Many fixes to split footers, tmux, forms, tables, overlays and text in other scripts.

### Breaking changes

#### Packages and types

- The core contract `sytui.core` is 0.16, and `ExtensionManifest` and the stylesheet packet are gone. Native packages built for 0.15 are refused: install matching package versions.
- `FormSubmitEvent.data` is `Readonly<Record<string, FormValue>>` instead of `Record<string, string>`: a value is a string or a list of strings (`FormValue`), and a `CheckboxGroup` sends the list of its selected values. Handle the list where you read `data`.
- `DiffViewClasses` has the new members `wordAdded`, `wordRemoved`, `noNewline`, `codeWrapped` and `codeClipped`, and `MarkdownClasses` has `tableStackedRow` and `alignStart`. A class map that lists every member must add them.
- The class maps of `CodeBlock` and `DiffView` have no `tokenWrapped`. Use `codeWrapped`.
- `DIFF_VIEW_DEFAULTS.emptyLabel` is removed; the `emptyLabel` prop stays.
- `toIntrinsicProps`, `dataAttrs`, `useStepperRepeat` (with its types and constants) and `createSlotContext` are no longer exported. For a slot context use `createContext<ContextValue<Props, Ref>>(null)`; write `data-*` props or a timer yourself for the others.
- `onClick` on a control that has `onPress` is a type error that names `onPress`.
- `assessStyleContrast` returns `readable: null` instead of `true` when it cannot compute a ratio. Handle `null`.
- The error codes `SYTUI_KEYMAP_PARSE_FAILED`, `SYTUI_KEYMAP_TIMING_CHANGED`, `SYTUI_SSH_RESIZE_UNAVAILABLE`, `SYTUI_APP_ENCODE_FAILURE` and `SYTUI_PLATFORM_ROUTE_MISMATCH` are gone. Remove checks for them.
- `onAction` on an element is a type error: nothing ever called it. Use `onClick`, or `useAction` for a command of your bindings.
- `createSourceScheduler`, `createSourceTransactionScheduler` and their types (`SourceTransaction`, `SourceTransactionScheduler`, `SytuiSourceScheduler`, `SytuiSourceSchedulerOptions`, `SytuiSourceTransaction`, `SytuiSourceCommit`, `SytuiSourceChange`, `SytuiSourceChangeKind`) are removed. Update state in React, or call `invalidate` of your source.
- `measuredScrollFor` of the render context, always `undefined`, is removed with `SytuiMeasuredScroll` and `SytuiMeasuredScrollLookup`. Read sizes and offsets from a `ref`.
- `TextSelectionScroller.scrollTo(node, offset)` is now `scrollBy(node, rows)`. Change scrollers you pass to `setScroller`.

#### Layout and CSS

- Text and inline elements of a block share its lines, as in a browser: two or more `span`, `text`, `a`, `Label`, `Icon`, `Badge`, `Chip`, `Button`, `Spinner`, `Link`, `Checkbox` or `Switch` directly in a plain `div` no longer stand on rows of their own (stack them with `flex flex-col` or `block`), leading, repeated and trailing spaces collapse in text beside them (keep them with `whitespace-pre`), and width, height and `text-center` have no effect on an inline `span` or `text` (add `block` or `inline-block`).
- `input` and `textarea` stay on the line of the text around them and are 20 columns wide unless a class sizes them. Use `w-full` to fill the row.
- `TextArea` and `<textarea>` wrap before whole words, as on the web. Pass `wordWrap={false}` to break lines at the edge of the box.
- Tailwind breakpoints use two columns per rem: `sm:` starts at 80 columns and `md:` at 96. Check screens that rely on a breakpoint and use a smaller one where needed.
- `ch` is the width of a column on both axes, so `h-[3ch]` is half as many rows as before and `translate-y` in `ch` moves half as far. Use `lh` for rows.
- Fixed widths follow the terminal's real cell proportions: `w-md` is 62 columns at a 9 by 20 cell instead of 56. Use `ch` where you need an exact column count.
- `overflow-hidden` boxes ignore the wheel and the scroll keys, and content before a scroller's start cannot be reached. Use `overflow-y-auto` where a box should scroll; `scrollTo` still works.
- A box with `overflow-y-auto` also scrolls sideways when its content is too wide. Add `overflow-x-hidden` or let the content wrap.
- `flex-col-reverse` scrollers open at the newest row and stay there. Remove code that scrolled them to the end.
- `h-fit`, `h-min` and `h-max` no longer stretch, and `items-baseline` aligns a box without text by its bottom edge. Use `h-full` or set the alignment you want.
- A positioned box paints above its plain siblings, as in a browser, so a fill written before its text covers the text. Give the text `relative`.
- A fixed width or height shrinks in a row or column that is too small, as in a browser. Add `shrink-0` to keep it.
- Items in a flex box that clips or scrolls shrink when space is short, as in a browser. Add `shrink-0` to keep a size.
- An item with a percentage size no longer gets smaller than its content. Add `min-w-0` or `min-h-0` to allow it.
- `break-words` no longer lets a flex item get narrower than its longest word. Use `min-w-0` or `wrap-anywhere`.
- Remove `rtl:flex-row-reverse` where it mirrored a row; the row now reverses twice.

#### Components

- A string `className` on a library component adds to its default classes instead of replacing them. To replace them, pass a function (`className={() => "..."}`); `python3 scripts/string-classes.py SRC --fix`, from the SyTUI repository, rewrites a source tree to keep its screens as they were.
- The control sizes are `small`, `default`, `large` and `icon`: rename `sm`, `md` and `lg`. Controls of one size share one height and are lower on pixel terminals, and `Input` is a box around its text field.
- `CodeBlock`'s `copyLabel` and `copyIcon` receive the copy state (`idle`, `copied`, `sent` or `failed`) instead of a boolean, and `copyIcon` returns a React node. Update custom functions.
- `ToggleButton` reports `aria-pressed`, or `aria-checked` in a single-selection group, instead of `aria-selected`. Update tests that look for selected toggles.
- `TagGroup` wraps focus from the last tag to the first by default. Pass `shouldFocusWrap={false}` for the old behaviour.
- `Image` and `Canvas` without `cellFallback` draw in block glyphs on a terminal without graphics instead of showing `alt`. Pass `cellFallback` to show text.
- Enter on a collection item that has an action runs only the action and no longer selects the item. Select with Space or Ctrl+Space.
- Tab passes every control in a table cell, not only buttons, so a table is one Tab stop; reach the controls with the arrow keys.
- A `SearchField` with `onSubmit` no longer submits its `Form` on Enter. To keep that, call `submit()` of `FormStateContext` from `onSubmit`.
- The edge of a field is an outline on pixels, so tokens and date parts never cover it. Classes that changed it with `inset-ring-*` use `outline-*` now.
- A class that restyled the middle days of a calendar range through `data-[selected]` may now need `data-[band-middle]`.
- An HTML element with both names of one event runs both handlers, the DOM name first: `onClick` and `onPress`, `onMouseEnter` and `onHoverStart`, `onMouseLeave` and `onHoverEnd`, `onInput` and `onChange`. Before, the first of each pair was dropped without a word. Remove the one you do not want.
- The contrast helpers read `red`, `yellow`, `blue` and other bare names as CSS colours; use `ansi16:red` for the terminal's colour. They also read hue units, `hwb()`, `lab()` and `lch()`.

#### Keys and keymaps

- An upper-case letter in a key binding or key event means Shift plus the letter, so a binding on `g` no longer fires for Shift+G. Bind `G` for that.
- One name per key: Shift+Tab is `Tab` with `shift` (no `Previous`), and keypad keys have their main names with `location: "numpad"` (no `kp-` names except `kp-begin`). Update key checks.
- `mod` in a binding is Ctrl on Linux and Windows and Command (`super`) on macOS, where many terminals keep Command for themselves; it was `meta`. Write `meta` where you meant it.
- A keymap in which one route is a prefix of another, such as `ctrl+k` beside `ctrl+k ctrl+s`, fails to compile. Change a binding or pass `prefixConflicts: "diagnose"`.
- A keymap is refused for an unknown key name and for `ctrl-k`, `C-k` or `^k`, and `run()` refuses an option it does not have. Fix the name the error gives.
- A keymap command or layer with an unknown field is refused; remove or respell the field.
- A chord's `transportTimeoutMs` defaults to 1000 ms instead of following `timeoutMs`. Set it to keep the old value.

#### Running an app

- An app ended by an error prints why and exits with status 1, also with `advanced.interrupts.enabled: false`. Check scripts that relied on ignored failures.
- An app whose terminal can no longer be read prints why and exits with status 1. Before, it ended without a word and with status 0. `waitUntilExit()` still resolves, with the error in the receipt. A terminal that hangs up ends the app as before.
- A second `run()` on a terminal that already has an app throws. Close the first app before starting another.
- On the alternate screen, stdout writes are held and printed after the app leaves it. An app that writes its own escape codes needs `advanced.externalOutputMode: "passthrough"`, or `writeSequence` for OSC strings.
- `screenMode: "main-screen"` is refused with a message before the terminal is touched. Use the alternate screen or `"split-footer"`.
- In split-footer mode, mouse capture defaults to `"passthrough"`. Set `advanced.mouseCapture` to take the mouse.
- `file:` addresses are no longer written as links. Set `SYTUI_FILE_LINKS=1` to link local files.
- Ctrl+Z suspends a full app when no handler takes the key; a focused text field keeps it for undo. Handle the key and call `preventDefault()` to keep the app in the foreground.
- `app.suspend()` throws when a custom `jobControlSource` is given without `jobControlStop`. Pass both.
- `SYTUI_LINEAR` with a value other than `1`, `0`, `true` or `false` is now an error; before, `true` was ignored without a word.

### Added

#### Components and styling

- `ansi16-red` and `ansi256-208` colour values send the terminal's own palette entry, in utilities, inline styles and themes.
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
- `Link` takes `href`. The terminal can open it, and without an `onPress` of your own a click or Enter opens an http, https or mailto address on this machine (see Changed).
- `cn` and `variants` join classes so that a later one replaces an earlier one that sets the same thing.
- `run(<App />, { density })`, or `--density` on a `ThemeProvider` or in `tailwind.theme`, chooses how parts of a cell round. A value that is not `floor`, `nearest` or `up` is refused.
- `tailwind: { preflight: true }` drops the default look of plain HTML tags and uses the theme's border, background and text colours.
- Tailwind variants `cell:` and `pixel:` follow the drawn route, and `open:`, `enabled:`, `only:`, `vi` and `vb` work. Grid lines can be counted from the end, and attribute variants match empty and multi-word values.
- `nth-*:` and `nth-last-*:` variants, attribute `^=`, `$=` and `*=`, `required:`, `optional:`, `read-only:` and `placeholder-shown:`, container queries from CSS, and the `transition` shorthand with `animation-delay`.
- Scrolling boxes scroll sideways, a focused scroller pages with Space, and `scroll-m*`, `scroll-p*`, `overscroll-*`, `snap-*` and `overflow-anchor` work. A side given to `scrollIntoView` as `margin` or `padding` replaces the class for that side.
- Grids accept `auto-fill`, `auto-fit` and named areas and lines; `w-min`, `w-max`, `w-fit`, `safe` alignment, `vmin` and `vmax` work.
- `background-clip` boxes, percentage and large radii, repeating and sized radial gradients, `tabular-nums`, and `decoration-double`, `-wavy`, `-dotted` and `-dashed` on terminals that support them and in pixel text.
- Logical edges and text alignment follow the reading direction, and checkbox, switch and radio rows mirror right to left.
- `assessThemeContrast(theme)` checks the colour pairs of a theme.
- `display: inline`, `inline-block` and `inline-flex` place an element in the line of text around it.
- `ScrollPanel` takes `autoFocus`; the focused panel scrolls with the keys.
- Cell charts draw in sextants (`mode="sextants"`), by default on terminals known to draw them.
- Right-to-left layout: `dir="rtl"`, CSS `direction` and a right-to-left locale mirror flex rows, grid columns, logical sides and alignment, and mixed text stands in the order a browser gives it.
- `tailwind: { preset: "web" }` mounts a page written for a browser with its HTML tags and classes.
- The `required` attribute type-checks on HTML form elements.
- `layout: "pixels"` (or `SYTUI_LAYOUT=pixels`) places boxes at their CSS pixels where Kitty graphics draw the text. The default stays whole cells.
- With `layout: "pixels"`, `font-mono` text stands where its box is. Clicks, drags and the pointer shape follow a box or popup to its last pixel. Code keeps the terminal's cells.
- `SidebarItem` accepts an `Icon`.
- `usePixelLayout()`, true when the app lays out in device pixels.
- `Image` and `Canvas` can take their size from the layout: `bounds`, `width` and `height` are optional, and `Canvas` has `onLayoutChange`. A chart series may leave out its `id`.
- `ResizablePanelGroup` takes `sizes`, a `ResizablePanel` can be `collapsible`, and a double click on a handle restores the default sizes.
- `Chip` and `Notice` accept `id`, `ref`, `aria-label` and data attributes.
- `MARKDOWN_CLASSES.alignStart`, and the notes of `DiffView` in every shipped language.
- `Switch` takes `isInvalid`, with `data-invalid` and a render value.
- `ColorField` takes part in a `Form` with `name` and `validationBehavior`.
- The theme colours `code-keyword` and `code-number`; unset, they follow `ring` and `warning`.
- The caret shapes `caret-bar`, `caret-block` and `caret-underscore`, and caret colours in text mode.
- Calendar cells carry `data-chosen` where they take the fill of a choice.
- The types `Key`, `Selection` and `DirectKeyEvent`, and a list of every public name in the reference.
- The theme colours `focus` and `focus-foreground` set the fill and text of whatever holds the keyboard focus on cells. They follow `ring` and `ring-foreground`.
- `TextField` takes `type="password"`. It draws one bullet per character (`*` on ASCII terminals), treats the value as one word, and gives it to `onChange` and the form only: not to copies, page selections, linear mode, the accessibility tree or `selectedText`. `Input` and `<input type="password">` follow the same rules, and a password field holds 16,384 bytes like any input. A paste that does not fit is refused whole, with a notice.
- `composeRenderProps`, as in React Aria, `onPress` and `focusable` on HTML elements, and the type `DirectPressEvent`.
- The reference names a release level for every entry point: the package root, the JSX runtimes and `testing` are public, the others beta.

#### Input

- `DirectInputHooks.pressReceiver(column, row)` tells which element a primary press at a cell would go to, without moving focus or running a handler.
- `useFocusRequest` moves focus by element `id`, and `isFocusVisible` turns on when the user switches to the keys.
- Pointer events report held `buttons` and a `clickCount`; `onDoubleClick`, `onContextMenu` and `onAuxClick` are new; press and key events have `shiftKey`, `ctrlKey`, `altKey` and `metaKey`, and hover events `pointerType`.
- Where the terminal reports the mouse in pixels (mode 1016), sliders, colour areas and small targets follow the pointer within a cell, and pointer events carry `columnFraction` and `rowFraction`.
- In a text field a click places the caret, a drag selects, a double click selects a word and a triple click a line, and typing replaces the selection. Ctrl+click extends a selection, and the wheel scrolls a `TextArea`.
- `onPaste` on an input receives the whole paste before it is inserted and can take it over; `onInputCut` reports text a field, its `maxLength` or the 4 MiB paste limit dropped, with a default notice (none for typing past `maxLength`); `rawPaste` keeps a field's pasted text as it arrived.
- In terminals that take pointer shapes, the pointer is a hand over a link or button, a beam over a text field and "not allowed" over a disabled control; every `cursor-*` class sets it.
- `SYTUI_SHIFT_CLICK=1` asks the terminal for Shift+click, which otherwise stays with the terminal's own selection.
- Key events carry `shortcutKey`, the key to compare with your own shortcuts: the US key at the pressed position when a modifier other than Shift is held on a non-Latin layout.
- `SYTUI_ESCAPE_TIMEOUT_MS` sets how long a lone Escape waits for the rest of a key sequence, for slow SSH links.
- The terminal window's focus is followed: `onFocus` receives its reports, `notify` stays quiet while the window has the focus (`always: true` sends anyway), animations slow down in a background window, and hover ends when it loses the focus.
- On Windows the mouse and bracketed paste are requested by default, and an app follows a window resize in Windows Terminal and WezTerm.
- `TerminalSurface` runs programs on Windows 10 version 1809 or newer, with keys, colours, exit codes and new sizes as on macOS and Linux.

#### Terminal and app

- A linear mode for screen readers: `run({ linear: true })` or `SYTUI_LINEAR=1`. It takes keys and echoes the focused text field, with passwords hidden.
- Linear mode says the highlighted row, with its state and place ("Banana, 2 of 7"), while a field or list keeps the focus. For rows of your own, set `aria-activedescendant` on the focused element and `role="option"`, `aria-posinset` and `aria-setsize` on the rows.
- Linear mode says slider values, mixed, required, read-only, current, level and place, and an invalid field with its error.
- Items of `ListBox`, `Menu`, `Tabs`, `GridList` and `TagGroup` publish their place in the set.
- `SYTUI_SCREEN_READER=1` draws everything as terminal text with ASCII borders and no animation.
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
- `pixelRect` on `onFrameAccessibility` nodes and `getByTestId` matches: the box in device pixels, or `null` with the cell layout.
- `SYTUI_SETTLED_FD=N`: the app writes `settled` to that file descriptor once its first screen is final.
- `SYTUI_HIDDEN_TEXT=1` puts the words of text drawn as pictures into the cells under them, unseen, so Kitty's own selection and copy find them. Off by default, needs Kitty 0.40 or newer, never inside tmux.
- The error code `SYTUI_HOST_OUTPUT_FAILURE` names a write that the output refused, such as a full disk.
- Terminal progress shows in Kitty 0.47 and newer.
- `sytui dev` in tmux says how to turn pictures on.

#### Testing, tools, packages and documentation

- `npx @synthryn/sytui-showcase` starts the component showcase without a checkout. It is published with every release and nightly; an unsupported Node version gets a message that names the supported ones.
- `sytui console` reads a running app from a second terminal: what it printed and logged. `sytui inspect` lists its elements with their text, place and styles, `sytui screen` shows what stands on the screen, `sytui frames` how long its frames took, and `sytui apps` which apps can be asked. They only read, and answer only the user the app runs as. An app under `sytui dev` can be asked, any other with `SYTUI_CONSOLE=1`; `--no-console` turns it off.
- `shift+f12` in such an app opens a panel that marks the element under the pointer or with the focus and shows its styles and the classes they come from.
- `sytui test` bundles and runs TypeScript tests, and `sytui editor-css` writes a stylesheet for Tailwind class completion.
- `@synthryn/sytui/lint`, a plugin for oxlint and ESLint with class, focus, keymap and component rules.
- `sytui starter --template chat|logs|settings` writes a tested example app, and new projects get `dev`, `lint` and `check` scripts, agent notes and the SyTUI skill.
- `@synthryn/sytui/bundler` with `writeRuntimeAssets`, which makes a bundled application run from its output directory. A bundler now takes unbundled modules and drops the ones an app does not use.
- Testing: `expectUsable`, queries by test id with their laid-out boxes, `AllBy` and focus queries, paste, tap, sideways `user.scroll`, ANSI and HTML output, cell colours, real-time waiting, and component timers in `user.advanceTime`.
- `@synthryn/sytui/testing/pixels`: `capture` runs an app behind a scripted Kitty terminal, `pixelGolden` and `diffPixels` compare its pictures, `renderToSvg` writes them. It needs the optional peer `node-pty` and does not run on Windows.
- `render()` of `@synthryn/sytui/testing` takes `renderer: "kitty"` to test `pixel:` classes and code for the pixel route without a terminal.
- Every package entry loads with `require()`, and the package imports under Deno.
- Native packages for Alpine/musl Linux (x64) and Windows (x64).
- A Node newer than the tested range runs with a warning instead of being refused, and the native packages no longer declare `engines`, so an install on an unsupported Node is repaired by switching Node.
- The npm package ships the documentation, `llms.txt`, the agent skill and the examples. The skill has a page with every component, pages for apps that come from the web or from Ink, and one on testing; a starter project gets all of them.
- New guides for CSS, debugging, CI testing, running other programs, updating from outside React, serving over SSH and moving from Ink or the web, and a [threat model](docs/threat-model.md).
- A guide with three complete apps: a to-do list, a chat and a dashboard.
- Showcase pages show every size and state, with grids for `HoverCard`, `ResizablePanelGroup`, `Sidebar` and `TokenField`, and an `ErrorBoundary` page.

### Changed

- On macOS the package is 2.7 MB smaller: its native module no longer carries symbols that nothing uses.

#### Development and speed

- `sytui dev` keeps state across saves with Fast Refresh, stays up after an error or a native crash, and keeps the running app when an edit has a syntax error. It limits V8's young generation to use less memory.
- Tailwind snapshots carry style records ready to use, so an app that has one starts faster. Regenerate snapshots to get it.
- With pixel graphics in Kitty and Ghostty, moving a box with `translate` sends no new image when nothing else is under it.
- The native module no longer accepts the eight mutation kinds that nothing sends.
- Frames with large pictures that did not change cost far less time and memory. Small pictures are sent inline, and large ones first take the faster way through files.
- Scrolling output in a terminal pane is drawn 3 to 30 times faster.

#### Layout, text and looks

- `run(<StrictMode>…)` runs effects twice on the first mount.
- Text, links, code and bold or italic runs in a paragraph, list item, heading, table cell or `div` wrap together word by word; copying keeps the space between styled words, and a link on two lines stays one link.
- Borders of 2px or more are heavy lines on cells, touching cell borders join, cell shadows end in half cells, and linear gradients show two colours per cell.
- `translate` moves boxes by whole cells on cell terminals.
- A transition takes its own duration, delay and curve per property, `linear()` and overshooting curves work, and it starts when its first frame is drawn.
- A closing `Sheet` stays until its slide has ended, on cell terminals too.
- `inline-block`, `inline-flex`, `inline-grid` and `w-fit` are as wide as their content.
- Selected text takes the theme's `--color-selection` and `--color-selection-foreground` colours, on cells and on pixels, and keeps bold and italic. Inverse video is used only without colours.
- A `Group` leaves a one-cell gap between its controls.
- With pixel text, a `Link` shows hover, press and focus by colour and underline instead of a fill.
- Charts take their default colours from the theme's `--color-chart-1` to `-5`.
- Text fields, selects and token inputs on cells keep their whole filled block when focused, invalid or disabled; a disabled one has the muted fill of a disabled button. A field that is focused and invalid shows both.
- The knob of a switched-on `Switch` lies inside its track on pixels, and stands out in light themes.
- Table rows on cells fill one row and there is no empty row at the bottom. A windowed table has a line under its header, and an empty table pads its message.
- `GridList` rows have no gap with pixels.
- On cells the x axis of a chart has a row of its own, and with pixels axis labels use the page font.
- Task boxes in Markdown are written `[ ]` and `[✓]` on cells.
- On cells the search icon is a magnifier (`⌕`) and the copy icon two sheets (`❐`) instead of `○` and `◘`.
- A focused one-row primary or destructive button keeps its fill and shows brackets on cells. Large fields on cells have wider padding, and small controls on pixels have smaller corners.
- The tracks of `ProgressBar` and `Meter`, skeletons and the spinner's frames are easier to see.
- Showcase cards, tabs and component stages share one look, and the editor page colours code like `CodeBlock`.
- A dialog has the same space above and below its content as beside it.
- A quiet small button no longer centres itself in a taller row or a column.
- The focused day of a calendar is underlined in text mode.
- The empty text of `Tree` and `TagList` is muted and inset, and `SidebarTrigger` no longer centres itself.
- On pixels `OverlayArrow` is a drawn triangle in the box's colours; a box or arrow with its own `className` or `style` keeps the character.
- On cells, headings of level 1 and 2 use the text colour, in Markdown too.
- A slider thumb shows on its track in the showcase Nord, Gruvbox and High contrast themes, which have new border colours.
- On character cells, `Toolbar` and `TagList` leave two cells between items, so a tag list wraps sooner. An own `gap-*` class still wins.

#### Behaviour of components

- A click goes to the topmost element under the pointer, as in a browser, and from there to its handlers. An opaque layer over a button used to press the covered button; now the button gets nothing. Give a layer of your own that only decorates (an icon, a badge or a ring over a control) `pointer-events-none`. A hairline thinner than half a cell still leaves its cell to a terminal that reports the mouse in cells.
- A disabled control keeps a click wherever it is hit, as in a browser: a press, `onClick`, a double click and a context menu on its label, however deeply nested, no longer reach the card around it, and `pressReceiver` answers the same. A disabled box that is no control lets them through, and `onPointerDown` still reaches the elements around either one.
- A closed `Select` steps through its options with Left and Right, and Space opens it after a typed letter unless it continues an option's name.
- An empty required date or colour field is judged only after an edit.
- Lists scroll to their focused row only when the keys or the program move focus; hovering scrolls nothing.
- `ToggleButtonGroup` is one Tab stop and the arrow keys move between its buttons. In single mode it is a `radiogroup` of `radio`s.
- Table rows are compact, and a table is one Tab stop whose arrow keys reach controls in cells.
- Tab into a list whose selection follows focus selects the focused item when nothing is selected.
- Tab into a `ListBox` or `GridList` with replace selection selects the focused item.
- Ctrl+Space toggles the focused collection item in the selection.
- Selectable menu items also run their action.
- Markdown links are not Tab stops when the document has no `onOpenLink` and links are not opened (`openLinks: false`).
- Tab in an open menu closes it and moves on; in an open select it also chooses the focused option.
- The first Tab or Shift+Tab on a control that has never shown `focus-visible`, such as the one that holds focus at start, shows it there and moves nothing; the next one moves on.
- The clear button of an empty `SearchField` calls `onClear` and focuses the field.
- Text in a tooltip can no longer be selected by dragging; a click on a tooltip reaches the control under it.
- The `target` of an `onContextMenu` event is the element that was hit, as in a browser, not the one with the handler.
- The command palette opens near the top and stays there while you type. A row that is too narrow drops its shortcut instead of cutting the name.
- The mouse wheel moves through `less` and editors in a terminal pane.
- Toasts that do not fit the window are counted instead of drawn off the screen.
- The "more rows" note of `DiffView` is a button, and each press of the note under a long `CodeBlock` opens more lines.
- `ref.focus()` from a press handler scrolls to its target, for every element, as in a browser. Pass `{ preventScroll: true }` to stay where the page is scrolled.
- A `Link`, `<a href>` or Markdown link without a handler of its own opens an http, https or mailto address on a click or Enter, not over SSH; `run({ openLinks: false })` turns it off.
- A Markdown link whose address is refused shows the address after its label.
- A `StrictMode` deeper than the app's top element no longer makes the whole app strict.
- A fast scroll in a windowed list mounts further ahead, so fewer blank rows show.
- A `Button` with `className="h-auto"` grows with its content and is never lower than its size, also where a `className` function adds `h-auto` to `defaultClassName`.

#### Terminals, input and settings

- `app.setKeymap` accepts a keymap with another chord time-out and applies it at once. A time-out of `0` waits for the next stroke.
- `ctrl+k` in a keymap means Ctrl+K, whatever the letter's case, `plus` names the `+` key, `ctrl` works in object form and a command may have no keys.
- Bracketed paste and the enhanced keyboard flags are on whenever the app owns input, also with mouse tracking off.
- Pasted text is normalised (line endings become LF, control characters are removed, single-line inputs take line breaks as spaces and lose surrounding ones), one paste may be 4 MiB, and malformed UTF-8 arrives as U+FFFD.
- `parsePastedPaths` reads Windows, UNC and escaped forms correctly, and `receivePaste` reads one unquoted path per line when the files exist.
- `type="password"` on `Input` and `<input>` draws bullets, copies nothing and keeps the value out of the accessibility tree; it was drawn in clear text before.
- `NO_COLOR` removes colour and selects the cell renderer unless `SYTUI_RENDERER` is set: borders stay Unicode unless ASCII is asked for, and an explicit colour setting outranks it.
- `contrast-more:` and `contrast-less:` follow a contrast preference and no longer match under `NO_COLOR`; `forced-colors:` still does.
- `SYTUI_REDUCED_MOTION`, `SYTUI_CONTRAST`, `SYTUI_COLOR_SCHEME` and the macOS or GNOME accessibility settings are honoured.
- A clipboard write receipt says whether the terminal is known to take it (`acceptance`: `expected` or `unconfirmed`), and `CodeBlock`'s copy button reads Sent or reports failure instead of Copied. Konsole is no longer counted as taking OSC 52.
- The external editor has no time limit unless one is set.
- Rex 1.0.1 and newer gets pictures by default. Older versions stay on cells; `SYTUI_RENDERER=cell` still forces cells.
- `copyOnSelect: "auto"` copies wherever text is drawn as pictures, also in hosts that copy a selection themselves, such as Rex.
- The app draws ASCII where the locale is `C`, `POSIX` or names another character set than UTF-8.
- Programs in a terminal pane can no longer send control sequences as raw 8-bit C1 bytes; the `ESC` forms work as before.
- An `@import` other than `tailwindcss` is skipped and logged instead of stopping the app.
- On a non-Latin layout, `shortcutKey` names the US key for a plain letter too, where the terminal names it.

#### Packaging and documentation

- `THIRD-PARTY-NOTICES` carries the licence texts of the syntax grammars built into the native module, and the CJK font licence opens with its copyright line.
- `pnpm media` builds the packages and makes every documentation picture from the repository alone; `pnpm media <directory>` writes them there to look at first. The animation needs `ffmpeg`.
- The documentation site has a description per page, a sitemap, a link preview picture and a picture on each component page.

#### Components and styling

- Accessible names follow the web: a list, form, status, group or list item is no longer named by what it holds, only by `aria-label`, `aria-labelledby`, a fieldset's `legend` or `title`. Tests that found one by such a name can read the found node's `text` instead.

### Fixed

#### Starting, ending and errors

- An app with more than 4,096 elements that have `hover:`, `focus:` or `group-*` styles no longer ends with "style state evidence exceeds the retained node limit".
- More content than an app can hold (65,536 elements, 4 MiB of text, 256 levels) no longer ends the whole app: the nearest error boundary shows its fallback, and the content comes back once it is shorter. `Markdown` shows the beginning of a text that is too long, says how many lines are shown, and shows more once there is room. In a chat of many `Markdown` messages the newest stay readable, also while one streams, and the oldest give way: they show a line that says there is no room. A `Markdown` of 9,000 short paragraphs, refused before, now fits, and an app with close to 65,536 elements no longer ends at the next key.
- Errors in commands, `useAction` handlers, `onKey` and terminal pane handlers no longer end the app (they go to `onError`), and `ErrorBoundary` reports a failure once.
- Odd values no longer end the app: control characters or odd ARIA values, many thousands of list items, oversized or very tall boxes and texts (a text over 65,536 bytes is replaced by a notice), a cut emoji, and a `<span>` whose content changes between text and elements.
- A failed run releases the terminal and its log. After exit, `rerender` does nothing and `whenIdle` resolves; an async `app.interaction` dispatch that finishes after a close was asked rejects.
- `process.exit()`, an immediate end, a crash or a kill leave the terminal usable: modes, cursor, background, keyboard flags, window title, margin and colour-scheme reports come back, no terminal answers reach the prompt, text written right before the exit is printed once, and refused progress is not cleared.
- `console.log`, warnings and crash reports no longer paint over the page or vanish with it; after a crash, stderr that goes to the terminal is printed (held `console.log` output is lost then).
- A dialog that opens or closes while the window changes size, or Ctrl+Z followed by `bg`, no longer ends the app.
- Ctrl+C, `exit()`, SIGTERM and SIGHUP end an app at once, also while it animates, on a terminal that stopped reading, or while its terminal is lent. A pending style snapshot is kept when a signal ends the app.
- An app that ends on a terminal that stopped reading no longer hangs on the `console.log` and error text it still has to print. Once the terminal has taken nothing for half a second, the rest is dropped, and the app says how many bytes on stderr and in the log. A slow terminal still gets all of it. The terminal itself is put back as it was once it reads again, also after the app has ended, unless another program has the terminal by then.
- Ctrl+C behind much unread input ends the app sooner, and it no longer hangs on a terminal that stops reading before the first page or while mouse modes switch.
- An app gets keys, pastes, mouse events and resizes while its terminal has stopped reading, so one that turned the interrupt key off and handles Ctrl+C itself can end with `exit()`. Before, they waited until the terminal read again. Not on Windows.
- A Ctrl+C that a busy app has not read for 5 s goes before the keys and text typed ahead of it, which are dropped. What the app does with the key stays the same. Ctrl+C also ends an app that stands still with more than 500 unread keys before it. Behind megabytes of keys and mouse reports, a busy app now sees the key within seconds; before, it could stay in the terminal for a minute. An app under keys or mouse reports without end goes on drawing, and handles those that wait behind a frame faster.
- While an app closes on a slow terminal, its timers and other work go on. Before, each try to close could hold them up for 100 ms or more.
- A signal that ends an app whose close takes too long puts the shell's own line mode back.
- An app started in a terminal that has stopped reading waits for it instead of ending with an error, and Ctrl+C ends it. One that ends while it starts leaves no answers of the terminal in the shell.
- An app starts with `TERM=vt100` or `ansi`, in a deleted folder, in a folder whose name holds a control character, and after a package file was touched while it ran. A wrong `footerAnchor`, `exitFooter`, `resizeScrollback`, `resizeScrollbackLimit`, `screenMode` or input binding is refused by name before the terminal opens.
- Suspending stops the whole process group, is refused when no shell could continue the app, and never hangs or closes the app; a resize while suspended is followed on resume.
- An app with a precompiled class snapshot no longer ends with "retired style program is still attached", and `tailwind.theme` may use `prefix(...)`, `--*: initial` and colour resets.
- A closed or restored-mode failure is no longer reported when the terminal window closes.
- Links go on working after 65,535 different addresses.
- Terminal progress is removed when the app closes, even if the terminal refused an earlier removal.
- An app under load no longer ends by itself with an error while its input queue is full, also when it draws the screen again after a resize or Ctrl+L, stops on Ctrl+Z or was busy for ten seconds. A full redraw that waited for room there is no longer lost when the app changes the screen meanwhile. Titles, progress, clipboard text, the working directory and `clearScrollback` wait for room instead of failing. An app that ends no longer reports an error for a resize that still waited or a frame the terminal never took.
- A key pressed while a frame is replaced before it is shown is delivered. Before, the app could end without a message.
- Any number of boxes with backgrounds may lie over one another. Before, an app ended with `compositor background work exceeds ... cells` when cards, rows and menus together covered more than eight times the screen.
- Content hidden by `Suspense` or `Activity` is given up with the page around it. Before, an app that changed such pages often ended at 65,536 elements although few were mounted.
- An app whose rows keep changing while its terminal takes no output no longer ends with "commit bytes … exceed limit": only what is still on the page waits.
- Dragging the window while a very large page appears or goes no longer ends the app with "Maximum call stack size exceeded".
- Elements can be nested 256 levels deep instead of 48, so an app with many wrappers, or components in components, no longer meets the limit.
- `capture` says which limit a page went over when it is drawn in cells instead of pictures.
- A page that shows several long texts at once, a dialog with long texts, and a large screen full of a script such as Hindi or Japanese no longer end the app. Neither does a text just below the limit of 65,536 bytes that wraps, nor, in Kitty, a line of more than 32,768 characters.
- In Kitty, long texts that hold more than 64 KB together no longer turn the page from pictures into cells while they are in view.
- Selecting in a long text that is `uppercase`, `lowercase` or `capitalize` and wraps inside its words no longer fails near its end.
- Many quick clicks on a button that the next frame moves or removes no longer end the app.
- An open popover or menu whose trigger disappears stays where it was until the app closes it. Before, the app ended with an error.
- `whenIdle()` and the calls of `user` in `@synthryn/sytui/testing` also resolve while a spinner turns on a slow machine: they wait for what was asked for by then, not for the app to rest. A text selection is painted then too.
- `whenIdle()` called in a hook the app waits for, such as `onKeyAsync`, only rejects. Before, it also closed the app.
- An app that is closed while it starts restores the terminal also when its input queue is full.
- Many keys at once no longer end an app whose key handler is slow and asynchronous. Before, more than 64 waiting groups of keys did.
- In a busy app, an arrow or another key that arrives in two parts stays one key. Before, it could turn into Escape and single characters, which closed menus.
- After a failed write to the terminal, keys, resizes and other requests wait until the screen is repaired. Before, one that came too early could end the app. The refusal has its own code, `SYTUI_NAPI_OUTPUT_RECOVERING`.
- A window resize no longer ends the app with `getWindowSize ENOTTY` when Node cannot read the size of its stderr or stdout.
- Ctrl+Z while several page changes wait for the terminal no longer ends the app.
- A flood of keys into a text field no longer ends the app with `commit bytes … exceed limit`. Between two frames only the last text and the last value of a property are kept.
- Pasting more than 4 MiB into a busy app no longer ends it. The app stops reading until it has caught up, so nothing of the paste is lost.
- An app stopped from outside (`kill -STOP`), also while it starts, hears keys again and repaints after `fg`. Before, only Ctrl+C reached it.
- A window resize at the moment `withTerminal` lends the terminal no longer ends the app.
- Ctrl+C pressed just before `withTerminal` lends the terminal is no longer lost, and an app that closes at that moment, or is asked for its terminal while it closes, no longer ends with an error.
- Keys typed while an app closes are no longer lost when another `run()` follows at once, as when a program changes its screen mode, nor are keys typed while `withTerminal` gives the terminal away. The terminal also shows what is typed between two runs for a shorter time.
- SIGTERM and other signals that arrive while an app gives its terminal back end the program. They were lost.
- A key held with Hyper no longer ends the app. Key handlers receive it with `hyper` among its modifiers; it runs no command and does not move the focus.
- An app that is killed leaves the terminal as it was in three more cases: where it switched right-to-left text handling on, under an open menu in a split footer (keys kept arriving in another form), and in linear mode (pastes stayed marked and the line mode raw). It also leaves no progress on the tab and no link open, and right-to-left text handling is switched back where the app could not close properly at `process.exit()`.
- The showcase keeps its page while a key or the wheel arrives in its first moments. Before, on a slow machine, it could open again at the top without what was typed or scrolled.
- `supports("images")` stays `true` and `useEnvironment().graphics.renderer` stays `observed` while the user types, points, scrolls or pastes. Before, both changed for a moment with each key, and a component that used them rendered again.

#### Split footer and inline mode

- Printed lines and scrollback are no longer lost or erased, and no old footer rows stay behind, when the footer starts, grows, shrinks or the window is resized (in Kitty, WezTerm, Rex and terminals that cut lines; for tmux see below), during slow or refused writes, at large or rapid output, and at close or suspend.
- A kept footer stays whole and readable after exit, with the prompt outside it, and follows `footerHeight: "auto"` after a resize.
- Console output appears complete, in order and at once; of more than 1 MiB waiting for the terminal the oldest lines are dropped and a line says how many. Rows not yet at the terminal are printed on exit.
- Printed text takes the page's background, a filled footer row no longer colours the rows above it, the caret stays in its field while lines are printed, and C1 controls in captured output are treated as their escape forms.
- Making a window smaller and back again at once no longer leaves a second footer in the scrollback.
- A kept footer no longer disappears when the app ends while the window is being resized, and in Ghostty lines printed during a resize have no blank rows between them.
- In Kitty from 0.43 on, a line printed while the window changes its size is no longer lost under the old footer or joined to one of its rows.
- With mouse capture on, a click, wheel step or pointer above a split footer no longer ends the app, and presses nothing in the footer. A drag that leaves the footer upwards keeps its selection or slider.
- A menu that closes, also a small one opened with a key or a click, leaves no blank rows above the prompt in WezTerm, in Ghostty and in tmux before 3.7. Lines printed while it is open no longer clear it, and keys are reported the same way meanwhile.
- A menu that closes after the window got narrower no longer erases the last printed line.
- An app stopped with Ctrl+Z right after a print under an open menu goes on with `fg`.
- With `resizeScrollback: "rebuild"`, lines no longer appear twice after a tmux pane gets narrower while the footer stands above the bottom.
- A reply that moves from the footer to `<Scrollback>` in one state update stays on the screen: it no longer disappears for a moment, up to a second under an open menu in Ghostty. The footer no longer goes blank for a moment when its height changes.
- In tmux, a tall footer no longer stays away, with printed lines coming only every two seconds, after one of tmux's answers about its size was lost.
- An invalid exit code in `<Scrollback mark>` no longer stops later items, and Kitty no longer erases messages marked as prompts on resize.

#### tmux, Rex, Windows, SSH and other terminals

- On Windows, SyTUI starts only the `powershell.exe` and `rundll32.exe` of the Windows folder. Before, a program of that name in the folder an app was started in could be run instead.
- Whether an app runs in tmux is decided by the terminal's name, not an inherited `TMUX`: pictures show again in windows opened from a tmux shell, copy on select works there, and `useEnvironment()` reports tmux only where it is (also over SSH).
- In tmux, a split footer no longer loses a printed line, shows one twice or mixes its text into other rows when the pane changes size, and typing and printing go on while tmux answers slowly.
- In tmux, a reply that streams while only the height of the pane changes leaves no old rows in the scrollback, but for some in rare cases. Where the width changes, the rows tmux has moved there stay, and they can be more than before.
- In tmux: pictures no longer go missing or cut holes when sheets, palettes and dialogs open, a missing `tmux` program or failed copy no longer ends the app, and a selection is copied by default. A clipboard write also reaches `set-clipboard on` when `load-buffer` fails, and a write tmux would drop fails.
- In tmux 3.4 as Ubuntu 24.04 builds it, the first pictures of a page no longer go missing: tmux read one of SyTUI's questions as a picture of its own and then dropped what followed.
- In Rex: no coloured strip or old footer rows at the edge, a Kitty window opened from a pane is treated as Kitty, and older versions and VS Code keep synchronized frames.
- Windows: console modes and code page come back after a closed window or a blocked write; closing the window runs the shutdown; a failed start no longer mentions terminfo; logs go under `%LOCALAPPDATA%`; old picture files are removed; stderr no longer writes over the page.
- Under GNU screen, titles and notifications are ASCII and arrive whole, and `FORCE_COLOR=3` gives 24-bit colour. Apple Terminal over SSH no longer prints picture questions. Kitty before 0.40 shows headings at normal size.
- Terminals that fail a picture check or show no pictures get cells laid out for cells; the renderer and image capability say so; the real cell size is used when the terminal answers no query; a terminal that does not answer status queries keeps its pictures.
- Replies meant for an earlier program are not taken as answers, keys typed ahead are kept, forged terminal replies typed into input are ignored, and an SSH link no longer leaves answers at the prompt on quit.
- A key typed while the app is starting no longer leaves it on cells in a terminal that draws pictures. The first frame waited for an answer that could not be read while the key waited for that frame.
- With several apps in one process, each app has its own drag and drop.
- A dragged item goes to the list shown under the pointer where lists lie over each other, and no longer to a list on the page behind an open dialog, by pointer or by keyboard.
- With several apps in one process, menus, rows with buttons, `FocusScope` and `useFocusManager` use the focus of the app they are in.
- With several apps in one process, each app follows the focus of its own window for animations and notifications.
- With several apps in one process, each app has its own clipboard route. An app on a stream of its own runs no clipboard program of the machine; a copy its terminal cannot take settles with `ok: false`.
- An app on streams of its own, such as an SSH channel, takes `TERM`, colours, the locale and preferences from its options and not from the environment of the process. It leaves signals and uncaught errors to the program that serves it, Ctrl+Z is an ordinary key, and links are left to the person's terminal or to your handler. A program that opens the terminal it was started on itself, as `producer | tool > file` does with `/dev/tty`, is recognised and keeps everything. Where both streams are wrapped, set `remote: false`: otherwise the app neither restores the terminal at SIGTERM, SIGHUP or an uncaught error, nor ends with exit code 1 after a failed run, nor stops at Ctrl+Z, nor opens links or copies through tmux. `SYTUI_LOG=warn` names such an app. It reports a working directory once you call `setWorkingDirectory`.
- Ctrl+Z while a frame is being drawn or sent no longer ends an app on streams passed with `advanced.input` or `advanced.output`: it comes back with `fg`. It ended with `SYTUI_HOST_TRANSACTION_INVALID`.
- `useApp().suspend()` names what an app on streams of its own needs for job control: `remote: false`, or `jobControlSource` with `jobControlStop`.
- An app that ends unsubscribes from the Tailwind compiler the apps of a process share.
- `withTerminal` lends the terminal of its own app; the other apps in the process go on. Keys typed before an app ends are dropped with it unless the next app takes them.

#### Keys, mouse, paste, selection and clipboard

- Ctrl and Alt shortcuts work on non-Latin keyboard layouts; Alt, Ctrl+Alt, keypad and function keys are reported on bare terminals and with the Kitty protocol under Caps or Num Lock; pasted text arrives as one paste with mouse tracking off.
- Super with the arrows, Home, End, Delete, Page Up, Page Down and function keys arrives in terminals that confirm the Kitty keyboard protocol.
- A key sequence in progress survives a change of commands. Keymap errors name the faulty field.
- Clicks work without any-motion mouse reporting; a second button, Back and Forward no longer disturb a click; drags on buttons no longer select text; clicks pass through `invisible` and `pointer-events-none` content; a restyle is honoured by the next click; a lost button release or stray size report no longer leaves hover stuck or repaints without end.
- Wheel: one notch scrolls three rows, the wheel stays with popovers, menus and toasts, a long table with a sticky header settles, and the wheel scrolls with mouse capture off.
- A scroll box whose first visible child is a `relative` inline element stays where it is when content grows below it. Before, it moved by the offset of that element each time.
- After a change of the font size, `sytui console` and `pixelRect` tell boxes drawn between two rows in pixels of the new font.
- One step of the wheel scrolls a box no further than it is high or wide. Before, a box of one or two rows skipped rows that were never seen.
- Several wheel steps that arrive at once scroll equally far however long the app takes to handle them. Before, a slow app could scroll three times as far.
- Selections copy the source text (tabs, soft-wrapped lines, list markers, table cells, no drawn lines), a single-cell click neither replaces the clipboard nor takes Ctrl+C, a drag past a scroll edge scrolls, Markdown paragraphs and tall text can be selected, a double click selects a word with pictures, and new selection colours apply at once.
- Dragging a selection past the edge of a `VirtualFeed` copies everything it went over, also while items grow, arrive or are dropped. A drag keeps up to 10,000 rows beyond the screen and scrolls no further then. Headings and footers that stay in place no longer mix into the copied text.
- Moving the mouse quickly while selecting no longer ends an app that is served over SSH or runs on its own streams.
- Text inside an element with `onClick` or `onPress` can be selected with the mouse. A drag selects and does not click, and a double click selects the word. Buttons, list rows, tabs and other controls keep their text to themselves.
- A wheel report under a test runner's fake timers no longer ends the app.
- Selected text and a block caret stay visible in a field over a box that is drawn as a picture, such as one half a row in or with round corners.
- In a word-wrapped `TextArea` a blank at the end of a full row no longer starts the next one, as in a browser.
- The clipboard helper reads text copied by `xclip` or `xsel`, a read can name the app (`appName`), an unanswered probe no longer turns reads off, and reading while the terminal is lent says `SYTUI_CLIPBOARD_UNAVAILABLE`.
- `useApp().chordPending` and the `onKeyDownCapture` and `onKeyUpCapture` element props are in the types.
- Page Up, Page Down, Home and End scroll the page before any focus shows, and an `onKeyDownCapture` handler counts every press of a held arrow key.
- Copying rendered Markdown keeps the address of a link it refuses to open.
- A selection drag that starts on the border or bar of a scroll area scrolls it and copies what it passed.
- A selection stays when the mouse button is let go while the drag still scrolls, and holds the text shown at that moment. When the terminal reports no release, as it can outside the window, the drag ends at the next move without a button.
- When a selected row changes, comes or goes together with the last scroll of a drag, the selection is dropped, as without a scroll. Before, other text was marked than was copied.
- Tab passes over a control that is `hidden`, or in a `hidden` box, on a page taller than the screen too. Before, it got the focus there and Enter pressed it.
- A run of bytes that are not UTF-8 in typed or unbracketed input is one input error, not one for every byte.
- When a terminal loses the release of a click that closed a popover, or changes its size while a button is held, the next click counts again. Before, it did nothing.

#### Terminal panes

- `TerminalSurface` behaves more like Kitty and xterm (scrollback of short panes and regions, alternate screen, soft reset, alignment pattern, unknown style codes, bursts of short lines) and draws all 16 ANSI colours readably.
- It receives Ctrl+C, queues input, keeps colours after many styles, cuts long titles, logs refused clipboard text, and closes without hanging.
- Bad or hostile output (C1 bytes, malformed UTF-8, stray high bytes, endless combining marks, terminal queries, repeated clears) no longer stalls, ends or blanks the pane, and resizing near the memory limit drops the oldest history instead of failing.
- Text that the program in a `TerminalSurface` conceals, such as a password it prints with SGR 8, is blank. It was shown in clear. Selecting and copying it gives spaces.
- Text that the program in a `TerminalSurface` crosses out (SGR 9) is crossed out.

#### Forms and fields

- Forms: disabled and read-only required fields do not block a submit, one Enter submits a corrected form, resets call `onChange` once, errors no longer linger after a reset or successful submit, server errors on dates stay until edited, a single `Checkbox` shows its error, and `ColorField` with `channel` runs `validate`.
- Invalid checkboxes, selects and dates are published and coloured as invalid and stay readable.
- Date and time fields and calendars: the whole box takes clicks, right-to-left dates read correctly, a focused part keeps its first character and colour, a drag can finish a range started with a click, disabled and read-only calendars differ from editable ones, and a picker's calendar fits a low window and scrolls to the focused day.
- `TextArea` moves the caret at its ends like a browser; `%`, `calc()` and min/max heights work on inputs and text areas; a long value shows its end and caret; `TokenField` keeps typed text on leaving or submit.
- `NumberField`, sliders, progress bars and meters handle steps, non-numbers, narrow boxes and labels; the wheel steps a `ColorField`.
- An app that replaces an input's value during an input method composition no longer causes an endless loop, and the composition ends.
- Handlers of `useAction` receive the interaction as their second argument.

#### Lists, tables, overlays and other components

- A scrollbar thumb of your own (`scrollThumbFor`) goes away when its list stops scrolling, loses its `scrollId` or is removed, and comes back with it. Before, it kept its last size. A box that is no thumb any more has its own size again.
- Text that is taller than its box shows past it, as in a browser. Before, its lines below the box were cut, and a long text in a scrolling row (`flex` with `overflow-y-auto`) turned blank once its first lines were scrolled away.
- An unknown `variant` or `tone` draws the default one and is logged with the names that exist; `Notice` no longer fails on one.
- Keyboard focus is visible on every component; hover, pressed, read-only, invalid and disabled states have their own readable looks in every built-in theme, in 16 colours, without colour and in ASCII (where buttons, badges, chips, tags and brackets keep their shape).
- Controls keep their size and shape: `Switch`, `Radio`, `ToggleButton`, `Button`, `Keyboard`, tabs, ticks and dots, tokens, sidebar parts and the select-all checkbox.
- Lists: a keyboard drag scrolls to each target, items of one or two rows take drops, a tree item cannot be dropped into itself, Shift+Space selects a range, an empty list or tag list takes focus, type-ahead keeps Space to itself, and removing the focused row keeps focus on a neighbour. Search finds accented text.
- Tables: content-sized columns, no key warning for grouped headers, headers that stay opaque while scrolling, rows even and centred, a visible column resize handle at any width, and rows and tags no longer read their buttons as part of their name.
- Overlays: they stack in the order opened, a closing modal ignores keys, content does not inherit the trigger's size, tall ones stay inside the window and scroll to the focus, dialogs scroll with header and footer in place, popovers close with Escape, Tab and arrows work inside them and in a `Toolbar`, and a right click in a dialog opens no menu behind it.
- Toasts close on time, keep focus and count the rest; long tooltips wrap, stay while hovered and close on Escape; a `Sheet` slides with motion variables and takes `autoFocus`; `initialFocus` yields to `autoFocus`; a page key or Escape no longer lights a focus ring at start.
- Live regions speak once when they change; toggle buttons report whether they are pressed; a `Button` joins labels across `false` and `null`; a `Group` in a picker popover no longer ends the app.
- Charts start bars and areas at zero, place series side by side, hang negative bars, label ticks evenly and no longer paint over axes; series differ in colour and mark on cells.
- On terminals without pictures, chart bars end at an eighth of a row, or of a column in `mode="rows"`, so values such as 70 and 100 no longer look equal in a small chart, and a small value stays visible. Positive and negative bars meet at one line instead of overlapping by a row.
- `DiffView` reads quoted file names, shows renames, binaries and a changed last line break, marks cut lines and draws long edits faster; `Markdown` keeps streamed tables and links equal to the finished text, wraps long words, keeps columns, stacked rows and right-to-left cells apart, and lets `copy` keep data attributes and `aria-label`.
- `VirtualFeed` keeps a reader where they scroll. A scroll closes a tooltip that left the view, and arrow keys keep their focus under a resting pointer.
- `VirtualFeed`: one `jumpToTail()`, or `scrollToIndex` to the end of the newest item, reaches the very end and stays there while the items at the end are still being measured; before, it could stop several items short, above all on a slow machine. It also works while the feed mounts and counts items added in the same update. Any other scroll of the feed (wheel, keys, moving focus out of view, `scrollIntoView`, another call) or a press on it ends it at once; scrolling a small box inside an item does not. With `followTail={false}` it stays at the end of the item that was newest until that has not grown for one second, for three seconds at most, also when the window is resized meanwhile, and never follows later items.
- A `VirtualFeed` that follows its end no longer takes a reader back who scrolls up by a row or two while an item grows.
- `scrollTo(Infinity)` on a scrolled element goes to the end of what the next frame lays out, also when its content grows in the same update.
- `focus()` scrolls to an element also when it is called while a frame is on its way to the terminal, or in a layout effect.
- Closing a dialog, sheet, popover, menu, hover card or the last toast gives the focus back without scrolling, however it is closed. A page you scrolled meanwhile stays where it is, and a chat at its end goes on following.
- A control with `autoFocus` in a message that a `VirtualFeed` mounts out of view takes the focus and moves nobody: the wheel goes past it, a reader further up stays, and the feed still opens at its end. This goes for fields, lists, tags and calendars too.
- `VirtualFeed` with `initialItems={0}` mounts one item instead of staying empty or failing with "Maximum update depth exceeded" on a jump.
- A list that follows its end, or a box you have scrolled, keeps its place when the terminal reports its cell size or graphics after the app has started, or when they change later.
- Scrolled boxes keep their place after a frame that could not be written.
- A box you scrolled no longer jumps back to an older place when something else on the page changes after a resize or an edit moved its content.
- The focus scrolls to its element also when text elsewhere on the page hangs over its box, when the element stands far below the box that holds it, and in two scroll boxes at once. An element longer than its scroll box shows from its start, and nothing moves while it fills the box, as in a browser. An element that `translate` or `scale` moves comes into view where it is drawn.
- `scrollToIndex` puts the item where you asked, also near the first and last items a feed has mounted, and fast Page Downs no longer skip to its end.
- `VirtualFeed`: `scrollIntoView()` on an item that a running `scrollToIndex` has just mounted brings it into view; the feed no longer takes the item away again.
- `followEnd` takes effect from the frame after it is set.
- The type error for `onClick` on list, menu and tab items, and on a `Breadcrumb`, names what to use instead.
- `DiffView` keeps its lines inside the block with `layout: "pixels"`, and the grip of a horizontal resize handle is drawn flat.
- An absolutely positioned box in an open overlay is clipped by its containing block, as on the page, and no longer by every box between the two.
- Small tags keep their height of one row where controls are drawn as pictures, also around taller content. Their height class was cut apart with the corner class.
- In a confirm dialog written before the dialog that opens it, links, the wheel and the page keys work: the dialog that is painted on top is the one that gets the input.

#### Layout, CSS and colours

- On cells, shadows, outlines and radial gradient sizes follow the terminal's real cell size.
- A repeating gradient with very many stops in `px` is always drawn.
- Gradient stops take `px`, `rem` and `calc()`, also in repeating gradients. Before, such a gradient was not drawn.
- Colour transitions mix in Oklab, as browsers do with Tailwind's palette: red to green passes through orange instead of olive.
- On cells, a ring or outline keeps its place while an end of its box is scrolled out of view.
- Hand-written CSS: layer order, selector lists, `:root`, `:host` and `html` variables, `@import "tailwindcss"`, `@layer` with class rules in `@media`, `@supports` and `@container`, nested rules, shadcn HSL triplets; one unusable rule no longer drops the others, errors name `tailwind.theme`, and strict mode accepts classes naming `svg`.
- Layout: no stale sizes after changes, percentage offsets and `calc()` resolve, rows fit `flex-1` items, reversed rows keep their places, a menu escapes clipping, fixed boxes stay put, overflow and long lines can be scrolled to, and a change lays out like a fresh draw.
- Styles: `whitespace-nowrap`, `break-all`, truncation and clamping with inline boxes, `normal-case`, `not-italic` and `break-normal` overrides, negative scale reported as unsupported, `group-hover:focus:` accepted, `color: inherit` without a warning, inline styles read theme variables, and warnings name the class string.
- Colours: `assessStyleContrast` reads hex, `rgb()`, `oklch()` and `color-mix()` and translucent text; a missing `var()` keeps the default; text stays readable on 16 colours, strong colours keep their hue, borders of different sides draw, gradients mix as in a browser, translucent borders and large radii paint evenly, and text opacity applies.
- A CSS rule nested under a selector list, such as `.a, .b { &:hover { } }`, applies.
- With a `colorDepth` of `"monochrome"` or `styleEnvironment.noColor`, the app is drawn in cells as under `NO_COLOR`, so fields keep their edge.
- In 16 colours the scrim of a dialog dims a light page to grey, not to black, and in 16 and 256 colours the corners of a rounded box match the rest of it.
- In cells a box with a gradient keeps its border.
- A `sticky` box in a fixed or absolutely positioned box no longer sticks to a scroll container that does not scroll it.
- A `fixed` box without insets in an absolutely positioned box stays where it is when a container that does not scroll that box is scrolled.
- Moving, wrapping or removing parts of a page no longer ends the app, and no longer leaves a box at its old place or size until something else changes.

#### Text and languages

- Lines break where a browser breaks them (also Thai, Lao, Khmer and Burmese), long words and unspaced text no longer freeze or cut, wrapped code and diffs break between words.
- Arabic, Hebrew and Hindi keep their letters and order (in xterm and Alacritty too, and with pictures), direction marks take no cell, narrow emoji leave no remnants, Sinhala and Indic words stay whole in titles, and bold CJK and Arabic are bold.
- With pictures, scripts such as Hebrew, Hindi, Khmer, Burmese and Korean are drawn in the font the system uses for them, not in a monospaced one or, on macOS, as boxes with a question mark. Long texts in them no longer stop the app for seconds, and joined emoji no longer take 190 MB of memory on macOS.
- In cells, joined letters of Khmer, Burmese, Balinese and Javanese and Thai words such as น้ำ have room for all their letters, and Kitty draws them, and those of Hindi and Bengali, across two cells instead of cutting them to one.
- Copying keeps spaces between styled words and Tab-containing text reads without errors.

#### Drawing with pictures

- Over SSH, a large window no longer turns to cells for up to a second when a dialog or palette opens, or with each letter typed or arrow key pressed in it. The page stays until the pictures of what is new are sent, for a second at most, and a letter in such a palette sends about 20 kB, not 190. Clicks and keys go to the page you see until then. A page that scrolls keeps moving and does not wait for its pictures.
- Pictures that were still on their way when an update of the page failed now arrive. Before, they stayed away until the next change.
- A dialog or palette opens faster over a page with a chart or with fixed-width text on a picture: the pictures of the page stay, and only the dialog is sent. In a window of 200 by 55 cells that is about 28 kB, not 160.
- A page that asks for more pictures than a limit allows no longer flickers between pictures and cells. It stays in cells, and the change that makes it clearly smaller brings the pictures back at once.
- A large terminal full of coloured code, and pages with thousands of small texts in a proportional font, keep their pictures. Before, they were over a limit and drawn in cells.
- Text no longer disappears where a box moved by `translate` was laid out, such as code beside a sheet while it slides in or out.
- A box drawn elsewhere or in another size by `translate` and `scale`, such as the fill of a `ProgressBar`, hides the text under the place it is drawn and no other. It also moves with a parent that has no size or is out of view, stays inside a parent that hides its overflow, and a parent with `overflow: hidden` scaled to nothing no longer stops the app from drawing.
- Pictures stay in place when overlays open over them, only what changed is sent, large ones spread over frames, scrolled fields redraw, translucent ones keep their opacity, photos stand upright, a picture that cannot be decoded says why and calls `onError`, and resize, tmux reattach and late pictures are handled.
- Text and controls keep their place: labels level with values, short text centred, carets exact between letters, fields level with buttons, rows not half a row off, filled children meet rounded borders, popover arrows point from outside, `ProgressBar` and `Meter` fill from the start, braille draws as dots, and the pointer reaches the whole of a control.
- The margin takes the page's background, opaque boxes stay opaque on translucent terminals, a plain fill hides text under it, and a cell inside a coloured box is always painted.
- With `text: "terminal"` in Kitty, `pixel:` classes apply to the pixel surfaces and `cell:` classes do not.
- A card with a shadow shows one border from its first frame, not two.
- In terminals with Kitty graphics, a panel that waits off screen and slides or grows into view is drawn on its way in and when it has arrived, with all that is in it, however far away it waited. One that slides out of a scroll box is cut at the edge of that box.
- In terminals with Kitty graphics, a box moved by `translate` or `scale` is clicked and hovered where it is drawn, no longer where it was laid out, and a popup opens beside a button where `translate` has it.
- The part of an element that reaches out of its parent's box takes clicks, hover and the wheel, as in a browser, unless an `overflow` cuts it; hit regions no longer have an `ownerSpan`.
- In terminals with Kitty graphics, a box that stands half a row off the cells keeps its first or last half row at the edge of a scroll box while it or the scroll box is moved by `translate`.
- A `SharedElement` whose move is interrupted starts again from where it was drawn.

#### Speed

- On a terminal that shows pictures, the installed fonts are read in the background after the first picture, so the first letter no bundled font has (some kanji, traditional Chinese, Korean and other scripts) no longer holds up frames and keys while they are read.
- Moving the mouse over buttons and fields stays fast on long pages: on 5,000 lines of Markdown the first frame took 196 ms and takes 40.
- Typing, hovering and focus moves in large apps do work only for what changed, keys are handled before the next frame, long code and diffs are highlighted once, large pictures are not decoded every frame, scrolling sends far fewer bytes, and program output without line breaks no longer grows memory.
- A long text typed or pasted without bracketed paste onto a list, tab list or select no longer blocks the app for seconds.
- Typing in a field stays fast on long pages that hold a button or a growing field, and a scrolled line no longer lays out the whole page again.
- An open menu, popover or dialog no longer makes each key, click and scrolled line slower on a long page, and neither do several sessions in one process.
- Scrolling a long document is faster: in 5,000 lines of Markdown, a line scrolled with the wheel showed after 109 ms and now shows after 83. An arrow key that scrolls took 103 ms and takes 79.
- Adding a paragraph to a long document is much faster: at the end of 5,000 lines of Markdown it took 0.83 seconds and now takes 0.13.
- A Markdown document with code blocks shows its first picture sooner: a code block no longer waits until the grammars of other languages are ready. For 200 lines it took 1.34 seconds and takes 1.15.
- In terminals with Kitty graphics, a very long page no longer lays itself out three times before its first finished picture. A page of 5,000 rows took about 1.8 to 2.8 seconds and takes about 0.9.
- Everything that turns or moves on its own (`Spinner`, an indeterminate `ProgressBar`) steps in one frame, and such a frame no longer checks the whole page again: a page with several spinners takes about a quarter of the processor time it took.
- Key presses and pointer moves no longer leave a little memory behind each for as long as the app runs.

#### Testing and tools

- The screen of `sytui test` follows a list that scrolls: it runs the sequences that move, insert and delete lines and cells, and no longer shows stale rows.
- `user.press` presses an element that spans lines, `user.keyboard` sends Ctrl with Shift, signs and digits as named, and a local bundle works with npm 10.
- `@synthryn/sytui/lint` type-checks in a TypeScript ESLint config.

## [0.1.0-alpha.1](https://github.com/Synthryn/sytui/releases/tag/v0.1.0-alpha.1) - 2026-12-23

Initial public release.

SyTUI is a terminal UI library: React components styled with Tailwind v4 classes, rendered by a Rust
engine. It is published as `@synthryn/sytui`, with prebuilt binaries for macOS (Apple silicon and
Intel) and glibc Linux (x64 and arm64). APIs can change between alpha releases. See the
[documentation](https://synthryn.com/sytui/docs/).
