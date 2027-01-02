# SyTUI product guide

Application code imports from `@synthryn/sytui` and test code `render` from `@synthryn/sytui/testing`.
The [API guide](api.md) documents the facade. These examples assume the JSX settings from the
[package README](../../packages/sytui/README.md).

The showcase (`npx @synthryn/sytui-showcase`) is the per-component
reference: every component has a page with live demos, props, keyboard map and
accessibility notes.

## Components

`@synthryn/sytui` exports React Aria-shaped components. They ship default styles; a
`className` (Tailwind utilities) on any part adds to them ([size, width and words](sizing.md)), with state exposed as `data-*`
attributes (`data-[hovered]:`, `data-[focus-visible]:`, `data-[selected]:`) and
render props. Compound components compose from their parts, as in React Aria.

| Group         | Components                                                                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Typography    | `CodeBlock`, `DiffView`, `Heading`, `Icon`, `Keyboard`, `Markdown`, `Text`                                                                                                           |
| Actions       | `Button`, `Link`, `ToggleButton`, `ToggleButtonGroup`, `Toolbar`, `Menu`, `MenuItem`, `MenuSection`, `MenuTrigger`, `SubmenuTrigger`, `ContextMenuTrigger`                           |
| Text input    | `TextField`, `Input`, `TextArea`, `SearchField`, `ComboBox`, `Autocomplete`, `TokenField`, `TokenInput`                                                                              |
| Number        | `NumberField`, `Slider`                                                                                                                                                              |
| Forms         | `Form`, `Label`, `FieldError`                                                                                                                                                        |
| Selection     | `Select`, `SelectValue`, `ListBox`, `GridList`, `Table`, `Tree`, `Checkbox`, `CheckboxGroup`, `Radio`, `RadioGroup`, `Switch`, `TagGroup`, `Tag`                                     |
| Navigation    | `Tabs`, `TabList`, `Tab`, `TabPanel`, `Breadcrumbs`, `Breadcrumb`, `Sidebar`, `SidebarProvider`, `Pagination`                                                                        |
| Layout        | `Card`, `Group`, `ScrollPanel`, `ResizablePanelGroup`, `ResizablePanel`, `ResizableHandle`, `Separator`, `Disclosure`, `DisclosureGroup`, `VirtualFeed`, `Virtualizer`, `Scrollback` |
| Overlays      | `CommandPalette`, `Dialog`, `DialogTrigger`, `Modal`, `ModalOverlay`, `Popover`, `Sheet`, `Tooltip`, `TooltipTrigger`, `HoverCard`, `HoverCardTrigger`                               |
| Status        | `Badge`, `Chip`, `Notice`, `EmptyState`, `Spinner`, `Skeleton`, `Meter`, `ProgressBar`, `Toast`, `ToastRegion`, `ErrorBoundary`                                                      |
| Date and time | `Calendar`, `RangeCalendar`, `DateField`, `TimeField`, `DatePicker`, `DateRangePicker`                                                                                               |
| Color         | `ColorArea`, `ColorField`, `ColorPicker`, `ColorSlider`, `ColorSwatch`, `ColorSwatchPicker`                                                                                          |
| Media         | `Image`, `Chart`, `Canvas`, `TerminalSurface`                                                                                                                                        |

HTML tags (`div`, `span`, `p`, ...) are the intrinsics for everything the
components do not cover. A disabled, pending or invalid control keeps its
accessible identity and its visible state; it does not pretend that an action
succeeded.

## A responsive recipe

Keep state, I/O and handlers in the application. Breakpoints are measured in
terminal columns, so one tree serves narrow and wide terminals. Give every
interactive control an accessible name and show a visible loading or failure
branch for asynchronous work:

```tsx
import { useState } from "react";
import { Button, Table, TableBody, TableHeader, Cell, Column, Row, run } from "@synthryn/sytui";

type Status = "loading" | "ready" | "failed";

function Builds() {
  const [status, setStatus] = useState<Status>("loading");
  return (
    <div className="flex flex-col gap-1 p-1 w-full h-full">
      <div className="flex flex-col gap-1 sm:flex-row">
        <span className="font-bold text-primary">builds</span>
        <span className="hidden text-muted-foreground sm:block">{`status: ${status}`}</span>
      </div>
      {status === "loading" ? <span>loading builds...</span> : null}
      {status === "failed" ? <span className="text-destructive">could not load builds</span> : null}
      <Table aria-label="recent builds">
        <TableHeader>
          <Column id="job" isRowHeader>
            Job
          </Column>
          <Column id="state" width={10}>
            State
          </Column>
        </TableHeader>
        <TableBody>
          <Row id="build">
            <Cell>build</Cell>
            <Cell>{status}</Cell>
          </Row>
        </TableBody>
      </Table>
      <Button variant="secondary" onPress={() => setStatus("loading")}>
        retry
      </Button>
    </div>
  );
}

await run(<Builds />).waitUntilExit();
```

The status is a placeholder: set it from your own loader, and start that loader in `onPress`.
Test the same recipe at 120, 80, 40 and 20 columns with `user.resize`. `run`
owns the process boundary and its default interrupt policy.

## Motion

Transition and animation utilities run on the native motion clock, not in
application code or a browser loop. A test moves that clock only through
`user.advanceTime(ms)`, so transitions are deterministic. Honour reduced-motion
preferences with the `motion-reduce:` variant, which the engine resolves from
the terminal's style environment:

```tsx
import { ProgressBar, run } from "@synthryn/sytui";

await run(
  <ProgressBar aria-label="syncing" isIndeterminate className="motion-reduce:hidden" />,
).waitUntilExit();
```

## Forms

`Form` groups fields: Enter in a text field submits it, native validation
blocks an invalid submit, and server errors reach the fields by `name`.
`NumberField`, `Select`, `Checkbox`, `CheckboxGroup`, `RadioGroup` and `Switch` are
submitted under their `name` too. With `isRequired` an empty one blocks the submit,
except a `Switch`; a `Checkbox` or `Switch` that is off is not in the data. A field is a `TextField` that composes `Label`, `Input`, a
description and `FieldError`:

```tsx
import { useState } from "react";
import { Button, FieldError, Form, Input, Label, Text, TextField, run } from "@synthryn/sytui";

function Search() {
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");
  return (
    <Form aria-label="search" onSubmit={() => setSubmitted(query)}>
      <TextField name="query" value={query} onChange={setQuery} isRequired>
        <Label>Query</Label>
        <Input placeholder="search jobs" />
        <Text slot="description">Press Enter to search</Text>
        <FieldError />
      </TextField>
      <Button type="submit">search</Button>
      <span>{`searched: ${submitted}`}</span>
    </Form>
  );
}

await run(<Search />).waitUntilExit();
```

Use `validate` for synchronous checks and `Form`'s `validationErrors` for
errors that arrive from a server. State stays in React; there is no controller
object to keep alive or dispose.

## Selection and large data

Terminals keep Shift+click for their own text selection, so in a field or on page
text use Ctrl+click to extend the selection. `SYTUI_SHIFT_CLICK=1` asks the
terminal to send Shift+click to the app instead (xterm and Ghostty do; Kitty
cannot).

A box with an `onClick` keeps the text in it selectable, as in a browser: a drag selects and does not
click, a press and release in one place clicks. The text of a control (a button, a link with a
handler, a list row, a tab, anything with such a `role` or `select-none`) is not selected.

With `selectable` or the class `select-text` on an element around the text, a drag may also start on
an empty place in it: in the gap between two paragraphs, in the padding or past the end of a line. It
begins at the nearest text, and a click there takes a selection away. Text without `selectable`
stays out of the selection.

A text selection dragged past the edge of a scroll area scrolls it and copies everything it went
over, in a `VirtualFeed` too, each line as it was when it left the screen. It keeps up to 10,000
rows beyond the screen and scrolls no further then.

`Select`, `ListBox`, `GridList`, `Table` and `Tree` take their items as
children or from a collection: pass an array of items and a render function.
A `Table` supports sortable
columns (`allowsSorting`, `sortDescriptor`, `onSortChange`), row selection
(`selectionMode`) and a row action (`onRowAction`); its header stays on top
while the body scrolls. Keep filtering, sorting and paging in your own data
layer and pass the visible page, so the renderer never enumerates the whole
collection:

```tsx
import { useState } from "react";
import { Cell, Column, Row, Table, TableBody, TableHeader, run } from "@synthryn/sytui";

interface Job {
  readonly id: string;
  readonly name: string;
  readonly size: number;
}

const jobs: readonly Job[] = [
  { id: "a", name: "build", size: 9 },
  { id: "b", name: "test", size: 2 },
];

function Jobs() {
  const [sort, setSort] = useState<{
    column: string | number;
    direction: "ascending" | "descending";
  }>({ column: "size", direction: "descending" });
  const rows = [...jobs].sort((left, right) =>
    sort.direction === "ascending" ? left.size - right.size : right.size - left.size,
  );
  return (
    <Table aria-label="jobs" sortDescriptor={sort} onSortChange={setSort}>
      <TableHeader>
        <Column id="name" isRowHeader>
          Name
        </Column>
        <Column id="size" allowsSorting width={8}>
          Size
        </Column>
      </TableHeader>
      <TableBody items={rows}>
        {(job) => (
          <Row id={job.id}>
            <Cell>{job.name}</Cell>
            <Cell>{String(job.size)}</Cell>
          </Row>
        )}
      </TableBody>
    </Table>
  );
}

await run(<Jobs />).waitUntilExit();
```

A table is not a replacement for an application database, cache or
persistence layer.

## Overlays

`DialogTrigger` opens a `Modal` or `Popover` around a `Dialog`; a `Button` with
`slot="close"` inside closes it:

```tsx
import { Button, Dialog, DialogTrigger, Heading, Modal, run } from "@synthryn/sytui";

await run(
  <DialogTrigger>
    <Button>Remove</Button>
    <Modal>
      <Dialog>
        <Heading slot="title">Delete file</Heading>
        <span>This cannot be undone.</span>
        <Button slot="close">Cancel</Button>
      </Dialog>
    </Modal>
  </DialogTrigger>,
).waitUntilExit();
```

When a `Modal` or `Sheet` opens, focus goes to the first descendant with `autoFocus`; failing that,
to the element named by its `initialFocus` ref; failing that, to the first focusable element. Closing
returns focus to the element that opened it, without scrolling to it. Give a text field `autoFocus`
(or point `initialFocus` at it) so a Close button above it does not take focus first.

Enter and Space press nothing in a dialog that is not on the screen yet. Terminals do not tell a held
key from a new press, though: let a dialog that grants something open with Cancel focused, or wait a
moment before it takes an answer.

`Toast` renders inside a `ToastRegion` that reads a `ToastQueue`; add to the
queue from any handler and the region announces and dismisses each notice. It draws at most five,
fewer where the window has no room, and counts the rest.

`ResizablePanelGroup` keeps the panel sizes itself, or takes them from `sizes` and proposes changes
through `onLayout`. A double click on a handle goes back to the default sizes. A `collapsible` panel
folds away when a handle is dragged past half of its `minSize`, and Enter on the handle folds and
unfolds it.

## Diffs and the command palette

`DiffView` draws a unified patch, or the diff of two texts that the native engine computes, with
line numbers, syntax highlighting and long unchanged runs folded into a button that expands
them. A copy holds the code without gutters or markers. See [Markdown, code and diffs](markdown.md).

```tsx
import { DiffView } from "@synthryn/sytui";

export const Change = ({ before, after }: { before: string; after: string }) => (
  <DiffView oldText={before} newText={after} fileName="app.ts" mode="split" />
);
```

`CommandPalette` is a modal search built from `ModalOverlay`, `Autocomplete` and `ListBox`.
Static items are fuzzy-ranked and grouped by their source's title; a source that is a function
of the query is asked on each keystroke and may return a promise. Escape closes it and focus
returns to what opened it.

A full-screen app owns the screen, and `console.log` is not filtered there. Pass text that came
from outside the program through `terminalSafe` before you write it to the terminal yourself.

```tsx
import { CommandPalette } from "@synthryn/sytui";

export const Palette = ({
  open,
  setOpen,
  run,
}: {
  open: boolean;
  setOpen: (open: boolean) => void;
  run: (id: string) => void;
}) => (
  <CommandPalette
    isOpen={open}
    onOpenChange={setOpen}
    onAction={(item) => run(item.id)}
    sources={[
      {
        id: "commands",
        title: "Commands",
        items: [{ id: "new", label: "New session", shortcut: "Ctrl+N" }],
      },
      {
        id: "files",
        title: "Files",
        items: async (query) => (query === "" ? [] : [{ id: query, label: `${query}.ts` }]),
      },
    ]}
  />
);
```

## Images, charts and the cell fallback

SyTUI prefers Kitty graphics. On a Kitty-graphics terminal (such as Kitty or
Ghostty) `Image`, `Chart` and `Canvas` draw pixels; on any other terminal the
same tree draws terminal cells with the same layout. `Image` takes a base64 PNG
or JPEG source, an accessible `alt` and the `bounds` in cells it occupies, and
its `cellFallback` text fills that box on cells:

```tsx
import { Image, run } from "@synthryn/sytui";

// An 8x4 PNG, left half red and right half blue.
const data =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAFElEQVR4nGP4z8AAR0jM/wzUkwAAOn4f4QhCQp4AAAAASUVORK5CYII=";

await run(
  <Image
    alt="Red and blue swatch"
    bounds={{ columns: 16, rows: 3 }}
    source={{ mimeType: "image/png", data, width: 8, height: 4 }}
    cellFallback="[red | blue]"
  />,
).waitUntilExit();
```

Set `loading` or `error` on an `Image` to show its pending and failed states.
GIF, WebP and payloads above the wire limit are refused with a clear error, and
a source that fails to decode degrades to the same fallback. Force a backend
(an [advanced option](api.md#route-and-rendering-knobs); `auto` is right for most apps)
with the `renderer` setting (`"auto"`, `"kitty"` or `"cell"`) in
`sytui.config.ts` or `run`'s options; `auto` detects the terminal. A `Chart`
(`label`, `points` or `series`, `width`) is one plot: pixels on a graphics
terminal, cells elsewhere, with the same value ticks and point labels as text
in the margins on both, and a text summary for assistive technology:

```tsx
import { Chart, run } from "@synthryn/sytui";

const points = [
  { id: "mon", label: "Mon", value: 3 },
  { id: "tue", label: "Tue", value: 7 },
];

await run(<Chart label="Deploys per day" points={points} width={30} />).waitUntilExit();
```

`TerminalSurface` shows a child terminal inside a box. Give it a `frame`, a
`surface` or a `controller` to present a child terminal you run yourself, or
give it a `command` to let SyTUI run the child:

```tsx
import { TerminalSurface } from "@synthryn/sytui";

const repo = process.cwd();
const close = (exit: { readonly code: number | null }) =>
  console.log(`lazygit exited with ${String(exit.code)}`);

<TerminalSurface command="lazygit" cwd={repo} columns={100} rows={30} onExit={close} />;
```

The child runs on its own pseudo-terminal, owned by the native engine. Its
output goes through a Rust VT parser into a cell model and is drawn as text in
the box; nothing it writes ever reaches the parent terminal, so it cannot move
the cursor, switch the screen, enable mouse reporting or change modes of the
host. On the alternate screen of a program that does not ask for the mouse,
such as `less`, the wheel sends arrow keys. On its normal screen the surface keeps up to 1,024
rows of history, which the wheel scrolls; typing returns to the live screen. Colours, the alternate
screen, scroll regions, application cursor keys, mouse reporting (SGR and legacy) and bracketed
paste work. Text the child conceals (SGR 8), such as a password, is drawn as blanks in the background of its
cells. Your app never receives it: selecting and copying it gives spaces, and screen readers and
tests read spaces too. (xterm leaves concealed text out of a copy; Kitty does not know SGR 8 and shows it.)
Images and other string protocols (DCS, APC, and other OSC) are consumed and dropped.

What the child says besides drawing reaches your app through callbacks, never the terminal:

| Prop               | Called when                                                                          |
| ------------------ | ------------------------------------------------------------------------------------ |
| `onTitle`          | the child set its window title (OSC 0 or 2); one over 256 bytes is cut               |
| `onBell`           | the child rang the bell                                                              |
| `onClipboardWrite` | the child asked to copy text (OSC 52); nothing is copied unless your handler does it |
| `onError`          | the command could not start or its terminal failed                                   |
| `onInputRefused`   | the child did not take typed or pasted input because too much was waiting            |

A clipboard text over 1 MiB as base64 is not passed on; `SYTUI_LOG` records the refusal.

While the surface has focus, every key and pointer report goes to the child
except the escape chord (`escapeChord`, default `ctrl+\`), which returns focus to
the app and calls `onEscape`. A terminal without the Kitty keyboard protocol
sends `ctrl+\` as the control byte 0x1c, which SyTUI also reports as that key. Ctrl+C goes to the
child, so to quit the app from a focused surface press `ctrl+\` first, then Ctrl+C.
The box size is `columns` by `rows` (default 80 by 24); changing them resizes
the child's PTY. The lines on the screen and in the history then wrap at the new
width, so a narrower box does not cut their text. A program on the alternate
screen (an editor, a pager) draws its screen again itself. The history keeps up
to 1,024 rows, and the oldest go first: in a narrower box the same lines take
more rows, so a full history loses some. `onExit` reports the exit code or signal once.

Unmounting the surface ends the child's whole process group: SIGHUP, then
SIGKILL after 250 ms to whatever ignored it. When the child exits by itself the
same sweep takes its background jobs with it. No descendant outlives the
surface.

On Windows the child runs on a pseudo console (ConPTY, Windows 10 version 1809 or newer). It is told
to close and killed after the same 250 ms, together with everything it started, also a program with a
window of its own such as an editor. A `command` without a path is looked up on the `PATH` with the
endings of `PATHEXT`, never in the current folder. A batch file (`npm` is `npm.cmd`) refuses
arguments with a quote, a percent sign or a control character, because `cmd.exe` could run a part of
them as a command; start the program behind it, such as `node`, to pass those. A batch file looks for
the programs it calls in the current folder first, so do not start one with a `cwd` you do not trust.
Arguments arrive exactly as given in programs that read them as Unicode; for an older program that
reads them in the Windows code page, Windows can turn a look-alike such as `＂` into a real quote. A
Windows console also sets a title when a program starts, so `onTitle` can hold the program's path.

## Diagnostics

Development diagnostics come from the runtime itself: set `SYTUI_LOG` (or the
`logging` config setting) to log, `SYTUI_PROFILE=1` to record per-frame
profiles, and `strictUtilities: true` to turn a dropped utility class into an
error. A failed run rejects `waitUntilExit()` with a typed `SytuiError`; format
it with `formatSytuiError`.

### Profiling

`SYTUI_PROFILE=1` (or `run(app, { profile: true })`, or
`profile: { budgetMs, overlayKey, file }`) turns on developer profiling.
`SYTUI_PROFILE=file=<path>` also picks the output file (default: the `SYTUI_LOG`
file, else `sytui-<pid>.jsonl` in `$XDG_STATE_HOME/sytui`, or
`~/Library/Logs/sytui` on macOS and `~/.local/state/sytui` elsewhere). Off,
nothing is installed: no React `Profiler`, no timer, no log line.

- `sytui.profile.frame` (one JSONL record per frame): `trigger`
  (`key`/`pointer`/`resize`/`state`), `total_ms` (input to applied native
  commit), `js_ms`, `render_ms`, `react_render_ms`, `react_commits`, `components`
  (top by self ms: `name`, `renders`, `self_ms`; self times need a development
  React build), `ops`, `nodes`, `encoded_bytes` and `native` (the
  completion-receipt stages: apply, style, layout, composition, damage, output,
  receipt, scheduling), `output_bytes` (what the frame sent to the terminal) and
  `caches` (hits, misses and evictions of shaped lines, glyphs and drawn surfaces
  since the start).
- `sytui.profile.slow` (warn) when a frame exceeds `budgetMs` (default 16),
  naming its top components and op counts.
- On exit, after the terminal is restored, `sytui.profile.summary` (p50/p95/max
  frame ms, slowest components, idle CPU %) goes to the log and stderr.
- `f12` (`overlayKey`, any chord such as `ctrl+shift+p`) toggles a corner box
  with the last frame, p95 and FPS. The key is consumed; the box refreshes on a
  250 ms timer that runs only while it is shown.

## Accessibility

The components publish role, accessible name, description, value and the
checked, disabled, expanded and selected states, their relationships and
live-region policy. Every interactive surface needs a stable accessible name
(`aria-label`, or a `Label` child) and a route reachable by keyboard and by
pointer where pointer input is supported. The
[closed accessibility schema](../../spec/sytui/schemas/accessibility.schema.json)
defines the wire fields and limits.

For an element that has no component, HTML tags accept `aria-label` and a `role`:

```tsx
import { run } from "@synthryn/sytui";

await run(
  <div role="status" aria-label="build status" className="text-success">
    <span>ready</span>
  </div>,
).waitUntilExit();
```

This is framework semantic metadata and a bounded textual view. It is **not**
OS screen-reader parity: SyTUI does not itself publish UIAutomation, AT-SPI,
AccessKit or another platform accessibility tree, and a terminal, PTY, SSH route
or emulator is not evidence of screen-reader APIs.

Compound components keep their relationships explicit: tabs reference their
tablist and active panel, tables their header and rows, and dialogs use a
dialog role and a label.

### Linear mode

`SYTUI_LINEAR=1` (or `true`), or `run(<App />, { linear: true })`, draws nothing and writes plain
lines for a terminal screen reader. A control is read as `name, role, value, states, place`:

| Attribute                     | What is said                                                                 |
| ----------------------------- | ---------------------------------------------------------------------------- |
| `aria-label`, `Label`, `role` | name and role of the control that takes the focus                            |
| `aria-valuetext`, `-valuenow` | the value of a slider, spin button or separator; a change once the key rests |
| `aria-disabled`, `isDisabled` | `disabled`                                                                   |
| `aria-pressed`                | `pressed`, `partly pressed` for `mixed`                                      |
| `aria-checked`                | `checked`, `mixed`                                                           |
| `aria-selected`               | `selected`                                                                   |
| `aria-expanded`               | `expanded`                                                                   |
| `aria-current`                | `current`, or `current page`, `step`, `location`, `date`, `time`             |
| `aria-readonly`               | `read-only`                                                                  |
| `aria-required`               | `required`; a radio takes it from its group                                  |
| `aria-invalid`                | `invalid`, then once the text of `aria-describedby`; a radio as above        |
| `aria-level`                  | `level 2`                                                                    |
| `aria-posinset`, `-setsize`   | `2 of 7`                                                                     |
| `aria-activedescendant`       | the named row: name, states and place, when another row is named             |
| `aria-live`                   | the region's new text; `assertive` starts with `Alert:`                      |
| `role="dialog"` opening       | its name, then its description or text                                       |

The library's `ListBox`, `Menu`, `Tabs`, `GridList`, `TagGroup` and `Tree` publish the place of
each item, counted over the whole collection, so a windowed list says it too. Rows of your own need
`role="option"`, `id`, `aria-posinset` and `aria-setsize`, and the control that keeps the focus
names the highlighted one:

<!-- docs-example: skip -->

```tsx
<TextArea aria-label="Message" aria-activedescendant={`command-${at}`} onKeyDown={moveRow} />
```

A focused text field stays on the last line as `name: value`. After a spoken line it is written
again when you type, or once nothing has been said for a second.

## Testing

For each workflow, test the loading, empty, failure, disabled and narrow states, both the keyboard
and the pointer route, and role, name, value and focus. Use `render` and `user` from
`@synthryn/sytui/testing`; add a PTY test when terminal ownership or restoration is involved.

```tsx
import assert from "node:assert/strict";
import { useState } from "react";
import { Checkbox } from "@synthryn/sytui";
import { render } from "@synthryn/sytui/testing";

function Agree() {
  const [agreed, setAgreed] = useState(false);
  return (
    <div className="flex flex-col">
      <Checkbox isSelected={agreed} onChange={setAgreed}>
        agree
      </Checkbox>
      <span>{agreed ? "agreed" : "not agreed"}</span>
    </div>
  );
}

const view = await render(<Agree />, { columns: 20, rows: 4 });
try {
  await view.user.press(view.getByRole("checkbox", { name: "agree" }));
  assert.match(view.frame(), /^agreed\s*$/mu);
  await view.user.keyboard("{Tab}{Tab}");
  await view.user.resize(40, 4);
} finally {
  await view.unmount();
}
```
