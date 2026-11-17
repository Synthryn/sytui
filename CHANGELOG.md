# Changelog

All notable changes to SyTUI are recorded here. Every package is a private
`0.0.0` incubation alpha; nothing is published to a public registry.

## Alpha (unreleased)

### Added

- Component polish: a `RangeCalendar` range is drawn as one connected band (new `data-band-start`, `data-band-middle`, `data-band-end` on `CalendarCell`); `ColorArea` and `ColorWheel` draw smooth gradients on a graphics terminal (a PNG and anti-aliased wedges) and keep the cell gradients elsewhere; `ColorSwatchPickerItem` shows a dot for the picked swatch and a focus-colour ring around the focused one; `Keyboard` keycaps use the secondary fill, bold text and padding; `DateSegment` shows U+202F (before AM/PM) as a plain space.
- Every action, selection, navigation and form component page has a source for each of its variants. A sorted `Table` column header shows ▲ or ▼, and the `Table` and `Column` pages sort live; an indeterminate `Checkbox` is drawn `◧`; the `MenuItem`, `Select`, `Switch`, `TagGroup`, `Tree`, `Toolbar` and `Form` demos show a selection check, a label, a disabled-on state, a remove button, a chevron, secondary actions and a submit button.
- The showcase shell is responsive: below 90 columns the sidebar sits behind Menu, below 64 the renderer and theme switches move into it, the title and search shrink at 32 and 26 columns, and the footer legend picks the fullest wording that fits (wheel, PgUp/PgDn, Esc and Copy included). PageUp and PageDown scroll the page from the search box and the sidebar; the sidebar opens with the current page centred. The Directory page hides low-priority columns on narrow pages, marks the sort direction and disables Details with nothing selected; the Token editor shows a swatch per token; the Editor layout and Settings form use their width.
- The showcase's documentation pages read like a docs site: body text in the primary tone (muted text is 7.7:1 on dark and 8.1:1 on light surfaces, up from 6.2:1 and 5.5:1), a light theme with visible cards, selection and pills, ruled section headings, Props / Render props / Data attributes as aligned tables with a header row (stacked below 72 columns), a Keyboard table with keycaps, bulleted accessibility notes, `backtick` spans as inline code, a code block with a Copy pill for every example (wrapped to the card, long ones collapsed behind "Show all N lines"), and no sections that would be empty.
- `onScroll` on `view` and `scroll-area`: fires from each accepted commit in which the element's scroll offset changed (a wheel, key or glide step, `scrollTo`, or a focus reveal), with the offset, extent and content box of that commit. The event arrives after the frame is written, so a position readout set from it trails by a frame; a scrollbar thumb should not use it.
- Scrolling feels like a browser's. A lone mouse-wheel notch moves three rows while a dense stream of wheel reports (a trackpad) stays one row each; PageUp, PageDown, Home and End glide to their row in about a tenth of a second, row by row, and any other scroll ends the glide where it stands; neither glides under reduced motion. `ref.scrollTo(row, { smooth: true })` glides too. `render` from `sytui/testing` keeps one row per report and no gliding unless given `scrollFeel`, so `user.scroll` stays exact. The showcase's scrollbar can be dragged, a press on its track pages toward it, and `ScrollPanel` takes a `handle`.
- The engine owns scrolling. Rust picks the container and the rows of a wheel report or navigation key, runs the glides on its motion clock (which also wakes the frame loop), and glides a focus reveal (Tab to a control below the fold) instead of jumping; the TypeScript host only forwards gestures. `onWheel` on an element claims a wheel report and `event.scroll(handle)` forwards it to a scroller. A `view` with `scrollThumb` inside a track view whose previous sibling is the scroll container is sized and placed by the engine in the same commit that scrolls the container, so the showcase's scroll thumb never follows the content by a frame; `ScrollPanel` no longer renders for scrolling.
- An anchored or owner-relative overlay in a scrolled container follows the engine's scroll (the overlay plan is made again from the commit that moved it) instead of staying where it was.
- Every component example in the showcase, and the code its Copy button copies, is JSX; the package compiles `.tsx` sources. The starter project's tests are JSX too, its status line fits 20 columns, and the repository's starter check runs the generated project's tests.
- The alpha publish workflow also publishes the `@sytui/native-<cell>` platform packages that carry a built addon (pinned as `sytui`'s `optionalDependencies`) to the private Forgejo registry; `docs/getting-started.md` documents the `@sytui` scope line and installing the registry-fetched `sytui` tarball.
- Without colour (`NO_COLOR`), every component marks state by emphasis: a selected or mixed element is inverted, keyboard focus is underlined and a disabled one is dimmed. Tab, list, grid, tree, calendar and toggle-group items painted like unselected ones.
- A configured viewport that differs from the live terminal size makes the host refuse the terminal's reported dimensions (colour and graphics fall back to the safe route); a resize that makes them match trusts them again.
- `inverse` and `dim` utilities (reverse video and dim text), usable with variants such as
  `data-[selected]:inverse`, on the cell and Kitty routes.
- A development-only warning (`SYTUI_STYLE_UNKNOWN_CLASS`) for a class Tailwind compiles to nothing;
  production does not warn for it; `strictUtilities` still fails in every mode.
- `npm run check` compares the Kitty-route frame of every showcase page (dark theme, 150x45) with a
  PNG golden under `scripts/check/qualification/fixtures/golden/pages/`, up to four pages at a time
  (`npm --prefix showcase run pixels:pages` on its own). A mismatch names the page, the count of
  differing pixels, the golden, this run's PNG and a side-by-side PNG with the differing pixels
  marked; `SYTUI_QUAL_UPDATE=1` rewrites the goldens.
- The showcase takes a page, a theme and a route on its command line:
  `npm run showcase -- DatePicker --light --cell`.
- The showcase page column shows a scroll thumb: how much of the page is visible and where the
  reader is in it.
- A warning (`SYTUI_STYLE_NO_EFFECT`) when `flex-col`, `flex-row`, `flex-wrap` or `gap-*` sits on an
  element that is not a flex or grid container, where it does nothing. It names the class and the
  remedy (add `flex`), is logged once per component and class, and never fails `strictUtilities`.
- Log events `sytui.app.start`, `sytui.app.exit` (with the reason: normal, error or the signal) and
  `sytui.commit.failed` (stage, stable error code and transaction; never the message text).
- Log event `sytui.frame.slow` (debug) for a frame whose stages add up to more than 33 ms.
- Log event `sytui.terminal.route`, written each time the drawing route changes: Kitty graphics or
  cells, the environment the route was chosen for, and the outcome of the temporary-file probe.
- The gate type-checks every `ts` and `tsx` sample in the user documentation (39 today) against the
  package source, so a sample cannot name an export or prop that does not exist. A deliberate fragment
  is marked `<!-- docs-example: skip -->`.
- `docs/tailwind-support.md`: a generated table of 187 representative Tailwind utilities with a
  column per route, cells and Kitty pixels (works, partial, no effect, rejected, not probed or n/a),
  checked against the probe matrix in the gate. The probe now also runs on the Kitty route, in a real
  application on a pseudo-terminal, and each route's baseline records a verdict for every probed row.
- `ButtonSize` and `FieldSize` are exported from `sytui`.
- `user.type(target, text)` in `sytui/testing` presses the target, then types into it; any call that is
  neither `(text)` nor `(target, text)` throws a `TypeError` naming both shapes.
- The error for an unsupported host element (`<div>`, `<span>`, ...) now says what to use instead:
  `<view>` for containers and `<text>` for text.
- `Chart` with `profile="paint"` or `"auto"` prints text around its plot: a value at every y tick, the
  authored point labels under the plot (one that would touch its neighbour is left out) and, with
  `showLegend`, a row of coloured swatches and series labels above it. The engine has no text that only
  the graphics route paints, so the labels are cell text over the plot's margins on both routes and the
  cell plot leaves its own legend out. They need a generated cell plot under them: a chart whose fallback
  is the table (`mode` unset or `"table"`) or an authored `cellFallback` stays unlabelled.
- tmux Kitty opt-in (D-42): behind `TMUX` the route stays cell unless `run({ renderer: "kitty" })`,
  `SYTUI_RENDERER=kitty` or `SYTUI_GRAPHICS=kitty`; the opt-in skips probes and draws Unicode-placeholder
  placements in tmux passthrough (`set -g allow-passthrough on`). Mosh and Zellij stay on cells.
- `isRequired` on `DateField`, `TimeField`, `DatePicker` and `DateRangePicker` (as on `Select`): with
  `validationBehavior="native"` an empty value is invalid (`valueMissing`, localized message), shows on
  blur or submit and blocks a native `Form` submit; `"aria"` only publishes the requirement. A
  `DateRangePicker` range across an unavailable date stays valid, as in React Aria (its calendar keeps a
  pick contiguous unless `allowsNonContiguousRanges`).
- `Virtualizer`, `ListLayout({rowHeight, headingHeight, padding})`, `TableLayout` (header row stays mounted),
  `useVirtualCollection` and `VirtualRows` (`components/shared/virtualizer`): fixed-row windowing in cells.
  The mounted range comes from the host scroll offset in O(log n) (section offsets are a prefix array),
  one page of overscan each way, exact `ch` spacers, the focused key stays mounted, `scrollToKey`.
  Limits: rows are a whole number of cells high; content past 32,768 rows is unreachable (logged once as
  `sytui.virtualizer.row-limit`); a spacer is keyed by its start row and size, so one that shrinks under the viewport is a new node
  the native layout cannot anchor (the engine scrolls before the window follows). The input parser takes about 250 wheel reports per read.
- A wheel burst whose target row was unmounted by its own scrolling now continues in the container it was
  scrolling (within three commits) instead of being dropped.
- PTY bench `list-10k` (+ `list-10k-frame`) in `check:perf`.
- C5 components: Label, Text, Heading, Keyboard, Separator, FieldError, Group, ProgressBar, Meter,
  Button, ToggleButton(Group), Link, Toolbar, NumberField, Slider, Checkbox(Group), Switch,
  RadioGroup, TextField and SearchField, with render props, data attributes and slot contexts.
  Accessibility 0.7 (core 0.14, events 0.8, native slice 0.18) publishes `mixed` checked and the
  `pressed`, `invalid`, `readOnly` and `required` states.
- Accessibility 0.8 (core 0.15, events 0.9, native slice 0.19) adds the `menuitemcheckbox`,
  `menuitemradio`, `alertdialog` and `navigation` roles, `disabled` on `link`, and the optional
  state keys `activeDescendant` (from `aria-activedescendant`, resolved by id to a published node),
  `current`, `level`, `posInSet`, `setSize`, `modal`, `multiselectable`, `orientation` and `sort`,
  each admitted only on the roles ARIA defines it for. `getByRole` filters on all of them
  (`activeDescendant` matches the referenced node's name). Menu items with a selection mode,
  Dialog (`alertdialog`), Breadcrumbs (`navigation`), Tree, ComboBox/Autocomplete and ListBox publish
  through the contract.
- `I18nProvider`/`useLocale` (locale and text direction): NumberField, Slider, ProgressBar and Meter format for
  the provider's locale (the `locale` prop still overrides it); right-to-left locales mirror Slider,
  Toolbar and RadioGroup arrow keys, row layouts (`flex-row-reverse`) and bar fills. `run()` mounts a
  provider with `locale` from config, `SYTUI_LOCALE`, `LC_ALL`/`LC_MESSAGES`/`LANG`, else `en-US`.
- `defineConfig` and `sytui.config.ts|mts|js|mjs`: typed project settings (theme, logging,
  profiling, strict utilities, renderer, colour depth, frame budget, mouse) auto-loaded by
  `run()`. Precedence: `run()` argument > `SYTUI_LOG`/`SYTUI_PROFILE`/`SYTUI_RENDERER` > file >
  defaults; invalid values fail with key paths. The starter ships a config file.
- Tailwind CSS v4: `className` is compiled by the official `tailwindcss` 4.3.5
  compiler, and the resulting declarations and conditions are evaluated natively
  (hover, focus-visible, aria-_, data-_, group/peer, `:has`, child selectors,
  responsive column breakpoints, container queries, dark, motion-reduce, terminal
  media features). Units come from the measured cell size. Layout runs on Taffy
  (flex, grid, block, margins, positioning, sticky, aspect-ratio).
- `ThemeProvider` (with `mode`) switches `@theme` tokens at runtime without
  remounting; the old compiler object is now `ThemeCompiler`.
- Cell paint for colour filters, gradients (linear, radial, conic), opacity,
  radii, strikethrough, inherited text colour and custom properties.
- Cell route paints `box-shadow` (outer, inset and `ring-*`) as whole-cell background bands
  composited over the backdrop, dashed/dotted/double border sides with their own glyphs
  (ASCII fallbacks), and outlines drawn outside the border box at `outline-offset`.
- Direct intrinsic `style` objects now register Inline-origin CSS programs: React numeric
  units, custom properties, shared native diagnostics, and precedence above normal classes.
  The program record contract is 0.3 and rejects older packet layouts.

- Native slice 0.16 program mutations (tags 22-26): register, attach, retire programs and
  set/remove theme scopes, applied atomically with the batch by an engine program store
  (re-registering an identity replaces it; unknown, duplicate and attached retirements refuse).
- Frozen official Tailwind record contract 0.1: bounded TypeScript/Rust codecs,
  structured conditions, register/attach/retire payloads, shared display/grid/text
  retained-field semantics, and reproducible Tailwind 4.3.5 contract fixtures.
- `run()` renders through a direct React host config that sends native mutations
  per commit; a text change in a 2,000-node tree is one `set-text` op. Catalogue
  components keep working through one bridge until their replacements land.
- React-style events on intrinsics: `onPress`, `onPressStart`/`onPressEnd`,
  `onHoverStart`/`onHoverEnd`, `onFocus`/`onBlur`, `onKeyDown`/`onKeyUp` with
  capture and bubble, `isDisabled`, and refs with `focus()`/`blur()`.
  Controlled and uncontrolled `<input>` with `onChange`.
- `sytui/testing`: `render()`, `screen` queries by text and role, and `user`
  events (`press`, `type`, `keyboard`, `pointer`, `hover`, `resize`).
- `npm run bench:pty` measures keypress-to-output latency in a pseudo-terminal
  and checks budgets.
- `run(<App />)` from `sytui` is the single application entry point. It owns one
  React root and the process boundary and returns `{ exit, waitUntilExit,
  rerender }`.
- `useApp`, `useClipboard`, `useCapabilities` and `useAction` in `@sytui/react`.
- Kit components in `@sytui/react`: `GlyphIcon`, `Chip`, `NavItem`/`NavList`,
  `SearchField`, `ActionBar`, `Steps`, `StatusLine`, `Kbd`, `Stepper`,
  `SwatchGroup`, `RadioCard` and `Toggle`, each with `className`, `style`, typed
  `partStyles` and a `…Variants` function. `SwatchGroup` items can carry a command
  id. See `docs/site/reference/kit.md`.
- Pill progress, switch and checkbox forms and underline tabs in `@sytui/ui`.
- Showcase rebuilt as a docs-style gallery; per-page qualification checks and an
  `x11-shot.sh` pixel screenshot helper.
- Root background propagates to the whole canvas on the pixel route.
- `SYTUI_LOG` writes structured JSONL logs from the native session and the
  JavaScript host (level filter, file target).

### Changed

- Form fields read like web fields: a `Label` sits a gap above the field in `TextField`, `SearchField`, `NumberField`, `ComboBox` and `DateField`; `TextArea` has the padding and surface of a large `Input`; a small `Input`, `NumberField` group or `DateInput` is a one-row box with a tighter corner radius instead of a pill; a vertical `Slider` is a centred two-column track whose unfilled part uses the border colour (3:1 on a card in both themes); the focused row of a `ListBox` (and so of a `ComboBox` popup) has a background as well as an underline.
- `Button` draws its label in brackets, `[ Save ]`, when colour is off (`NO_COLOR`), so it keeps a visible shape; the button grows by the two brackets and their spaces.
- `ToggleButton` draws its label in brackets, `[ Bold ]`, when colour is off too; the selected state keeps its inverse.
- Opening a page in the showcase, including the one already shown, starts it at the top.
- `npm run check` ends with `check:perf:quick` (warm, median of three runs, alone on the machine),
  and the performance budgets are re-based to warm measurements plus 20%; see CONTRIBUTING.md.
- A frame's interaction artifacts are validated once. The command registry, event dispatcher and hit
  tester adopt the frozen bindings, targets and hit regions the publication step already validated
  (by identity, for the same limits) instead of validating them again on commit, and skip an array
  they already hold. Committing a 400-target publication takes about half the time (0.97 to 0.45 ms).
- A full native geometry snapshot keeps the placement and hit-region records it repeats, as a delta
  does, so a page switch revalidates and reprojects only the nodes that changed (about 40% of the
  showcase's): about 2 ms less main-thread time per showcase page switch.
- The showcase scroll thumb is sized and placed with inline declarations, so a thumb position not
  seen before no longer rebuilds the Tailwind sheet, and a page opened again draws its thumb in the
  frame that shows the page: two frames per return instead of three for ArrowDown and Enter. A
  scroll step that leaves the thumb on the same row is one frame, not two.
- A scroll frame, and a frame that only restyles through Tailwind programs, patches the native
  scene, semantics and focus snapshot of the previous frame instead of rebuilding it: about 1.3 ms
  less per scroll frame of the showcase. The patch re-reads every node the frame restyled, so a
  state change that makes a node focusable or disabled on a text-only or empty frame no longer
  leaves the reported focus order stale until the next full rebuild.
- A frame commits its natively projected interaction geometry once. A scroll frame used to keep the
  previous hit regions until a second publication replaced them, and every frame validated and
  projected the same native evidence again after it was shown. A scroll frame spends about 2 ms
  less in JavaScript and a showcase page switch about 7 ms less.
- The event drain hands the host its geometry as packed typed-array records instead of one object
  per placement and hit region, which takes about 4 ms off a scroll frame of the showcase.
- Native slice 0.20 declares the packed geometry records of the event drain in its manifest
  (`deltaContract.geometry.packed`); a host and a native artifact of different revisions refuse to
  load together. The wire byte formats are unchanged.
- On the Kitty route the images a frame uploads are hashed and compressed while the application
  decides whether to present the frame, not after the decision, so the frame is written sooner.
  The bytes written are the same, and a frame that is not presented still writes nothing: that
  work stops within a millisecond of a discard or a dispose, even for a full-screen image.
- A commit lowers its graphics for the Kitty route once instead of three times: the deferral
  verdict, the deferred count and the write now share one plan, so the pixels of every image on
  screen are copied once per frame instead of three times.
- A re-render that only replaces an event handler with another one (a fresh closure on an
  intrinsic element, for example `onLayoutChange`) no longer republishes the interaction snapshot
  of the whole tree, and sends no commit when nothing else changed. Handlers are read when an event
  runs, so the latest one still runs. A showcase page switch spends about 5 ms less in JavaScript.
- Interaction metadata that has not changed between two frames is published as the same frozen
  objects instead of being rebuilt, copied and compared again, which takes host work out of every
  frame of a large app.
- Wheel reports that arrive together (a trackpad fling) are routed once with their summed delta
  on the native input route too. Each report used to be routed on its own, so a burst of forty
  spread over eight or nine frames. A reversal, another position or any other input in between
  still ends the run, and a mouse handler still sees every report.
- A commit no longer builds the span and cell tables of its frame. The native session keeps the
  committed screen and builds the tables when the host reads them (`frameSnapshot`, a full drain, the
  last applied commit), so the per-commit cost no longer grows with the tables. A retained frame
  is now charged at the size of its screen.
- A scroll step moves each image that stays on screen with one command. Every placement used
  to be deleted and placed again under a new id, because nothing ever told the output stage that
  the terminal can move a placement, and because placement ids follow paint order, which shifts
  as content scrolls in and out. Placements are now matched by the image they show.
- `CheckboxGroup` and a vertical `RadioGroup` are as wide as their widest item by default (`w-fit`), so a
  `Separator` inside one no longer spans the screen. Pass `className` to stretch them.
- `npm run check` now runs the pixel-route qualification suites that pass (thirteen files, 67 tests: Kitty
  scenarios, transforms, dialog occlusion, routes, showcase doc page and the terminal models). Three
  showcase pages are compared with PNG goldens composed from the cell backgrounds and the images on
  screen, so a visual change shows up as a picture a person can open, not a hash.
- A terminal mode write that finds the terminal full waits for it to become writable instead of
  sleeping in 5 ms steps, so restoring the terminal no longer adds up to 5 ms per retry.
- After `SIGTERM`, `SIGHUP`, `SIGQUIT`, `SIGABRT` or `SIGPIPE`, an app whose cleanup has not finished
  within three seconds ends with that signal anyway, so a process can no longer outlive a terminal
  that went away. `SIGINT` is not bounded: the app may be asking the user to confirm.
- The pseudo-terminal suites (Kitty graphics, clipboard, selection, streaming input, stalled output,
  cursor probe, mouse restore, exit, confirm dialog) no longer skip outside macOS arm64: they run wherever
  `node-pty` loads, and `SYTUI_REQUIRE_PTY=1` (set in the CI `check` job) turns a missing pseudo-terminal
  into a failure. On Linux arm64 (glibc) they pass; the stalled-output bound now starts at the last frame
  that got through, because a Linux terminal queue takes longer to fill.
- The component theme tokens are declared by default: a bare `<Button>` is styled without passing
  `componentThemeCss()` to `run` or `render`, and its default classes are accepted under
  `strictUtilities`. An application `@theme` is appended after the defaults and overrides them. Apps
  that rendered components without the theme now get the styled look (fills, focus rings, selection).
- The default diagnostic log file (`SYTUI_LOG` without `file=`) moved from the shared temp directory to
  the user's own state directory (`$XDG_STATE_HOME/sytui`, `~/Library/Logs/sytui` on macOS,
  `~/.local/state/sytui` elsewhere), created for its owner only. A symbolic link at the log path is
  refused, also for an explicit `file=`.
- Text fields and pickers are three rows tall by default, like `Button`: `Input` and `DateInput` put a
  row above and below their text and take `size="sm"` for the one-row box (a table cell, a toolbar).
  Inside `NumberField`, `ComboBox`, `SearchField`, `DatePicker` and `DateRangePicker` a `Group`
  without a `className` is now the field's rounded box (`size` on the `Group`): the input and the
  small stepper, clear and picker buttons sit in it on the text row, and the border, focus ring and
  invalid ring surround all of them. A `Select` trigger is styled as a field (value on the left, what
  follows it at the right edge, an invalid ring) and `Select` takes `size`. A `className` on any of
  these parts still replaces the default styling, so restyled fields keep their height.
- `examples/sytui-showcase` is now the root-level `showcase/` workspace and the package `sytui-showcase` (was `@example/sytui-showcase`); `examples/` no longer exists. The packaged-closure manifest field `examples` and its archive directory are now `showcase`, `pack-check-example.mjs` is `pack-check-showcase.mjs`, and the CI partition `examples` is `showcase`. The packed external consumer gate (showcase `pack:install:*`, packed-consumer contract and adversarial pipeline tests) installs the showcase as its consumer.
- The former `sytui-pty-smoke` PTY harness (public-facade PTY scenarios, drag and physical-resize PTY legs, owned-PTY guardian, packed install and ConPTY smokes) lives in `packages/sytui/test/pty/` and runs from the `sytui` `test` script (`test:pty-harness`, `pack:install:*`, `pack:conpty:*`).
- Single package (D-16/D-40): `@sytui/spec`, `@sytui/core`, `@sytui/controllers`, `@sytui/jsx`,
  `@sytui/react`, `@sytui/host-node` and `@sytui/testing` are folded into `sytui` as directories under
  `packages/sytui/src/` (`spec`, `core`, `controllers`, `jsx`, `react`, `host`); the headless
  conformance harness lives in `packages/sytui/test/support/conformance/` and is never packed.
  `sytui` is the only published npm package besides the `@sytui/native-*` binaries. The spec
  generators now live in `packages/sytui/scripts/spec/` and write `src/spec/generated/` (generated
  bytes unchanged); the removal gate fails if any `packages/sytui-*` source file reappears.
- Startup: `sytui` components import `react-stately` state hooks by subpath instead of the umbrella
  barrel, and `@sytui/react` loads `react-reconciler` through `require`, skipping Node's CommonJS
  export lexer; `import("sytui")` drops from about 125 ms to about 90 ms (compile cache warm,
  `NODE_ENV=production`), packed Counter cold start by about 40 ms on a loaded machine.
- Native slice 0.17 declares the commit-context delta transport and applied-geometry
  deltas in its manifest (`deltaContract`); the wire byte formats are unchanged.
- Native interaction evidence is checked with indexed lookups, and unchanged
  catalogue subtrees are not lowered again on each commit.
- Bridge overlay interaction geometry uses the direct renderer's shared native
  node identities, matching accessibility, focus and pointer targets across subtrees.
- Controller changes invalidate their owning bridge subtree so catalogue inputs
  repaint without an unrelated React update.
- Core contract 0.13 adds `slider`, `spinbutton`, `group`, `radiogroup`,
  `tooltip`, `meter`, `searchbox` and `gridcell` roles. Accessibility 0.6
  preserves legacy 0.5 vocabulary checks; catalogue 0.53 gives Slider its
  `slider` role.
- **Breaking:** `createReactApp` and `runReactApp` are removed in favour of `run`.
  The generated starter is one React component using `run`.
- Kitty-first rendering with a cell fallback: screen-sized Kitty surfaces are
  split into bands under the per-image bound, commit failures are reported to the
  waiting presentation, motion and fence admissions back-pressure, and the
  pending-work queue back-pressures instead of failing.
- Native frames send spans plus empty-cell runs; the host rebuilds cells from
  them. Native session dispose retries and every probe is disposed.
- Performance: style compile cache bucketed by theme, empty-box probing in the
  JSX lowering, lazy clone of frozen JSON, per-probe layout measures, node-id
  indexed intrinsic measurement cache.
- Kit components render through the classic JSX runtime so the React version check
  runs first. Button labels pass hits to the button.
- Padding edge utilities: axis utilities beat the shorthand; Button labels centre
  with `px-2`.

- One logical commit may span several wire batches: the native session joins
  them in one `SYC1` envelope and applies, lays out and presents it once. Trees
  of up to 65,536 nodes render through `run()`; larger trees fail with an error
  naming the limit and the count. Control signals are admitted while a large
  commit is queued, so `exit()` during a long first commit closes the app.
- Unsupported utility classes are dropped with one warning per token instead of
  failing the render; strict mode keeps the typed error. Framework errors are
  no longer redacted. Theme tokens are typed and `accent` is required.
- The native addon loads directly from the package after a SHA-256 check
  instead of from a per-launch copy.
- CI runs only on Forgejo. The spec directory keeps current revisions plus a
  hash ledger (`scripts/spec/spec-hashes.mjs`).

### Removed

- The removal-guard scripts and their gate steps, the scraped Tailwind compatibility inventory with its generators and contract, and unreachable modules (`host/custom-surface`, the modal-focus validator) are gone; `npm run knip` now fails the gate on source files no public entry reaches.
- `examples/sytui-agent-console` (an internal consumer app; its packed-consumer role moved to the showcase) and `examples/sytui-pty-smoke` (moved to `packages/sytui/test/pty/`), with their workspaces, gate entries, release-contract scripts and the `runtime-console` CI stage.
- The component catalogue (`spec/sytui/component-catalogue.*`, `@sytui/spec` `COMPONENT_CATALOGUE_METADATA`, Rust `sytui-protocol` `component_catalogue`, `scripts/legacy/*`, `npm run catalogue:*`), the dense-community semantic fixture, the catalogue gallery/pilot/reference qualification pages and the legacy-root commit benchmark scenario. The Kitty qualification scenarios and `scripts/bench/commit.mjs` run on the direct `run()` / `sytui/testing` path.
- `NativeLayoutProbe` (`@sytui/host-node`) and the `@sytui/jsx` semantic lowering (`lowerSemanticTree`, `lowerSemanticTreeWithMetadata`, `projectNativeTree`, `semanticArtifactsForScene`, `semanticStyleState`, `actionIdForKey`) with their tests; `scripts/bench/commit.mjs` no longer counts layout probes. The TypeScript `StyleCompiler` stays: `StyleRetention` compiles host styles with it.
- The Zensical documentation website (`docs/site`, `zensical.toml`, `docs/requirements*.txt`, the CI `docs` job, `npm run docs:*`, the generated component and Tailwind reference pages and their link/cookbook checks). The showcase is the component documentation; `docs/getting-started.md` and `docs/architecture.md` are rewritten for the current API and architecture.
- The native per-token class classifier and its host loader.
- The Rust style bundle, its source scanner and `style-bundle` binary.
- `@sytui/extension-sdk`, `@sytui/extension-host`, the Go, Python (PyO3) and C ABI
  bindings (`bindings/`, `sytui-pyo3`, `sytui-cabi`), the unused `sytui-runner`
  crate, the native cleanup-journal and retirement seams, the cross-language
  corpus, conformance and benchmark scripts, and their CI steps, docs and
  fixtures. Recoverable from tag `backup-dev-pre-alpha-plan-2026-11-08`.
- The extension adapter in `sytui`; Python, Go and C bindings, the extension
  SDK/host and child-PTY suites are deferred and outside the Alpha gate.
- GitHub workflows and archived spec revision copies; the Go formatting step and
  Linux extension-host fixture job leave CI with their deferred surfaces.
- The unused `sytui-ratatui` adapter crate.
- Unused exports and dead helpers across the TypeScript packages (non-public
  module internals only; package entry points are unchanged) and unused imports
  and test helpers in the Rust crates.

### Fixed

- An owner-relative overlay (a `ToastRegion`) or an anchored one (a popover, a tooltip) whose owner or anchor has scrolled out of its scroll container leaves with it, instead of sticking to the first row of the screen. Disclosure triggers show a chevron, and the Separator, SharedElementTransition, Dialog, Modal, ModalOverlay and Sheet examples read as real ones.

- Deleting a styled node now drops its theme-variable watches. They were keyed by node id and never released, so every page switch left per-node entries behind that each mutation batch then cloned again, growing native memory by about 0.5 MB per switch.
- Mounting and unmounting pages no longer grows native memory without bound: the engine's handle arena kept a slot for every node id ever released, and every mutation batch cloned that whole table. Only the 256 most recently released slots are kept exactly; older ones fold into id ranges that still refuse a stale generation.
- An `aria-hidden` element no longer contributes to an accessible name from content, and it and its subtree are absent from the accessibility tree. Without colour, a `Button` is named `Count 1` again, not `[ Count 1 ]`.
- A windowed `ListBox`, `Tree` or `Table` with its own `className` (`h-full w-full`) no longer goes blank when the focus moves past the first screen: the author's class replaced the default `overflow-y-auto`, so the list never scrolled while the Virtualizer mounted rows around the offset it asked for. A windowed host now always scrolls vertically unless the class sets an overflow itself.
- An indeterminate `Checkbox` is drawn `▬`, no longer `▣`, which looked like a checked box at text size; a disabled `ColorSwatchPicker` fades its swatches; a `Menu` and a vertical `ListBox` keep one row of room above and below their items; a `Disclosure` trigger is a secondary button while collapsed and a primary one while expanded, with a row between it and its panel; the `TerminalSurface` demo uses colours that read on the light theme.
- On the Kitty route a heading above one cell (`fontSize` 2 and up, sans or a named family) reserves the width its shaped text takes, rounded up to whole cells, instead of one column per character, so its neighbours sit against the ink; the cell route and monospace headings still reserve a column per character, and headings with authored wrapping keep counting columns.
- A box moved by part of a cell (`translate-y-1`) is no longer drawn stretched in Kitty and Ghostty: a crop that is already its on-screen size and does not fill whole cells is placed without `c=`/`r=`, which the terminal scaled to the cell box. The qualification compositors now scale a placement given a cell box the way a terminal does, so the pixel suites see it.
- A terminal reply is no longer typed into the focused field. A Kitty graphics acknowledgement cut right after its ESC (the read boundary of a full terminal queue) and handled after the 50 ms Escape window was read as an Escape key followed by `_Gi=…;OK` as text. The rest of a control sequence that completes in one read now joins its ESC however late it is handled; an oversized control string, or one interrupted by a resize or signal, is discarded up to its terminator instead of typed.
- A control string that never ends no longer swallows what is typed after it. An unterminated or oversized APC, DCS or OSC string is discarded for at most 1 second and at most `max_sequence_bytes` (8192 by default), both counted from its introducer and neither extended by further input, a resize or a signal; after that input is read normally. A stray `ESC P` followed by a resize swallowed Ctrl+C for up to 5 seconds.
- A terminal reply whose ESC was read alone and whose rest arrives in more than one read is no longer typed either. A read that begins an APC, DCS or OSC string (`_`, `P`, `]`) without ending it, while its ESC is still pending or within 20 ms after that ESC was flushed as an Escape key, is held: if the string ends it is the reply; if it has not ended 1 second after its ESC, the Escape key (unless already delivered) and up to 64 held bytes are read as the typing they were, so `_`, `P` or `]` pressed right after Escape is delayed but never lost, and pressed later than the 20 ms it is text at once. An ESC that is not followed by `\` no longer ends the scan for a late reply's terminator, and a string's 1 second and `max_sequence_bytes` now start at its ESC rather than at the byte after it, with the first byte past the limit read as input again.
- On the Kitty route a `Canvas` (and the plot of a painted `Chart`) is drawn 8 logical pixels per cell across, as documented, whatever the shape of a cell. It was scaled by the cell height on both axes, so on a cell that is not exactly twice as tall as wide (10x22, 17x37) the drawing was too wide and cut off at the right, and the labels of a `Chart` drifted right with it until the last one (`Sun` in the showcase) was not shown. The labels are now placed in cells.
- `app.interaction.snapshot` no longer throws "invalid key conflicts" when more than 512 key routes overlap: `keySequence.conflicts` holds the first 512 overlaps, the new `keySequence.conflictCount` the total, and both lists are computed on first read instead of on every key.
- On the Kitty route a box with `opacity` below 1 now fades the flat backgrounds of its children and
  of its text runs with the rest of the box. The cells under it kept those backgrounds at full
  strength, so they showed through the box's image unfaded.
- A wheel report the mouse handler had already taken is no longer reported and logged as rejected
  when a commit, a cancellation or an unmount ends its queued run behind it.
- A text-selection gesture that reads a frame native has already dropped no longer throws: the
  selection has no frame until the next commit delivers one.
- Under the completed-event byte limit a frame or style inspection record now yields before a
  retained host frame is dropped, and is not installed in room the host frames need.
- Setting rounded hit masks on an applied commit no longer charges its frame to the byte limit a
  second time.
- A frame whose tables cannot be built no longer stalls the event drain. Its event leaves the
  queue and is reported once as a failed commit with its transaction, and the events behind it
  are delivered.
- The frames the host keeps readable are charged a shared interaction geometry once instead of
  once per frame, so an app with large geometry keeps all eight frames instead of about four.
- On the Kitty route, translucent text inside a rounded box (a dim run of a `TerminalSurface`, any
  `opacity` on a `text`) no longer turns that box into one opaque image. The image hid every
  background that cells paint inside the box: the swapped colors of an inverse run and the fill of
  boxes within it.
- On the Kitty route, a box drawn as one image because of its shadow or gradient no longer hides
  the flat backgrounds painted over it: the colors of an inverse run, a child with a plain `bg-*`
  fill, and under a shadow the fill of a box without rounding. Those fills are now part of the
  box's image.
- On the Kitty route, translucent content that crosses the rounded corner of an opaque box (a dim
  run or an `opacity` child in the first cells of a card) is blended over the box before the arc
  cuts it. It was cut on its own, which left a fringe of its color outside the box along the arc.
- On the Kitty route, a plain `bg-*` fill becomes part of an image only where it shows over one. A
  fill whose clipped-away part alone reached a shadowed or gradient box was drawn as an image too.
- The pointer evidence of an overlay keeps naming the overlay's own element when a `z-index` box
  shares the screen with it. The binding matched native hit regions to overlay placements by a
  paint order it recomputed from source order, so a `z-index` reorder could label an ordinary
  box's region as the overlay's and leave the overlay's region on its hidden source. With no
  native hit regions, a published hit region also keeps its own paint order instead of layout
  order.
- A click or hover where stacked boxes overlap now reaches the box painted on top. Pointer hit
  testing ignored CSS `z-index`, so a `z-1` box lost the pointer to a later sibling it covered,
  and a `-z-10` child of a `relative z-0` card took it from the card's text painted over it.
  Popovers, modals and backdrops keep their priority over the content below.
- A fast wheel run over an element whose wheel is bound to a command also scrolled the
  container around it: only the first report of the run was marked as claimed.
- A wheel report cancelled, or overtaken by a new frame, while its run was waiting to be routed no
  longer drops the other reports of the run: only that report is lost.
- Wheel reports read together with the press that opens a modal no longer scroll the page beneath
  it: until the modal's frame was shown the host still routed them to the list under the pointer.
  While a modal overlay is open, wheel and navigation keys scroll only containers inside it (or on
  the system layer).
- A wheel report the host refused inside a run that a command had claimed no longer scrolls the
  container around the claiming element by one row.
- The frames the native session keeps for `frameSnapshot` (up to eight) now count toward the
  completed-event memory limit and the oldest are dropped first when they would exceed it; they
  were kept uncounted (about 38 MB at 500x200). `dispose` releases them. A full event drain that
  fails to build a frame's tables no longer discards that event or the ones drained before it.
- On the Kitty route `translate` and `scale` now move and scale a flat box (a solid background with
  square corners), as they already did a rounded one. The transform used to be ignored, so the
  default `SelectionIndicator` and shared-element moves jumped instead of gliding and
  `hover:scale-105` on a flat button did nothing. The box is pixels only while the transform moves
  or resizes at least one of its pixels (a 0.3 px translate leaves it cells), and its border goes
  with it, also when the sides differ in width.
- On the Kitty route the text of a box that `translate` or `scale` moves is drawn where the box is.
  It stayed at its layout cells, so `hover:translate-x-1` or `active:scale-95` left a button's label
  behind its background. The text is pixels only while the transform moves a pixel of its box and
  keeps its glyph size under `scale`.
- On the Kitty route text in the terminal's default color and reverse-video text now move with a
  box that `translate` or `scale` moves; they stayed at their layout cells. The engine is not told
  the terminal's default colors, so while the transform lasts such text is drawn in the palette's
  white on black for a dark (or unstated) `colorScheme` and black on white for a light one, which
  can differ slightly from a themed terminal's own colors. At rest it is cells, exactly as before.
- A gliding `SelectionIndicator` could show for one frame at its destination, drawn by cells,
  while a `TabPanel` was fading in: the indicator shared one large image with the page around it,
  and when the terminal put off part of that image the cells drew the indicator without its
  transform. A flat box that a transform moves is now always an image of its own.
- A gliding `SelectionIndicator` inside a rounded card could still show for one frame at its
  destination, drawn by cells (about one switch in four on a 150-column screen). A label the
  indicator passed over made the whole card one image for the length of the glide, about 4 MB
  uploaded again every frame, and the terminal put off part of it. A flat box that moves over
  text no longer joins the card around them: the card stays cells and only the box is uploaded.
- Starting an app could fail with "native deferred presentation must be selected before the
  first commit" when the terminal sent anything (a probe reply, a key) before the host had chosen
  how frames are presented. Only a commit makes that choice too late now.
- SelectionIndicator demos in a ToggleButtonGroup and a RadioGroup kept dark text on the
  indicator in the light theme; the selected item takes the primary foreground.
- Behind tmux, text under an image lost its glyphs: the placeholder cells that show the image
  replaced them. Cells that hold a glyph now keep it, and the cells an image leaves when it
  moves or goes away are blanked back to the screen's background instead of keeping stale
  placeholder text.
- Behind tmux, text an image draws itself (a large page title) lost the part of the image over
  the cells that hold its text for copy. Those cells are written as blanks, so they now show the
  image like the rest of its footprint.
- Behind tmux, text over a flat part of an image (a row label on its focus ring) sat on boxes of
  the page background that cut into the image. Such a cell is now written over the image's
  colour where the image is one opaque colour across the whole cell, and gets its own
  background back when the image moves away.
- A negative `z-index` child of a stacking context (`relative z-0`, `isolate`, or an element with
  `opacity` below 1) paints over that element's background and under its content, on cells and
  on Kitty graphics. It used to be ordered against the whole page, so it vanished behind the
  element's own background or an ancestor, or covered the element's text. `isolation: isolate`
  is now retained and forms a stacking context; z-index inside a context is resolved within it.
- An element with `opacity` below 1, `isolation: isolate`, or a flex or grid item with a
  `z-index` paints above the in-flow siblings that follow it even when it is not positioned, as
  in CSS. A later overlapping sibling used to cover it and its positioned children.
- Showcase and component fixes from a below-the-fold pass over every page: a long default in a
  props table ran into the description; the number of an invalid calendar selection on an
  unavailable date was the colour of its fill; a `Keyboard` keycap stretched to the width of its
  container; four table pages showed an internal decision id.
- The ModalOverlay page showed an empty demo: the overlay had no trigger. The Toast and
  ToastRegion demos stayed empty once their only toast was dismissed; each has a button that adds
  one now. Every documented demo is checked to paint something.
- A `ColorArea` over red, green or blue painted no plane: a row's colour sat at a fraction of a
  channel, and its gradient stops were written with the fraction inside the hex digits.
- The wheel scrolled a program inside `TerminalSurface` the wrong way: wheel up was forwarded as
  wheel down and the reverse.
- The runtime measured a character, a combining mark or joiner, and an emoji variation selector
  as two cells where the engine draws one. The selector now widens only the character right
  before it.
- A mouse press on a screen that shows unusual Unicode ended the app with "repair the mouse
  input handler". The host measured every text span again with the runtime's grapheme rules and
  refused the frame when they disagreed with the engine; the engine's width is now taken as given. Text
  selection made the same check; it now selects such a span whole.
- More than 256 reads waiting for a busy app (held keys or pointer reports during one slow
  frame) ended the app as if the terminal had failed. The wait queue now holds 16,384 reads within
  its 4 MB budget.
- Mouse presses that keep arriving while a slow frame is prepared no longer end the app with
  "repeated render invalidation"; the frame is rendered again up to sixteen times.
- An input holds at most 16,384 bytes of UTF-8 and keeps the beginning of a paste that is larger.
  Longer text passed what one frame can paint and ended the app.
- `user.type` in `sytui/testing` paces long text; more than about 260 characters in one call used
  to close the app under test.
- Text longer than the widest box layout can describe (a 40 KB paste into an input) ended the app
  with "intrinsic measurement exceeds maximum dimension". Its measured size is now cut to the
  limit.
- Terminal input the parser only partly read ended the app with a terminal handle failure: a
  malformed sequence it discarded mid-read, or more events than one feed takes (a big paste from a
  terminal without bracketed paste). The session now feeds on what the parser hands back, and a
  read that is still refused is offered again in halves.
- Text holding a character wider than its box no longer ends the app. In a narrow box the one-cell
  stand-in for such a character was placed one column past the edge ("text span has invalid
  width"); it now wraps like any other cell and respects the row limit.
- Pressing a second mouse button while the first was still down ended the app with "release or
  cancel the active pointer". A pointer event the terminal sends out of order is now dropped and
  logged, like any other input with nothing to route to.
- Release tooling: `npm run pack:closure` failed with `ENOBUFS` once a packed module passed one
  megabyte, and the publish verification only imported the package. It now installs the staged
  tarball with React and draws a frame, so a tarball without a working native addon is refused.
- Under tmux, an image no longer sits on a black band: the placeholder cells that show it now
  repeat the background colour of the cells they replace.
- A clipboard write that a resize overtook is sent again (three attempts) instead of failing. The
  native refusal now has its own code, `SYTUI_NAPI_STALE_GENERATION`.
- Kitty and Ghostty on the same machine now receive images through temporary files after startup,
  as designed. The probe for it was never answered: the startup probe budget ran out one query
  early, and its reply was matched against a placement id that a query reply never carries. Every
  image had been sent inline.
- The tmux instructions now include `terminal-features ",xterm-kitty:RGB:usstyle"`. Without `usstyle`
  tmux drops the underline colour that carries each image placement, and real Kitty showed black cells
  instead of images.
- Opening a dialog over cards that have gradients, rounded corners or shadows no longer re-uploads the
  whole screen as full-width image strips on the Kitty route (about 4 MB in one frame at 150 columns).
  Only the cards whose text the dialog covers are redrawn.
- `SYTUI_PROFILE` no longer charges the wait for queue room and for the host's presentation decision
  to `receipt_ms`; it is `scheduling_ms`. The receipt stage looked like the largest native cost while
  it was mostly waiting on the JavaScript thread.
- A press on the item that already holds focus (the first item of a menu reopened after it was closed
  from the keyboard) is no longer dropped: a focus request for the node that has focus is not retried, so
  it cannot cancel the press between its down and its up.
- A date or time field whose `validationBehavior` prop appears or disappears between renders no longer
  changes its hook order: the enclosing `Form` is always read.
- Hover works in a real terminal: the session asks for any-motion mouse tracking (DEC 1003) instead of
  button-event tracking (1002), which reports movement only while a button is held.
- On a terminal that answers the synchronized-output query (DEC 2026), a frame with graphics is written
  as one update, image commands included.
- A React error boundary contains a render error; only an error no boundary catches ends the run.
- The terminal cursor is hidden unless a frame places a caret.
- `portal` is no longer a typed JSX element: the renderer never accepted it.
- A terminal resize that lands while an app starts no longer leaves the whole session without colour.
  The colour depth is settled at the first frame, and the native terminal's facts were rejected when its
  size differed from the host's; the two read the size at different moments, so they differ right after
  a resize. The size is no longer part of that check. A resize in the few milliseconds after the first
  frame also ended the app with `native terminal control generation is stale`: the queued mouse-mode
  request was refused and startup failed. The request is now sent again.
- Trackpad scrolling at a limit: wheel-left and wheel-right reports (buttons 66/67) were read as
  wheel-up and wheel-down, so the sideways component of a gesture moved the page a row down at the
  top and the next upward report pulled it back. They are horizontal now and never scroll
  vertically. A wheel report no longer makes text selection read the whole frame (about 7 ms per
  scroll frame). `node scripts/bench/pty-latency/trackpad.mjs` replays steps, bursts and momentum
  past a limit and reports per-frame scroll offsets.
- Trackpad scrolling: input chunks that arrive while a frame is in flight are read as one burst
  (up to 4 KiB), so a wheel burst costs one frame per frame time instead of one per report, and
  surfaces that scroll under a rounded clip whose arcs miss them keep their identity instead of
  being rasterized and uploaded again on every row.
- `TerminalSurface` rows with more than one style: the runs of a row were stacked instead of laid side
  by side, so only the first run of each row was visible.
- Display typography on the pixel route: Tailwind's `text-2xl` … `text-9xl` (a `font-size` of 24px and
  up) now reach the engine as 2 … 9 cells, layout reserves that many rows and columns per text cell on
  both routes, and the pixel route draws the text that tall in Inter (`font-mono`: JetBrains Mono); cells
  keep 1x text in the reserved box. `font-mono` / `font-sans` name the bundled faces instead of falling
  through an unknown family list to Inter. Text a surface draws is written to its cells as blanks, since
  Kitty ignores SGR 8 and drew the glyphs a second time over the pixels.
- Showcase (component docs): the root column now sets `flex`, so the page and the sidebar scroll
  inside the viewport instead of overflowing it and hiding the footer and "Copy source". PTY
  smoke scrolls to the Source section and asserts the exact OSC 52 sequence; the packed-install
  probe, `scripts/bench/commit.mjs`, the `showcase-page` click rows and the Kitty-route
  qualification (`showcase.test.mjs`, 80x24) follow the rebuilt app.
- Direct host input: terminal text (including the space bar) runs `onKeyDown` and `onKeyDownCapture`
  handlers per character before an input inserts it or a node presses, and `preventDefault()`
  drops it; focus and blur callbacks publish after every consumed key; uncontrolled
  `<input defaultValue>` edits render; inline `style` changing every commit no longer fails with
  "attached style program is not registered". `user.keyboard` gains `{Shift+Tab}` and
  `{Shift>}…{/Shift}` holds, sends each `{Space}` and `{Escape}` on its own, and a lone `{Escape}`
  needs no wait.
- `run()` caps V8 old-space growth at 25 % (`--heap-growing-percent`, unless set on the node
  command line) and style cache keys are serialized once per frozen input: the showcase no
  longer peaks at 416 MB RSS over 30 page switches (about 270 MB now). The heap was never
  leaking (60 MB live); each page switch re-lowers the whole bridge tree (about 120 MB of
  short-lived objects) and V8's default growth let the old space balloon, with the freed pages
  still counted by macOS. Remaining: native allocator fragmentation (about 80 MB of free blocks).
- A resize during the first frame no longer leaves the app waiting forever for
  the aborted frame's native layout.
- Translucent raster groups no longer erase the glyphs beneath them.
- A rejected `close()`/`dispose()` reports the collected failures instead of a
  missing-report error.
- Opaque rounded and gradient dialogs clear underlying ANSI glyphs on the
  graphics route without painting square cell backgrounds; translucent scrims
  leave the page text intact. Unchanged frames reuse the cached cell composition.
- Private-runtime scavenger progress probes use injected cleanup budgets, keeping
  cursor migration and work-limit assertions independent of loaded-host deadlines.
- Startup probe replies no longer exhaust the bounded early-input queue, and
  interrupts and shutdown release the first-frame graphics hold promptly.
- The backend repaint observer now starts from the presented startup frame, so
  graphics proved during startup do not trigger redundant surface uploads.
- A resize during the first-frame startup hold now cancels the stale first
  commit and rebuilds it at the live viewport, so the first painted frame uses
  the latest size.
- PTY checks now wait for completed startup before judging graphics, handing off
  a mouse route, or stalling an idle terminal; cursor proof acquired before the
  first frame requires no redundant full repaint on the next update.
- The first physical frame waits at most 1.5 seconds for startup graphics proof instead of flashing a cell fallback before Kitty graphics appear. Input is read before the first commit (pointer records stay fenced until the mouse lease), and a deadline poll no longer disables probes while a geometry query awaits its reply. Silent terminals still render cells.
- Extension-host environment probes start their TypeScript loader in owned temporary
  directories; suite teardown rejects checkout-local tsx caches.
- The packed extension-host primordial probe allows a loaded gate's worker cold start
  and reports the start failure code instead of a bare assertion.
- Packed extension-host checks isolate runtime state through the same temporary and
  home directories used by the runtime.
- Release validation keeps scheduler and benchmark regression tests in its canonical gate.
- Gallery qualification waits for rendered output before Ctrl-C, including slow startup.
- Viewport factories discard stale widths when layout stops measuring their boxes.
- Button labels preserve authored interaction and bindings from viewport factories.
- Component test renderer disposal retries unfinished native layout probe cleanup.
- Kitty images are repainted after upload; a clearing move re-uploads Kitty
  surfaces.
- Large rich scenes commit instead of failing; intrinsic cost of a raster
  surface uses the nodes' own area; `bg-inherit` lowers to the CSS-inherit paint.
- RadioCard omits an undefined description from semantics.
- Deferred Kitty uploads receive bounded 16 ms follow-up frames until the pending
  surfaces (including bands of a screen-sized surface) are uploaded, even on a
  static screen; cells remain the fallback while an upload is pending.

### Known limitations

- Private incubation: no registry publication, no release-qualified terminal
  matrix.
