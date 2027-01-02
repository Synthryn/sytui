# Limitations

What a terminal can and cannot do for a web-style interface, and why. SyTUI draws on two
routes: the **Kitty route** (pixels, through the Kitty graphics protocol) and the **cell route**
(styled text cells, the fallback every terminal supports). Each limitation has a stable id,
`SYTUI_LIMIT_*`, that this page, the probe notes in [Tailwind support](tailwind-support.md) and
development-mode warnings share.

Every limitation has one cause:

- **HARD**: the route cannot do it at all, whatever SyTUI builds.
- **DESIGN**: a deliberate choice, such as snapping lengths to whole cells.
- **ENGINE**: possible on the Kitty route, not built yet.
- **UNKNOWN**: not probed or not measured; no claim is made.

A class the engine accepts but cannot honour is dropped from the output; it never raises an error.
In development (`NODE_ENV` is not `production`) it is logged once per element and class, with its
id and cause (visible with `SYTUI_LOG=warn`). A refused class keeps the code of its kind
(`SYTUI_STYLE_UNSUPPORTED_CLASS`, `SYTUI_CSS_UNSUPPORTED_PROPERTY`, `SYTUI_STYLE_ROUTE_LIMITED`,
`SYTUI_STYLE_NOT_RETAINED`) and its reason leads with the id. A class that is kept but cannot show
on a route (`text-shadow-*`, `drop-shadow-*`, `leading-*`, `tracking-*`, `fill-*`, `accent-*`,
`scale-*` on the cell route, a custom `animate-[name_...]`) uses
the id as its code. Production logs none of these, and `strictUtilities` still refuses the refused
ones. Text sizes, `font-sans` and `font-mono` raise nothing: the Kitty route draws them. Two more classes
stay quiet because they lose nothing a warning could name: `isolate` still forms a stacking
context (only its blending part is lost, and `mix-blend-*` warns), and `supports-*` is a condition the
engine evaluates. A class under a
condition (`hover:rotate-45`) warns when its condition first holds, because the engine reads
declarations only for programs that apply. `inert` is not a utility and gets the
unknown-class warning.
The [Tailwind support](tailwind-support.md) table lists, per utility, whether each route
measured an effect.

## Hard limits of the cell route

The cell route writes characters, foreground and background colours and text attributes into a
grid. It has no pixels to blend, blur or place images in.

| Id                                  | Utilities                                                                   | Why                                                                                                                                                               |
| ----------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SYTUI_LIMIT_CELL_FILTER`           | `blur-*`, `backdrop-blur-*` and other `filter` and `backdrop-filter` values | Filters operate on pixels; a cell has one colour per layer.                                                                                                       |
| `SYTUI_LIMIT_CELL_BLEND`            | `mix-blend-*`, `isolate`                                                    | Blending needs the pixels underneath; a cell holds only its own colours.                                                                                          |
| `SYTUI_LIMIT_CELL_BORDER_COLOR`     | `border-t-red-500 border-b-blue-500`                                        | Box characters join at the corners, so one box has one colour, that of its first side. The Kitty route draws each side in its own and does not warn.              |
| `SYTUI_LIMIT_CELL_SHADOW_TEXT`      | `text-shadow-*`                                                             | A glyph has no second colour layer to hold a shadow. The class has no effect on cells and warns there in development; the Kitty route draws it and does not warn. |
| `SYTUI_LIMIT_NO_TERMINAL_FEATURE`   | `print:*`, `[mask-type:*]`                                                  | Print stylesheets and SVG masks have no counterpart in a terminal.                                                                                                |
| `SYTUI_LIMIT_CELL_IMAGE_BACKGROUND` | `bg-[url(...)]`, image gradients beyond what cell colours express           | Images need the graphics protocol. Use the Kitty route or an `Image` with a `cellFallback`.                                                                       |

## Design choices

| Id                                  | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                    | Why                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SYTUI_LIMIT_CELL_QUANTIZATION`     | On the cell route every length snaps to whole cells (`1ch` wide, one row high); the Kitty route lays out in the same cells, so both routes have the same layout, except with `layout: "pixels"` (`SYTUI_LAYOUT`), where boxes on the Kitty route stand between cells.                                                                                                                                                        | One layout for both routes; a half-cell has no cell representation.                                                                                                                                                                                                                                                                                                              |
| `SYTUI_LIMIT_CELL_TEXT_STYLE`       | `text-xs` to `text-9xl`, `font-sans`, `font-mono`, `tracking-*`, `leading-*` and other font-size, family, letter-spacing and line-height utilities are accepted and have no effect on the cell route: no text size changes layout or drawing there. The terminal chooses the font.                                                                                                                                           | Text in cells has the terminal's one font and one size. On the Kitty route the default family is the bundled sans and the text sizes work; `font-mono`, the terminal's default foreground until the terminal has reported its colour, reverse video, source-mapped text, `textPolicy` `required` and terminal graphics glyphs stay on cells (see Typeface and Text sizes below). |
| `SYTUI_LIMIT_HIT_TARGET`            | Checkbox, radio, switch, every button (tree and disclosure arrows, tag remove, combo box and stepper buttons), tree, list and grid rows reach the pointer through a 48 x 48 CSS px engine hit slop around their drawn size; tags and menu items draw 48 px tall. A slop is clipped to its parent's visible rectangle, so rows that tile their parent gain width, not height, and a neighbour's visible bounds win the click. | WCAG 2.2 AA asks for 24 x 24, AAA 44 x 44; SyTUI follows the 48 px of Material and Android. Pixels convert to whole cells with the measured cell size (8 x 16 on the cell route), rounded up.                                                                                                                                                                                    |
| `SYTUI_LIMIT_HIT_OVERLAP`           | A hit slop never reaches past its parent's visible rectangle or into a neighbour's visible bounds.                                                                                                                                                                                                                                                                                                                           | The engine resolves visible bounds first and slop second, and clips slop to the parent, so a row that tiles its parent gains no height.                                                                                                                                                                                                                                          |
| `SYTUI_LIMIT_DESIGN_SHADOW_DROP`    | `drop-shadow-*`                                                                                                                                                                                                                                                                                                                                                                                                              | The engine has no alpha silhouette to cast from, so the shadow is a box-shadow layer that follows the element's box, not the shape of what it paints. Both routes approximate it; the development warning is raised on the cell route only.                                                                                                                                      |
| `SYTUI_LIMIT_DESIGN_CELL_TRANSFORM` | `scale-*`                                                                                                                                                                                                                                                                                                                                                                                                                    | The Kitty route resizes the box by pixels; the cell route keeps the layout box, so the classes change nothing there, with or without a `transition`. `translate-*` moves the box on both routes, by whole cells on the cell route, so a move under half a cell (`translate-y-1`) shows nothing there. The development warning is for `scale-*` on the cell route only.           |
| `SYTUI_LIMIT_DESIGN_WEB_HINT`       | `appearance-*`, `resize`, `select-none`, `touch-*`, `will-change-*`                                                                                                                                                                                                                                                                                                                                                          | Hints for a browser engine or its form-control chrome. SyTUI components own control appearance, and text selection is the `selectable` prop. The class is accepted and does nothing.                                                                                                                                                                                             |

### Clipped boxes in a scrolling column

In a `flex-col` box with `overflow-y-auto`, a child with `overflow-hidden` keeps the height of its
content, so the column scrolls to all of it. A browser squeezes such a child and hides its last
rows. Give the child `min-h-0` to let it shrink as in a browser.

### Cell size

The pixel route sizes everything from the terminal's reported cell size in pixels, which varies
by terminal and font, for example 10 x 22 or 17 x 37 pixels. A `px` length
therefore covers a different number of cells on different terminals (a 48 px target is 2 rows at
37 px, 3 rows at 16 px). Design with cell counts and `ch` and row units, not pixel counts.

Where the terminal reports its cell size, a row counts as 16 logical pixels and a column as
`16 × cell width / cell height`, rounded: usually 7, 8 or 9, by the font. So `w-24` (96 px) is 14, 12
or 11 columns. Without a reported size a column is 8.

## Engine gaps (possible on the Kitty route, not built)

| Id                                       | Utilities                                                                                                                      | State                                                                                                                                                                                                                                                                                                                                                                                                             |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SYTUI_LIMIT_ENGINE_TRANSFORM`           | `rotate-*`, `skew-*`, `origin-*`, `perspective-*`, `transform-gpu`, `rotate-x-*`, `-scale-*`                                   | The others are rejected on both routes. `translate-*` and `scale-*` are not part of this id: see `SYTUI_LIMIT_DESIGN_CELL_TRANSFORM`. A negative scale would mirror the box, which neither route draws.                                                                                                                                                                                                           |
| `SYTUI_LIMIT_ENGINE_EFFECTS`             | `mix-blend-*`, `blur-*`, `backdrop-blur-*`, `bg-[url(...)]`                                                                    | Rejected on the Kitty route today; they need the pixel compositor.                                                                                                                                                                                                                                                                                                                                                |
| `SYTUI_LIMIT_ENGINE_TEXT_STYLE`          | `tracking-*`, `leading-*`, `text-[length:var(...)]`                                                                            | The Kitty route measured no effect for these; letter-spacing, line-height and variable font sizes are not drawn there yet.                                                                                                                                                                                                                                                                                        |
| `SYTUI_LIMIT_ENGINE_TRANSITION_BEHAVIOR` | `transition-discrete`                                                                                                          | `transition-behavior` is accepted and dropped: a discrete property such as the border style switches at once, even with a transition running. Measured on both routes.                                                                                                                                                                                                                                            |
| `SYTUI_LIMIT_ENGINE_CUSTOM_KEYFRAMES`    | `animate-[name_...]`, `animate-<custom>`                                                                                       | A class plays only the animations `spin`, `ping`, `pulse` and `bounce`. Any other animation name has no keyframes the style engine reads, even when the app defines `@keyframes` in its Tailwind theme, so it plays nothing on either route; the declaration is kept and the development warning names this id.                                                                                                   |
| `SYTUI_LIMIT_ENGINE_GRADIENT_CENTER`     | `bg-radial-[at_...]`, `bg-[conic-gradient(at_...)]`                                                                            | Radial and conic gradients are drawn around the centre of the box, on both routes; the development warning names this id.                                                                                                                                                                                                                                                                                         |
| `SYTUI_LIMIT_ENGINE_CLIP_TEXT`           | `bg-clip-text`                                                                                                                 | A background cannot be cut to the shape of text. A gradient or colour behind it is dropped, and `text-transparent` text takes its first colour; the development warning names this id.                                                                                                                                                                                                                            |
| `SYTUI_LIMIT_ENGINE_ROUND_CLIP`          | `rounded-*` without `overflow-hidden`                                                                                          | On the Kitty route a box with round corners cuts what it holds to its outline, also without `overflow-hidden`; a browser cuts it only with that. A badge at `-top-2 -right-2` of a `rounded-xl` card shows only the part inside the card; the rest still takes clicks. In cells the background is cut the same way, letters are not. Put the badge beside the card, both in a `relative` parent without a radius. |
| `SYTUI_LIMIT_ENGINE_FIXED_CLIP`          | `fixed` inside a box that a scroll box cuts                                                                                    | A `fixed` element is cut by a scroll box around it when it stands in a box that reaches past the edge of that scroll box: a `fixed` button inside long scrolled content is not drawn where it lies outside the scroll box. A browser draws it whole. Put the element beside the scroll box, or use an overlay such as `Popover`, `Modal` or `ToastRegion`.                                                        |
| `SYTUI_LIMIT_ENGINE_MOTION_STARTING`     | `starting:*`                                                                                                                   | Rejected on both routes.                                                                                                                                                                                                                                                                                                                                                                                          |
| `SYTUI_LIMIT_ENGINE_VIRTUAL_ROWS`        | Virtualized lists (`Virtualizer`)                                                                                              | Rows are a whole number of cells high; content past 32,768 rows is unreachable (logged once as `sytui.virtualizer.row-limit`) and keys stop at the last reachable item; rows that wrap or vary in height need `VirtualFeed`, which also has no such ceiling, because its scroll container holds only the mounted window. The input parser takes about 250 wheel reports per read.                                 |
| `SYTUI_LIMIT_ENGINE_FONT_SIZE_UNIT`      | `text-[5vw]`, `text-[50%]`, `text-[2vh]`                                                                                       | A font size in `%`, `vw`, `vh` or `ch` (alone or inside `min()`, `max()`, `clamp()`) needs the parent size, the viewport or the cell size when the style is read; it is dropped with a warning. Use `px`, `rem` or a named size.                                                                                                                                                                                  |
| `SYTUI_LIMIT_ENGINE_WEB_LAYOUT`          | `columns-*`, `float-*`, `object-*`, `list-*`, `table-*`, `snap-always`, `snap-normal`, `sr-only`, `hyphens-*`, `scroll-smooth` | Browser layout and scroll features the engine does not build. Dropped with a warning.                                                                                                                                                                                                                                                                                                                             |
| `SYTUI_LIMIT_ENGINE_TEXT_DECORATION`     | `decoration-<colour>`, `decoration-<width>`, `underline-offset-*`                                                              | Underlines follow the text colour at one weight.                                                                                                                                                                                                                                                                                                                                                                  |
| `SYTUI_LIMIT_ENGINE_PSEUDO_ELEMENTS`     | `placeholder:`, `selection:`, `marker:`, `file:`                                                                               | Pseudo-elements have no node to style; rejected with a warning.                                                                                                                                                                                                                                                                                                                                                   |
| `SYTUI_LIMIT_ENGINE_NTH_OF_TYPE`         | `nth-of-type-*`, `first-of-type:`, `last-of-type:`, `only-of-type:`                                                            | Element types are not tracked; `nth-*:` and `nth-last-*:` count every element sibling. The class is rejected with a warning.                                                                                                                                                                                                                                                                                      |

## Unknown

| Id                                    | Subject                                                     | State                                                                                                                                                                                                                   |
| ------------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SYTUI_LIMIT_UNKNOWN_STATE_PROBE`     | `**:text-*`                                                 | The probe cannot switch the state off, or the inactive state differs from the control, so the row reads `partial`; the effect shows.                                                                                    |
| `SYTUI_LIMIT_UNKNOWN_COLOR_UTILITIES` | `fill-current`, `accent-*`                                  | Measured on both routes: no effect on a plain element or an input. No library component reads them, so a component of your own may, and that is not probed.                                                             |
| `SYTUI_LIMIT_UNKNOWN_CARET_EDGE`      | Caret at the right screen edge                              | A caret at the end of text needs a cell after the last glyph. Content-sized inputs reserve one and the engine parks the caret from the composed frame; text that ends in the last terminal column has no measured test. |
| `SYTUI_LIMIT_UNKNOWN_FAMILIES`        | `inert`, `mask-*` and any other class no probe row measures | Not probed; a class in this list may work or be dropped with a warning.                                                                                                                                                 |

## Platform and protocol

- **Platforms.** Native packages are built for macOS (arm64, x64), Linux glibc (arm64, x64), Linux
  musl (x64) and Windows (x64). The terminal test matrix is incomplete: see [Platforms](platforms.md) for the
  evidence per platform and terminal.
- **xterm.js (VS Code).** It answers the graphics query but hides text beside pictures, so it stays
  on cells.
- **WezTerm.** It moves a cursor that rests in the first column one row up when the window gets
  another width, and tells no program. What is printed before the program knows of the new width
  then goes over the last line. This happens to every program: a plain script that prints 120
  lines and leaves the cursor in the first column lost lines in 20 of 20 runs between 79 and 50
  columns (234 of 2,400), and none with its cursor behind a prompt (WezTerm
  20240203-110809-5046fc22). Inline, SyTUI rests elsewhere, and from the foot of the screen it finds its
  way back to a text cursor in the first column. With `advanced.footerAnchor: "cursor"` the footer can
  stand higher up, and there a line can still be lost while the text cursor is in the first column, as in
  an empty field with nothing before it. Put a prompt or a space before the field.
- **Blank rows after an inline menu.** When a menu or page above the prompt closes, Kitty takes its
  printed lines back, and tmux, WezTerm and Ghostty have shown the menu on the alternate screen, so no blank
  rows stay. In Rex, and in tmux with `alternate-screen off` or with pictures, as many blank rows stay above
  the footer as the menu had; the next printed lines fill them. In tmux, WezTerm and Ghostty that is so for
  what grows row by row, and for a menu of two or three rows that no key or click has opened or that something
  was printed under. It is so too in a Ghostty whose window was made taller, while the footer does not
  stand at the foot of it yet. A plain script that erases the rows it had printed leaves as many blank, below
  its prompt instead of above it: the footer stays at the bottom of the terminal. Measured with a footer that
  grew by 6, 12 and 18 rows and shrank again: 6, 12 and 18 blank rows, 3, 9 and 15 after three printed lines,
  0, 0 and 6 after twelve, and the same numbers from the plain script. So a message of eight lines that is
  written and then deleted leaves up to seven; one that is sent leaves none.
- **Lines printed under an open menu in Ghostty.** They appear within a second, together, because the menu's
  pictures have to be sent again each time. They are printed at once when the menu closes or the app exits; an
  app that is killed meanwhile loses them.
- **WezTerm, Kitty and Ghostty.** After a resize right behind a print, rows of the old footer can stay
  above the new one. They are more with a footer that is taller than the window, and on a busy machine.
  Where the window changes its size again before the app has heard of the last change, a printed line can
  in rare cases be there twice.
- **A reply that streams while a tmux pane changes its width.** tmux wraps the footer's rows itself and moves
  those the pane has no room for into its scrollback, where no program can erase them, so rows of the unfinished
  reply can stay above the finished one. With a reply as tall as the pane and 24 sizes, four widths again and
  again, about 270 of 2,000 words were there twice, and about 890 from a plain script that draws the same reply.
  Where only the height changes, a few rows can stay in rare cases. They are at most as many as the footer is
  taller than the pane if a line is printed in the quarter of a second before tmux tells the app. An app that is busy for up to 90 ms with each
  frame can still leave more of them, a dozen or so, whenever the pane changes its size.
- **A window that changes while Kitty reads.** If Kitty gets exactly as wide as the part it has read of a
  printed line, or only another height right at the edge of the window, it puts the cursor on the last
  character it has read, and the next one takes its place: the line has one character less. This happens to
  every program. And where Kitty has wrapped a row of the old footer in front of a wide character, such as a
  Chinese one or an emoji, and left the last column blank, the next printed line can be joined to that row.
- **Kitty before 0.43.** If the window changes its size while Kitty reads, a printed line can be joined to a
  row of the old footer, and such rows can stay between the lines. What keeps them apart needs a cursor move
  that Kitty has from 0.43 on. Where Kitty does not say its version for certain, a print that it reads at that
  moment can also lose a line or a part of one. Kitty before 0.40 can write over the first character of a row
  it reads at that moment.
- **Pictures in a shrinking Kitty window.** Kitty wraps its screen anew before the app can draw, so
  old pictures can lie over each other for a moment, until the app has drawn the new size.
- **Rex.** Rex gets pictures from version 1.0.1 on, the oldest one seen to draw them right; an older
  one, or one that does not say its version, stays on cells unless `SYTUI_GRAPHICS=kitty` asks for
  pixels. The Rex server answers for itself, also while no window shows the session; a window opened
  later gets every picture. `rex capture` sees only the text that is still in cells, as described
  below. Rex continues the colour of the first and last column to the edge of its window. With
  pictures a rounded box there keeps its shape; a square one, and every box on cells, runs on to
  the window's edge.
- **Programs in a pane on Windows.** `TerminalSurface` uses the ConPTY built into Windows. It redraws
  the whole pane at every new size, so dragging a border costs more output than on macOS and Linux.
  If your app was started with Ctrl+C ignored (as the first process of a new process group, for
  example by Node's `detached: true`), a program in the pane inherits that and Ctrl+C may not stop
  it. SyTUI does not reset this, because Windows allows that only for the whole app. A process the
  program starts through a service, WMI or the task scheduler is not ended with the pane. A Node
  program hears of a new pane size (`process.stdout`'s `resize` event) only while it reads its input
  in raw mode, as full-screen programs do.
- **Output of other programs while the app runs.** On Windows only writes through `process.stderr`
  are held, so native output still reaches the console. A child program's standard output is not
  held: pipe it, or run the program inside `useApp().withTerminal`.
- **Inline apps in tmux over a slow connection.** After a pane changes size, a key can take one round
  trip to tmux longer to show, because the next write waits until tmux has said where the footer is.
- **Inline apps in WezTerm over a slow connection.** Each key that changes the footer sends the whole footer,
  about 1,400 bytes with 12 rows of 79 columns instead of about 70, because SyTUI can then find its place
  after a resize it has not been told of.
- **What the terminal can read.** On the Kitty route most text is drawn as pictures, so the
  terminal's own selection, copy, links, scrollback search and screen reader, and tmux copy mode, do
  not see it. `SYTUI_RENDERER=cell` draws all of it as terminal text, and `SYTUI_SCREEN_READER=1`
  does so with ASCII borders and no animations.
- **Terminal protocol.** The Kitty route needs a terminal that answers the Kitty graphics query.
  Behind tmux it is off until `SYTUI_RENDERER=kitty` or `SYTUI_GRAPHICS=kitty` says the outer
  terminal shows graphics (see [Environment variables](reference/environment.md)). Over SSH,
  inside screen or Zellij, and with `TERM=dumb` the route is chosen from the environment
  evidence listed there. Over SSH the first page, and the page after the
  window changed its size, show in cells first and their pictures follow over some frames, so that
  the words can be read at once and keys do not wait. After that a change that needs many pictures
  appears once they are sent, or in cells after a second: see [Slow links](guides/slow-links.md#what-sytui-does-on-its-own).
  A terminal that answers the questions at the start more than about ten seconds late keeps the page
  in cells: the app works, but shows no pictures until the window changes its size, which asks the
  terminal again, or until the next start.
- **Tailwind.** Official Tailwind v4 compiles the classes; the engine accepts what the table
  marks `works` or `partial`. Utilities the table marks `no effect` or `rejected`
  are not guaranteed.

### Non-Latin layouts

Shortcuts match the US key at the pressed position only where the terminal reports it (Kitty
keyboard protocol). There a plain letter such as `j` or `k` matches by its position too, unless a
shortcut is bound to the letter that was typed; your own handlers compare `shortcutKey` for the same
effect. Punctuation shortcuts such as Ctrl+/ still follow the typed character, so on a Russian
layout they do not fire.

On macOS, Option types characters unless the terminal is told to send it as Alt (Kitty
`macos_option_as_alt`, Ghostty `macos-option-as-alt`, iTerm2 "Left Option key: Esc+"). Not tested
here. Without it, `alt+` chords do not arrive.

### Super and Cmd

SyTUI enables the Kitty keyboard protocol (`CSI = 5 ; 1 u`) and decodes Super (modifier bit 8) into the
`super` modifier. A key chord spells it `super+shift+p`; `cmd` and `command` are aliases of `super`,
and `meta` stays a separate modifier. What reaches the app depends on the terminal:

| Terminal                | Super/Cmd chords                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Kitty                   | Delivered, except chords Kitty binds itself (Cmd+C, Cmd+V, Cmd+T, Cmd+N, Cmd+W and the like on macOS).                   |
| Ghostty                 | Delivered for chords Ghostty does not bind; Cmd chords it binds (Cmd+C, Cmd+V, Cmd+T, Cmd+N, Cmd+W) never reach the app. |
| iTerm2, foot, Alacritty | Speak the protocol; the terminal's own shortcuts win, so treat Super as `unbound-only`.                                  |
| WezTerm                 | The protocol is off unless `enable_kitty_keyboard = true`; without it Super does not arrive.                             |
| Apple Terminal, VTE     | No Kitty keyboard protocol: Super never arrives. Bind another modifier.                                                  |
| Konsole                 | No Kitty keyboard protocol. Its Super prefix is read as Super with a printable key when both arrive in one read.         |
| tmux, screen, Mosh      | They do not relay the Kitty keyboard protocol: Super never arrives, whatever the outer terminal is.                      |
| Linux desktops          | The window manager often owns Super; a chord it binds never reaches the terminal.                                        |

`useEnvironment().superKey` reports `unbound-only`, `unavailable` or `unknown` from the same
evidence. Pick a Super binding only as an addition to a chord every terminal delivers.

Super and Hyper with the arrows, Home, End, Delete, Page Up, Page Down and the function keys give an
event where the terminal has confirmed the Kitty keyboard protocol. Elsewhere they give none: their
report cannot be told apart from xterm's Meta.

Shortcuts know no Hyper: a key held with it runs no command and reaches `onKeyDown`, with `hyper`
among its modifiers.

### Clipboard, notifications and multiplexers

- **OSC 52.** Terminals accept clipboard writes by default (Kitty, Ghostty, WezTerm, Alacritty,
  foot, Windows Terminal), may take one without setting the clipboard (Konsole, xterm), gate them behind a setting (iTerm2: "Applications in terminal
  may access clipboard"; VS Code), or ignore them (Apple Terminal, VTE). Over SSH the local
  terminal receives the sequence, so the clipboard it fills is the local one. Mosh drops it. No
  terminal confirms a write.
- **tmux.** A write to the system clipboard runs `tmux load-buffer -w` (tmux 3.2 or newer), which
  works with the default `set-clipboard external`. Notifications, `"primary"` writes and the fallback
  when that command fails use a DCS passthrough, which tmux forwards only with
  `set -g allow-passthrough on` (tmux 3.3 or newer). A failed `load-buffer` also sends the plain
  sequence, which `set-clipboard on` reads; tmux drops either above 786,420 bytes of text.
- **screen.** Sequences go through a plain DCS split into 512-byte envelopes; screen concatenates
  them.
- **Zellij, Herdr, Rex, cmux.** SyTUI writes the bare sequence: these hosts either forward OSC 52,
  OSC 9 and OSC 777 or consume them themselves, and offer no passthrough to wrap them in.
- **Nested hosts.** Variables cannot say which host is innermost: the precedence is tmux, screen,
  Zellij, Herdr, cmux, Rex. `useEnvironment().multiplexer.value` reports the first match.
- **Stale identity.** Inside tmux, screen or over SSH, `TERM_PROGRAM` and terminal variables name
  the terminal that started the session, which may no longer be the attached one; the terminal is
  then only `inferred`.
- **Notifications.** Only Kitty reads urgency (OSC 99). iTerm2, Ghostty and WezTerm show OSC 9 as a
  single message, so the title and body are joined. A terminal that reads none of the sequences
  ignores them; Apple Terminal, VS Code and Mosh are treated as having none and get the bell.
  Windows Terminal shows a notification only from 1.26 on with a setting SyTUI cannot read.

## Text drawn as pixels

On the Kitty route sans text is drawn as pictures, so the terminal's own selection, search and copy
(its Shift+drag, its scrollback search, its hint and URL tools) do not find it. The app's own
selection and copy work, because they read the source text, and with `copyOnSelect: "auto"` the app
copies a selection there even in a host that copies by itself, such as Rex. Set
`SYTUI_TEXT=terminal` to draw all text as real terminal text.

`SYTUI_HIDDEN_TEXT=1` keeps the pictures and also writes their words, unseen, into the cells under
them, so the terminal's own selection and copy find most of them. While they are selected they show
in the terminal's font under the picture's letters. Search in Kitty's pager still misses them. It
needs a terminal with Kitty's text sizing (Kitty 0.40 or newer) and does nothing inside tmux. Words
are left out where they would show: over a gradient or a photograph, over the terminal's own
background, under a dialog or its backdrop, in a picture that also draws the box around the text,
and emoji. While a dialog dims the page the whole page can be one picture, and then no words are
written.

## Fonts

The package's engine carries Inter (with italic), JetBrains Mono (with italic), and subsets of Noto
Sans SC, Noto Sans Arabic and Noto Color Emoji; they are used for text drawn as pixels. A named
`font-family` is looked up in the user's and the system's fonts. Which scripts the bundled subsets
cover is not listed or tested. Text in cells uses the terminal's fonts.

A text that holds a sign the bundled fonts lack, such as `✓` or a spinner, is drawn whole in the
terminal's font: that font draws only in whole cells, so the sign cannot stand among proportional
letters. Give the sign an element of its own, or use `Icon`.

Letters the bundled fonts do not have (Hebrew, Hindi, Thai, Khmer, Korean and many others), flags and
joined emoji come from the installed fonts, which are read the first time a text needs one. Each
script gets one font: a sans serif one the system uses for its own windows or a Noto Sans, else the
closest to the text around it. Without an installed font for it, a line with such a letter is drawn
in the terminal's font. Bold is thickened where a font has no bold, as for the bundled Arabic.

In cells, letters joined into one character (`क्ष`, `ខ្មែ`, `น้ำ`) take two cells. Kitty is told so and
draws them across both. Other terminals do not agree on their width, so a space may follow them, and
three or more joined letters can be cut in a terminal that gives each its own cell. A joined emoji
takes two cells; a terminal that does not join them shows only its first part. Kitty leaves out some
vowel signs of Bengali, Tamil and Burmese (`মা`, `மொ`, `ဘာ`), also in text it gets from other programs.

## Behaviour notes

- **Long documents.** An element tree holds at most 65,536 elements. More is a render error for the nearest
  error boundary; without one the app ends. `Markdown` shows the beginning of a text that is too long
  and says how many lines are shown: a guide with lists, tables and links fits up to about 9,300
  lines, one-line paragraphs up to about 17,300. Of many `Markdown`s the newest are
  shown whole, and the oldest only as a line that says there is no room. See [Hard
  limits](performance.md#hard-limits). Use `VirtualFeed` for a long chat. Decoded pictures are kept within 32 MiB. Put long content in `VirtualFeed` or a
  `Virtualizer`, which mount only the visible rows.
- **Fast scrolling in a `Virtualizer`.** It mounts rows up to four pages ahead. A hard fling in a long
  list can pass them and show blank rows for a frame, on a slow machine a blank screen.

Behaviour the components and engine guarantee, or do not.

### Units, grid items and the root

- A terminal has one line height and one character width, both one cell: `1lh` and `1rlh` are
  one row, so `h-lh`, `h-[2lh]` and `min-h-lh` are 1, 2 and 1 rows. `ch` stays one column.
- A grid without `grid-cols-*` has one implicit `auto` column. Like CSS `justify-content: normal`,
  it stretches across the container, so `justify-items-center|end`, `place-items-center` and
  `justify-self-center|end` place the item in the container, not at column 0. An authored
  `justify-start` (or any other `justify-content`) packs the column at its content width.
- The root view's percentages (`w-[50%]`, `w-[calc(100%-4ch)]`, `h-[50%]`) resolve against the
  viewport, the CSS initial containing block, even when the root's height comes from its content.

### Gradients, alignment and transitions

- A box has one background picture: of two gradients in one `bg-[...]` none is drawn, and the class
  is refused. Put the second gradient on a box inside or under the first.
- A gradient stop may stand at a percentage or a length (`from-[20px]`, `bg-[repeating-linear-gradient(...)]`).
  A gradient holds 256 stops; a repeating one in `px` that needs more is drawn with wider stripes.
- `items-baseline-last` and `self-baseline-last` are refused: only the first line of a box has a
  baseline. Use `items-end`.
- A change of colour under `transition-*` is mixed in Oklab, as a browser mixes Tailwind's palette.
  A browser mixes two colours written as hex or `rgb()` in sRGB; here they are mixed in Oklab too.

### Media and environment variants

The terminal is the user agent, and the engine evaluates these against it.

- `cell:` and `pixel:` follow the route surfaces are drawn on (`@media (grid)` in hand-written CSS),
  also when it changes during a session. The terminal's own text (`text: "terminal"`) does not
  change them.
- `print:` never applies. `portrait:` and `landscape:` compare the viewport in pixels (default
  cell 1:2), so they follow a resize. `min-[60ch]:` and `max-[60ch]:` switch at 60 columns.
- `pointer-fine:` and `any-pointer-fine:` hold while the terminal reports the mouse; `pointer-none:`
  holds when it does not. `pointer-coarse:` and `any-pointer-coarse:` never apply: a terminal has no
  touch pointer.
- `motion-reduce:` follows the host's reduced-motion setting (`motion-safe:` otherwise).
  `contrast-more:` and `contrast-less:` follow the contrast preference; `forced-colors:` holds
  under `NO_COLOR` and on a terminal without colour.
- `supports-[prop:value]` holds when the property and value are in the supported-property
  catalogue, so `supports-[display:grid]` holds and `supports-[display:nope]` does not.
- `ltr:` and `rtl:` follow the nearest `dir` attribute on the element or an ancestor, `ltr` when
  there is none; a CSS `direction` does not switch them, as in a browser.
- `dir="rtl"`, CSS `direction: rtl` and a right-to-left `I18nProvider` locale lay out from the right:
  flex rows, grid columns, `ms-`/`me-`, `ps-`/`pe-`, `start-`/`end-`, `border-s`/`border-e` and
  `text-start`/`text-end`. `left`, `right`, `ml-`, `pr-` and the like stay physical. Remove
  `rtl:flex-row-reverse` from an app that had it as a workaround: it now reverses twice.
- Right-to-left text on terminal cells: words, marks and elements of a right-to-left line stand
  where a browser puts them. Right-to-left letters are sent in the order they are read to a terminal
  that turns them itself (such as VTE), and in the order they are seen to one known not to (xterm,
  Alacritty, or any that reports mode 8 as permanently reset). There Arabic letters are not joined,
  and text selected with the terminal's own selection is copied in the order it is seen; SyTUI's own
  selection copies the text as it is read. Behind tmux, Zellij and GNU screen the letters are always
  sent in the order they are read. A terminal that turns each styled run apart can swap two
  neighbouring right-to-left elements, and a left-to-right block does not reorder right-to-left
  elements in it. Text drawn as pixels has none of these limits: a line has the direction of its
  block, whatever letter it starts with, and its words stand where a browser puts them.
- `has-[...]:` holds while a descendant matches the selector and re-evaluates when that
  descendant's state changes. Only selectors made of state, `aria-*` and `data-*` conditions
  are evaluated; others are rejected with a diagnostic.
- `aspect-ratio` (`aspect-square`, `aspect-video`, `aspect-[w/h]`) is a supported property.

### Element depth

The element tree can be at most 256 levels deep, counted from the app root; a deeper tree fails
with `element tree depth exceeds the limit`. `Markdown` draws deeply nested quotes and lists
flat instead: once they take 12 element levels (a quote takes one, a list three), further
quotes lose their frame and further lists their indentation.

### Pasting

A paste that stalls for 5 s without its end marker has lost it: the paste is discarded, and so
is the input that follows, until input is silent for 5 s or Ctrl+C is pressed.

A paste is taken whole up to 4 MiB and refused whole above that, with a notice. Text pasted into a
terminal that does not mark pastes counts as typed, and the app reads it at about a megabyte a
second. Keys other than text, or text mixed with them, take longer: 1 to 11 KB a second, depending
on the app.

Keys keep their order, but a Ctrl+C that was not read for 5 s goes first. What was typed before it is
dropped, as in a shell, and the key then does what it always does in the app. Marked pastes the app
has begun to read, resizes and answers of the terminal are kept. A Ctrl+C inside a marked paste is
text. The 5 s begin once the key has reached the app. A busy app takes in what its terminal holds
whenever it has handled some input, up to 4 MiB: behind 2.5 to 3.8 MB of keys and mouse reports the
key was there after 0.3 to 9 s. Behind more than 4 MiB it is still in the terminal, where the app
cannot see it. Every other key waits its turn, so behind megabytes of input it can take minutes.
SIGTERM ends the app without waiting for its input.

### Closing behind a terminal that paused

Rows of a `Scrollback` that gathered while the terminal took no output are all written before
`exit()` closes the app, so none is missing: 2,000 rows took about 8 s. Ctrl+C and SIGTERM end the app
sooner.

### Scrolling

- The engine owns scrolling. Rust picks the container and the rows of a wheel
  report or navigation key, runs glides on its motion clock (which also wakes
  the frame loop), and glides a focus reveal (Tab to a control below the fold)
  instead of jumping. The TypeScript host only forwards gestures.
- A lone mouse-wheel notch moves three rows, but no more than the box it scrolls
  shows, so a box of one or two rows skips nothing; a dense stream of wheel reports
  (a trackpad) moves one row each. PageUp, PageDown, Home and End glide to their
  row in about a tenth of a second, and any other scroll ends the glide where
  it stands.
- `ref.select()` and `ref.setSelectionRange(start, end)` select text in an `input` as on the web, without
  moving focus. The range is widened to whole characters, and a disabled field ignores both.
- `ref.scrollIntoView({ block, scrollMargin, scrollPadding })` is `Element.scrollIntoView` for rows: it moves
  the nearest scrollable ancestor (`block` is `"start"` by default, or `"nearest"`, `"center"`, `"end"`;
  `scrollMargin` and `scrollPadding` are rows, like `scroll-margin-block` and `scroll-padding-block`). It works
  from the last accepted commit, so call it from a layout effect: an element that commit did not place yet is
  revealed after the commit that places it. Render every row of an `overflow-y-auto` list; rows outside the box
  are clipped, not painted.
- `onWheel` on an element claims a wheel report; `event.scroll(handle)` forwards
  it to a scroller.
- `onScroll` on a scrolling `div` fires from each accepted commit in which
  the element's scroll offset changed (a wheel, key or glide step, `scrollTo`, or
  a focus reveal), with the offset, extent and content box of that commit. The
  event arrives after the frame is written, so a position readout set from it
  trails by a frame. Do not drive a scrollbar thumb from it.
- A scroll-linked thumb: a scrolling `div` carries `scrollId="name"` and any element inside a
  track view carries `scrollThumbFor="name"`. The engine sizes and places the thumb in the same
  commit that scrolls the container, wherever the two sit in the tree, so the thumb never follows
  the content by a frame. A `scrollThumbFor` that names no `scrollId` leaves the thumb without
  rows.
- An anchored or owner-relative overlay in a scrolled container follows the
  engine's scroll (the overlay plan is made again from the commit that moved it).
- A box with `overflow-y-auto` also scrolls sideways when its content is too wide: a sideways wheel,
  Shift+wheel, Left and Right on the focused box and `scrollTo({ column })` move it, and
  `getScroll()` reports `column`. `overflow-x-hidden` turns that off; wrapping content needs no
  sideways scrolling.

### Live restyle and container queries

- A `ThemeProvider` scope and any `className` restyle a mounted screen in place. The app-wide
  `tailwind.theme` passed to `run` is compiled once at start; a change to it needs a restart.
- `@container` variants measure the container's laid-out width in cells, in the same commit that
  lays out the pane. They style descendants only: an element cannot restyle the container that
  measures it, and there is no JavaScript hook for the container size. Branch on `onLayoutChange`
  when the tree itself, not only its styling, must change with the pane.
- `useCapabilities()` and `useEnvironment()` re-render on a ledger change, not on a change of
  process variables: the environment variables are read once at start.

### Chart labels

`Chart` prints text around its plot: a value at every y tick, the authored
point labels under the plot (one that would touch its neighbour is left out)
and, with `showLegend`, a row of coloured swatches and series labels above it.
The engine has no text that only the graphics route paints, so the labels are
cell text over the plot's margins on both routes and the cell plot leaves its
own legend out. `Chart` does not know the route: it emits one description and
the engine draws the canvas or the cell plot. `mode="table"`, `mode="rows"` and
an authored `cellFallback` are text only and carry no margin labels.

### Typeface

- Cell route (HARD): the terminal draws every character in its own font, one column wide;
  `font-sans`, `font-mono` and every other family utility change nothing.
- Kitty route: the default family is the bundled sans (Inter), as Tailwind's `font-sans` is the
  default on the web. Text in the sans face is shaped, and drawn as pixels in a surface of its own
  box, at every size from `text-xs` up. `font-mono` (or a `font-family` list whose first
  generic family is `monospace`) keeps text on the cell grid in the terminal's font: use it for
  code blocks, `kbd` chips, terminal surfaces and editor panes. Any other family name is looked
  up in the engine's user and system fonts, with the bundled faces as fallback.
  With `layout: "pixels"`, `font-mono` text whose box starts between two cells is drawn as pixels
  in the bundled monospace face, so it stands where its box does. Text that keeps its white space
  (`whitespace-pre`, `whitespace-pre-wrap`) stays on the grid, as logs should; so do `CodeBlock`,
  `DiffView` and `TerminalSurface`.
- Text that stays on cells without `font-mono`, and why:
  - Text in reverse video, and text in the terminal's default foreground while the terminal has
    not reported that colour: only the terminal knows it, so pixels could only approximate it.
    Give the text an explicit colour to draw it as sans. Default-coloured text is drawn as sans once
    the terminal reports its foreground.
  - Text that carries a separate source text or a source map (a rendering of other text, such
    as highlighted code): its copy text is not what is shown, so the cells keep the pairing.
  - Text whose `textPolicy` is `required` (the author demands native cells).
  - Text that holds terminal graphics (box drawing, block elements, geometric shapes, braille
    and private-use icon glyphs): they only tile and align on the grid's monospace.
  - Text on the cell route, which has no pixels to draw into.
- Layout reserves the shaped width of a line rounded up to whole cells, so a sans label is as
  wide as its glyphs need (about nine in ten of the columns its characters count). Line
  breaking, `truncate` and `line-clamp` measure the same shaped widths, so the rows layout
  reserves are the rows drawn. The shaped advances come from one cache per engine, keyed by
  face, size and text.
- Every cell of a sans row belongs to exactly one selection unit: a glyph owns the cells from
  the cell its start rounds to up to the cell where the next glyph's start rounds to, and
  glyphs that start in the same cell share one unit. Hit testing, pointer selection and copy
  follow those units. A press inside a unit resolves to the unit's head.
- The caret of a field whose text is pixels is a thin image exactly between two letters, in the
  caret colour. It does not blink. The terminal's cursor is hidden and waits on the cell nearest to
  it. Where cells draw the text, the terminal's cursor is the caret. Selected text is marked from
  cell to cell, so the edge of the mark can stand up to half a cell beside the caret.
- Underline and strike-through of sans text are drawn as rules in the text colour.
- `decoration-double`, `decoration-wavy`, `decoration-dotted` and `decoration-dashed` show on cells
  only where the terminal draws them: Kitty, Ghostty, Konsole, WezTerm, VS Code, the VTE terminals
  and any that reports the style back when asked. Elsewhere, inside tmux included, the line is
  straight.
- Changing a sans string changes its surface's pixels, not its size when the cells it covers stay
  the same. On a terminal that proves at startup it replaces part of an uploaded image (Kitty
  frame edit, `a=f`), the changed surface takes over the image of the retiring surface it
  differs least from and sends only the rectangles that differ, so a streamed token keeps one
  image resident and uploads nothing new. A terminal that refuses or ignores the edit uploads
  each changed surface whole, and so does a surface whose size changed; a surface that only
  moves or scrolls is never sent again.
- Rows of an input are broken by the input, in cells of its own columns, and each row is then
  shaped: a row that shaped wider than the box is scaled down to fit it.

### Text sizes

- Cell route (HARD): cells have one glyph size, so no size from `text-xs` to `text-9xl`
  changes layout or drawing. Every character is one column and every line one row; a heading
  with `text-3xl` is the same box as one without.
- Kitty route: glyphs are `px / 16` rows tall at every size, the ratios a browser draws, and a
  row is taken as at most 2.2 times the cell width so a tall cell does not stretch the letters.
  The box takes whole rows, `ceil(px / 16)`: xs, sm and base one row; `text-lg` to `text-2xl`
  two; `text-3xl` two, 4xl and 5xl three, 6xl four, 7xl five, 8xl six and 9xl eight. Sans text is
  shaped and drawn as described under Typeface, with Inter's optical size set from the CSS size;
  `font-mono` text of every size is the cell's monospace text on the column grid.
- A size, numeric weight, font family or alignment class on a box reaches the text inside it.
- `Heading` levels 1 to 6 carry `text-3xl` to `text-sm`.
- Hit testing, selection and carets follow the layout box, which contains the glyphs, and for
  sans text the cells its shaped glyphs cover (see Typeface).
- A `font-size` that needs geometry to resolve (`%`, `vw`, `vh`) is dropped.

### Shadows

- `shadow-*` (box shadow): a blurred, offset layer under the box on the Kitty route, clipped by
  its radius; hit testing ignores it. On the cell route the blur is dropped and the shadow is the box
  moved by its offset (at least one cell when the offset is not zero) and grown by its spread, minus
  the box, at no less than 25% alpha. The edge of an outer shadow is half a cell wide, drawn with
  half blocks; with ASCII borders or one colour (monochrome) it takes whole cells.
- `drop-shadow-*` (DESIGN, approximation): lowered to a box-shadow layer after the box's own
  shadows (at most five layers in all). The engine has no alpha silhouette to cast from, so the
  shadow follows the element's box, not the shape of what it paints. Spread and `inset` are not
  valid in `drop-shadow()`. Cells get the same quantised approximation.
- `text-shadow-*` (Kitty route): the first layer is drawn as a crisp copy of the glyphs at its
  offset; blur and further layers are not drawn. A glyph shadow promotes the text to pixels.
  The cell route ignores it (HARD, `SYTUI_LIMIT_CELL_SHADOW_TEXT`).
