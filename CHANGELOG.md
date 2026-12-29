# Changelog

All notable changes to SyTUI are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/).

## Unreleased

### Added

- Tailwind variants `cell:` and `pixel:` follow the drawn route, and `open:`, `enabled:`, `only:`,
  `vi` and `vb` work. Grid lines can be counted from the end, and attribute variants match empty and
  multi-word values.
- `notify` rings the bell where the terminal shows no notification (`bell` setting, on by default).
- `withTerminal` on the app and `useApp()` gives the terminal to another program, such as `$EDITOR`
  or a pager, and draws the app again when it is done.
- `useProgramStatusSupport()` and `programStatusSupport` on the app ask the terminal whether it keeps
  the status a program reports with `OSC 7501`.
- `useTerminalColors()` and `terminalColors` on the app read the terminal's own foreground,
  background and first sixteen palette colours.
- `writeSequence` on the app and `useApp()` sends the app's own OSC strings, such as progress or
  program status, in order with frames.
- `select()` and `setSelectionRange(start, end)` on the ref of an input select its text.
- Calendar ranges can be selected by dragging, and a `Chart` without a width fills its container.
- On Windows the mouse and bracketed paste are requested by default, as on Linux and macOS.
- On Windows an app follows a window resize in Windows Terminal and WezTerm, not only in the classic
  console.
- Where the terminal reports the mouse in pixels (Kitty, xterm, foot and others that answer for mode 1016),
  sliders, colour areas and small targets follow the pointer within a cell. Pointer events carry
  `columnFraction` and `rowFraction`.
- `setMouseReporting` on the app and `useApp()` hands the mouse back to the terminal and takes it
  again while the app runs.
- In terminals that take pointer shapes, the pointer is a hand over a link or button, a beam over a
  text field and "not allowed" over a disabled control; every `cursor-*` class sets it.
- `SYTUI_SHIFT_CLICK=1` asks the terminal for Shift+click, which otherwise stays with the terminal's
  own selection.
- Pointer events report held `buttons`; `onDoubleClick`, `onContextMenu` and `onAuxClick` are new; press and key events have `shiftKey`, `ctrlKey`, `altKey` and `metaKey`, hover events `pointerType`, and `modifiers` is typed as the six modifier names.
- A mouse press ends when the pointer leaves the element and starts again when it returns;
  `useHover` ends when disabled and `usePress` when unmounted; a held click is no longer lost when
  the cell under the pointer changes between text and padding.
- `onPaste` on an input receives the whole paste before it is inserted and can take it over;
  `onInputCut` reports text a field or the 4 MiB paste limit dropped, with a default notice;
  `rawPaste` keeps a field's pasted text as it arrived.
- Every package entry loads with `require()`, and the package imports under Deno.
- `@synthryn/sytui/bundler` with `writeRuntimeAssets`, which makes a bundled application run from
  its output directory. A bundler now takes unbundled modules and drops the ones an app does not use.
- A Node newer than the tested range runs with a warning instead of being refused, and the native
  packages no longer declare `engines`, so an install on an unsupported Node is repaired by
  switching Node.
- The terminal window's focus is followed: `onFocus` receives its reports, `notify` stays quiet while
  the window has the focus (`always: true` sends anyway), animations slow to a few frames a second
  in a background window, and hover ends when it loses the focus.
- `useFocusRequest` moves focus by element `id`, and `isFocusVisible` turns on when the user
  switches to the keys.
- In a text field a click places the caret, a drag selects, a double click selects a word and
  a triple click a line, and typing replaces the selection. The wheel scrolls a `TextArea`.
  Pointer and press events carry `modifiers`, pointer events a `clickCount`.
- Home, End, Ctrl+A and Ctrl+E act on the line in a `TextArea`; Ctrl+Home and Ctrl+End reach
  the ends of the text.
- In a field, undo takes back a word or a run of typing instead of one letter, a double click
  takes the whole word, clicks far apart in time are not a double click, a drag held past the
  edge keeps selecting, and a click at the start of a wrapped row leaves the caret there.
- A click beside an open dialog no longer ends the app, fast keys follow a focus move made by a
  handler, and Escape never leaves a dialog drawn that the app believes is closed. Keys pressed
  in a `TextField` now reach its ancestors.
- A [threat model](docs/threat-model.md): what leaves your machine, what is trusted and the known
  limits.
- Key events carry `shortcutKey`: the key to compare with your own shortcuts, the US key at the
  pressed position when a modifier other than Shift is held on a non-Latin layout.
- `SYTUI_ESCAPE_TIMEOUT_MS` sets how long a lone Escape waits for the rest of a key sequence, for
  slow SSH links.
- `ErrorBoundary` component, and the `run` options `onError`, `strictHandlers` and
  `advanced.interrupts.failures`.
- `Badge`, `Card` with its header, title, description, content and footer, and `DialogHeader`,
  `DialogDescription` and `DialogFooter`.
- `cn` and `variants`: join classes so that a later one replaces an earlier one that sets the same
  thing.
- Reopening an unchanged overlay on a Kitty-graphics terminal places the images it already
  holds instead of uploading them again.
- `ScrollPanel`: a scrolling column with a scrollbar thumb that can be dragged, and
  `useScrollPanelWidth`.
- `Spinner`: a one-cell activity glyph, still under reduced motion.
- `Skeleton`: a pulsing placeholder for content that is still loading.
- The bar of an indeterminate `ProgressBar` moves, and stays still under reduced motion.
- `useClipboard().read({ localHelper: true })` asks a program of the local machine (`wl-paste`,
  `xclip`, `pbpaste`, PowerShell) where the terminal offers no clipboard read.
- `TerminalSurface` has `onTitle`, `onBell`, `onClipboardWrite` and `onError`, scrolls back with the
  wheel, and tells its program whether the app is light or dark.
- Split-footer options `footerAnchor`, `footerMaxHeight`, `exitFooter`, `shellIntegration`,
  `resizeScrollback` and `resizeScrollbackLimit`, a footer one row high, `<Scrollback mark>`, and
  `setWorkingDirectory` on `useApp()`.
- A linear mode for screen readers: `run({ linear: true })` or `SYTUI_LINEAR=1`.
- `ContextMenuTrigger`; submenus open on hover.
- `Link` takes `href`, which the terminal can open.
- Apps can supply the words components use, and POSIX and system locales are read.
- `Checkbox`, `Switch`, `RadioGroup` and `NumberField` take part in forms.
- Diffs list renamed, binary and mode-only files, mark changed words, note a missing final newline,
  and wrap long lines with `wrap`.
- `Markdown` draws footnotes, links localhost and email addresses, and sizes table columns by
  content. Capped code blocks can be opened.
- The command palette shows results from every source and supports a debounce and hover focus.
- The npm package ships the documentation and the agent skill, and new projects get an `AGENTS.md`
  that points to them.

### Changed

- Tailwind breakpoints use two columns per rem: `sm:` starts at 80 columns and `md:` at 96.
- `inline-block`, `inline-flex`, `inline-grid` and `w-fit` are as wide as their content.
- An upper-case letter in a key binding or key event means Shift plus the letter, so `g g` and `G` are different commands. A binding on `g` no longer fires for Shift+G.
- A keymap in which one route is a prefix of another, such as `ctrl+k` beside `ctrl+k ctrl+s`, fails to compile and names both commands. Pass `prefixConflicts: "diagnose"` to keep it.
- A keymap is refused for an unknown key name and for `ctrl-k`, `C-k` or `^k`; the error names the command and the key. `plus` names the `+` key, `ctrl` works in object form and a command may have no keys. `run()` refuses an option it does not have, and the error code `SYTUI_KEYMAP_PARSE_FAILED` is gone.
- `mod` in a binding is Ctrl on Linux and Windows and Command (`super`) on macOS, where many
  terminals keep Command for themselves. It was `meta`.
- `app.setKeymap` accepts a keymap with another chord time-out and applies it at once;
  `SYTUI_KEYMAP_TIMING_CHANGED` is gone. A time-out of `0` waits for the next stroke.
  `transportTimeoutMs` now defaults to 1000 ms instead of following `timeoutMs`.
- Enter on a collection item that has an action runs only the action; it no longer also selects
  the item.
- `ToggleButtonGroup` is one Tab stop and the arrow keys move between its buttons. In single
  mode it is a `radiogroup` of `radio`s.
- Tab into a list whose selection follows focus selects the focused item when nothing is selected.
- Ctrl+Space toggles the focused collection item in the selection.
- Markdown links are not Tab stops when the document has no `onOpenLink`.
- Tab in an open menu closes it and moves on; in an open select it also chooses the focused
  option.
- Bracketed paste and the enhanced keyboard flags are on whenever the app owns input, also with mouse
  tracking off.
- Pasted text is normalised (line endings become LF, control characters are removed, single-line
  inputs take line breaks as spaces), one paste may be 4 MiB, and malformed UTF-8 arrives as U+FFFD.
- `parsePastedPaths` reads Windows, UNC and escaped forms correctly, and `receivePaste` reads one
  unquoted path per line when the files exist.
- Selected text takes the theme's `--color-selection` and `--color-selection-foreground` colors,
  on cells and on pixels, and keeps bold and italic. Inverse video is used only without colors.
- `THIRD-PARTY-NOTICES` carries the licence texts of the syntax grammars built into the native
  module, and the CJK font licence opens with its copyright line.
- One name per key: Shift+Tab is `Tab` with `shift` (no `Previous`), and keypad keys carry their
  main names (`Enter`, `ArrowLeft`, `7`) with `location: "numpad"` (no `kp-` names, except
  `kp-begin`).
- A string `className` on a library component now adds to its default classes instead of replacing
  them. To replace them, pass a function (`className={() => "..."}`);
  `python3 scripts/string-classes.py SRC --fix`, from the SyTUI repository, rewrites a source tree to
  keep its screens as they were.
- Controls of one size now share one height and are lower on pixel terminals. `Input` is a box around
  its text field. The sizes are named `small`, `default`, `large` and `icon`, which
  replace `sm`, `md` and `lg`.
- A positioned box now paints above its plain siblings, as in a browser. A fill written before its
  text now covers the text; give the text `relative` to keep it on top.
- A fixed width or height now shrinks in a row or column that is too small, as in a browser; add
  `shrink-0` to keep it.
- An app ended by an error now prints why and exits with status 1. An app that relied on ignoring
  such failures now sees them.
- `advanced.interrupts.enabled: false` no longer turns off the handling of uncaught errors.
- An error in an event handler no longer ends the app.
- A second `run()` on a terminal that already has an app throws.
- On the alternate screen, stdout writes are now held and printed after the app leaves it. An app
  that writes its own escape codes needs `advanced.externalOutputMode: "passthrough"`.
- `NO_COLOR` now removes colour only: borders stay Unicode unless ASCII is asked for, and an
  explicit colour setting outranks it.
- `contrast-more:` and `contrast-less:` follow a contrast preference and no longer match under
  `NO_COLOR`; `forced-colors:` still does.
- `SYTUI_REDUCED_MOTION`, `SYTUI_CONTRAST`, `SYTUI_COLOR_SCHEME` and the macOS or GNOME
  accessibility settings are honoured.
- A clipboard write receipt says whether the terminal is known to take it (`acceptance`:
  `expected` or `unconfirmed`), and `CodeBlock`'s copy button reads Sent or reports failure instead
  of Copied. `copyLabel` and `copyIcon` receive that state instead of a boolean. Konsole is no longer
  counted as taking OSC 52.
- The first Tab or Shift+Tab on a control that has never shown `focus-visible`, such as the one
  that holds focus at start, shows it there and moves nothing; the next one moves on.
- Breaking: in split-footer mode, mouse capture defaults to `"passthrough"`.
- Breaking: `"main-screen"` is refused with a visible message before the terminal is touched.
- `type="password"` on `Input` and `<input>` draws bullets, copies nothing and keeps the value out of the accessibility tree; it was drawn in clear text before.
- Breaking: the unused extension manifest and stylesheet packet are gone.
- `ctrl+k` in a keymap means Ctrl+K, whatever the letter's case.
- Table rows are compact, and a table is one Tab stop whose arrow keys reach controls in cells.
- Selectable menu items also run their action.
- The external editor has no time limit unless one is set.
- `sytui dev` limits V8's young generation to use less memory.

### Fixed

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
- `assessStyleContrast` also reads `#rgb`, `rgb()` and `oklch()` colours and mixes a translucent
  text colour over the background; when it cannot compute a ratio, `readable` is now `null` instead
  of `true`. New `assessThemeContrast(theme)` checks the colour pairs of a theme.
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
- Split footer no longer erases earlier terminal output when it starts or leaves its first footer in
  history.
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

## [0.1.0-alpha.1](https://github.com/Synthryn/sytui/releases/tag/v0.1.0-alpha.1) - 2026-12-23

Initial public release.

SyTUI is a terminal UI library: React components styled with Tailwind v4 classes, rendered by a Rust
engine. It is published as `@synthryn/sytui`, with prebuilt binaries for macOS (Apple silicon and
Intel) and glibc Linux (x64 and arm64). APIs can change between alpha releases. See the
[documentation](https://synthryn.com/sytui/docs/).
