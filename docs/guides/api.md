# SyTUI public API

SyTUI is alpha; see [getting started](../getting-started.md#install) to install it and the
[support matrix](../reference/stability.md) for what is promised.

## Entry points

| Import                           | Use                                                                        |
| -------------------------------- | -------------------------------------------------------------------------- |
| `@synthryn/sytui`                | `run`, components, `ThemeProvider`, `cx`, config, keymaps, hooks and types |
| `@synthryn/sytui/testing`        | `render` and `user`: deterministic component tests (test files only)       |
| `@synthryn/sytui/testing/pixels` | `capture`: run an app on a scripted graphics terminal and picture it       |
| `@synthryn/sytui/starter`        | The deterministic starter generator                                        |
| `@synthryn/sytui/bundler`        | `writeRuntimeAssets`, for bundled applications                             |
| `@synthryn/sytui/lint`           | The lint plugin for oxlint and ESLint ([below](#command-line-and-lint))    |

Set `jsx` to `"react-jsx"` and `jsxImportSource` to `"@synthryn/sytui"` in the consumer
project's `tsconfig.json`; TypeScript selects the React runtime without
per-file JSX comments. The intrinsic elements are HTML tags
(see [HTML elements](#html-elements)); every other element is a component
exported from `@synthryn/sytui`.

Implementation subpaths are not part of the contract.

Every entry also loads with `require()`.

### Bundled applications

SyTUI loads a native binary and several packages from disk. Keep it external in your bundler
(`--external:@synthryn/sytui` and `--external:react` in esbuild) and install the dependencies
where the application runs. To ship one directory with no install step, keep `react` external and
call `writeRuntimeAssets` after the bundler:

```ts
import { writeRuntimeAssets } from "@synthryn/sytui/bundler";

writeRuntimeAssets("./out");
```

It writes SyTUI, React and their dependencies to `./out/node_modules`, so the bundle may include
SyTUI or leave it external. The result runs on the platform it was built on. One-file executables
are not supported.

## Application lifecycle

`run(element, options)` from `@synthryn/sytui` returns a handle with `exit()`, `waitUntilExit()`,
`whenIdle()`, `rerender(element)`, `setKeymap(keymap)`, `id` and `config`. It owns one persistent React
root; exiting unmounts it and releases effects and action registrations. A
construction failure also unmounts the root and rejects `waitUntilExit()`.
React hooks own application state.

`RunOptions` accepts the application options (keymap, actions, interaction
observers and advanced host options), every `defineConfig` setting (see
[Configuration](#configuration)), `tailwind` for the app's own `@theme` and
`@custom-variant` entries, and `onCommitted`. `run` owns the process boundary.
It installs the default interrupt handling, closes the app and restores
terminal modes (including Kitty images) on a signal or fatal process failure,
re-raises a terminating signal after cleanup, and `waitUntilExit()` resolves
with the run receipt. If the terminal can no longer be read, `run` prints why and sets
exit status 1, and the receipt holds the `error`.

The in-app exit is `useApp().exit()` from `@synthryn/sytui`; the handle's `exit()`
does the same from outside the tree. Both are idempotent and settle
`waitUntilExit()` once the terminal is restored. `useApp()` throws outside an
application started with `run`. A program that changes its screen mode ends one run and starts the
next: keys typed while the first closes reach the second if it starts within a second, and for about
a hundredth of a second between the two the terminal is the shell's and shows what is typed. `rerender(element)` replaces the tree;
components that stay mounted keep their state. `setKeymap(keymap)` replaces the application keymap
without remounting (`null` removes it), `id` is `RunOptions.id` or a generated one, unique among the
running apps, and `config` is a promise of the merged [configuration](#configuration).

`whenIdle()` resolves once every frame requested so far is painted and the
input it triggered is handled, and at once for an app that already closed.
`onCommitted` runs before a frame is written, so `whenIdle()` is how work that
must not compete with the first paint (loading code, opening connections)
waits for it. It rejects when called from inside an `onCommitted` or input
callback; start the wait from a promise continuation created outside them.
It waits for the app to have nothing left to do, so for an app that never rests (one that sets state
again after every frame, without a timer between) the promise does not settle. Work that only has to
follow one change belongs in `onCommitted` there.

```tsx
import { run } from "@synthryn/sytui";

const handle = run(
  <div className="flex flex-col gap-1 p-1 border border-border">
    <span className="text-success">ready</span>
  </div>,
);

const receipt = await handle.waitUntilExit();
void receipt;
```

Programmatic keyboard, pointer and resize input belongs to `@synthryn/sytui/testing`. Use one lifecycle owner: do not run a SyTUI
app inside another component that also owns raw mode, process signals,
terminal restoration or stdin parsing.

## HTML elements

The primitives are HTML tags, so a page reads like the markup you already know.
There is no DOM, CSSOM or browser layout: a tag is a lookup into a table of
host elements and default classes, and `className` utilities (Tailwind) decide
the rest.

| Tags                                                                                                                                                                   | Behaviour                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `div`, `section`, `header`, `footer`, `nav`, `main`, `article`, `aside`, `form`, `fieldset`, `ul`, `ol`, `details`, `dialog`, `table`, `thead`, `tbody`, `tfoot`, `tr` | Blocks: lay out with flex, grid or block utilities. `tr` is a row, `th` and `td` share the row.   |
| `p`, `h1` to `h6`, `a`, `button`, `label`, `legend`, `summary`, `li`, `option`, `th`, `td`, `strong`, `em`, `b`, `i`, `u`, `s`, `small`, `mark`, `code`, `pre`, `kbd`  | Flow: children (text and inline tags) run left to right and wrap. Headings are bold.              |
| `span`                                                                                                                                                                 | A run of text. With an element inside it, it is an inline box like `strong`.                      |
| `img`, `progress`, `meter`                                                                                                                                             | Text leaves: they hold text only (`img` shows its `alt`, `progress` and `meter` draw a text bar). |
| `input`, `textarea`                                                                                                                                                    | The text input, on the line of the text around it, 20 columns wide; `textarea` is multiline.      |
| `hr`, `br`                                                                                                                                                             | A rule and a line break.                                                                          |

Strings go directly inside any container: `<div>Hello</div>`. Text wraps at word boundaries to the
width of the box that holds it, with no class. `whitespace-nowrap` keeps one line, `truncate` and
`line-clamp-N` end it with an ellipsis. A word wider than its block or column is cut. In a flex row
an item keeps the width of its longest word, so the word is clipped instead: give the item
`min-w-0` or `wrap-anywhere`. These classes on a box reach the text inside it, as in CSS.

Props: `className`, `id`, `style`, `hidden`, `disabled`, `tabIndex`, `focusable`, `role`,
`aria-*`, `data-*`, `title`, `href`, `src`, `alt`, `type`, `name`, `value`,
`defaultValue`, `checked`, `placeholder`, `autoFocus`, and on `span` `selectable`, which lets the
pointer select its text. On an element around such text, `selectable` or the class `select-text`
lets a drag start beside the text too. `focusable` makes the element take the focus and a place in the Tab order
(`tabIndex={-1}` takes it out of that order, leaving `ref.focus()` and a click);
`focusable={false}` keeps the focus off it, also with a press handler or `tabIndex={0}`. White space in text is kept as written, except where text shares a line with
inline elements: there leading, repeated and trailing spaces collapse as in HTML (`whitespace-pre`
keeps them). Events: `onClick`, `onPress`, `onDoubleClick`, `onContextMenu` (secondary button), `onAuxClick`
(middle or secondary click), `onWheel`, `onPaste`, `onKeyDown`,
`onKeyUp`, `onFocus`, `onBlur`, `onFocusWithin`, `onBlurWithin`, `onChange`, `onInput`, `onSubmit`,
`onMouseEnter`, `onMouseLeave`, `onHoverStart`, `onHoverEnd`, `onPointerDown`,
`onPointerMove`, `onPointerUp`, `onPointerCancel`, `onLayoutChange` and
`onScroll`. The pointer and layout payloads are `DirectPointerEvent` and
`DirectLayoutEvent` (with `DirectRect` for the placement), exported from `@synthryn/sytui`;
`DirectStateEvent` is the hover and focus payload.
`onKeyDownCapture` and `onKeyUpCapture` run on the way down to the focused element, before its own
key handlers; `preventDefault()` there cancels the key's default action.

A plain `<button>` takes focus and presses on Enter, Space and click; `<a href>`
is a focusable link: without an `onClick` it opens web and mail addresses in the browser, unless the app
runs with `openLinks: false` or over SSH; `<input>`
is the host input.

Differences from the DOM, because a terminal has no pointer precision or
document:

- `onClick` is a press, like `onPress` on components: its event has `type`,
  `pointerType` (`"mouse"` or `"keyboard"`) and `target`, not a DOM `MouseEvent`.
  `onMouseEnter` and `onMouseLeave` are hover start and end.
- `onPress` is the same press. A press does not bubble and its event (`DirectPressEvent`) has no
  `preventDefault` or `continuePropagation`, unlike the key events of `useKeyboard`.
- Where an event has two names, both handlers run, each once with the same event, in this order:
  `onClick` then `onPress`, `onMouseEnter` then `onHoverStart`, `onMouseLeave` then `onHoverEnd`,
  `onInput` then `onChange` (both on each edit of an `input` or `textarea`; neither waits for the
  field to lose focus). A handler that throws or rejects is reported and the other still runs.
- `onChange` and `onInput` receive the new text as a string, not an event.
  `onSubmit` runs when Enter is pressed inside the form and receives
  `{ type: "submit", target }`.
- Key events carry `key`, `text`, `modifiers` and `repeat`; call `preventDefault`
  as in the DOM. `modifiers` is a list of `"shift"`, `"alt"`, `"ctrl"`, `"meta"`, `"super"` and
  `"hyper"` (`ctrl`, not `control`). `shiftKey`, `ctrlKey`, `altKey` and `metaKey` are booleans as
  in the DOM. `shortcutKey` is the key to compare with a
  shortcut: on a non-Latin layout the US key at that position, for a plain letter and for a chord
  with Ctrl or Alt, where the terminal names it. Compare `key` or `text` for typed text.
- `onFocus` and `onBlur` fire on the element that gains or loses focus only; they do not
  bubble. For a container that wants to know when focus enters or leaves anything inside it
  (the DOM's `focusin`/`focusout`, or a region of a focus cycle) use `onFocusWithin` and
  `onBlurWithin`: each ancestor the focus entered or left is called once per move, with the
  descendant as `target`.
- A focusable element with `readOnly` (an `input`, or `TextArea` with `isReadOnly`) takes focus
  and receives keys but is not edited and shows no terminal caret; use it, or a
  `tabIndex={0}` element, as a key-receiving focus target on a screen with nothing to type into.
  Keys pressed after the focused element unmounted and before its replacement's focus request
  is published go to that replacement.
- `ul`, `ol` and `li` draw no bullets or numbers, `select` and `option` do not
  keep a selection, `details` does not collapse and `label` does not move
  focus. Use `Select`, `Disclosure` and the field components for those
  behaviours; the tags are the primitives.
- `dialog` is hidden unless `open`; use `Dialog` and `Modal` for a real dialog.
- `input type="password"` is a [password field](#password-fields). `input` has no `checkbox` type; use
  `Checkbox`.

These elements need a browser engine and throw an error that names the tag and
the component to use: `script`, `style`, `iframe`, `video`, `audio`, `canvas`
(use `Canvas`), `svg`, `object` and `embed`. Components remain the way to get
behaviour: `Button`, `Menu`, `Dialog` and the rest are built from these tags.

## Components

`@synthryn/sytui` exports React Aria-shaped components: `Button`, `ToggleButton`,
`TextField`, `TextArea`, `Select`, `ComboBox`, `Menu`, `Dialog`, `Popover`,
`Tabs`, `Table`, `Tree`, `Calendar`, `DatePicker` and more (see the
[product guide](product-guide.md)). Each has default classes built on the
theme tokens below, which are always declared, so a component is styled with no
configuration; a string `className` adds to the defaults of that part, and the function form
replaces them ([size, width and words](sizing.md)). To add to a
`className`, `style` or `children` that may be a value or a function, use
`composeRenderProps(prop, (value, renderProps) => …)`, as in React Aria. Its result is a function,
so as a `className` it replaces the defaults even when the prop was a string: keep them with
`composeRenderProps(className, (value, { defaultClassName }) => cn(defaultClassName, value, "font-bold"))`.
State
is exposed as `data-*` attributes and render props, and input arrives through
callbacks such as `onPress`, `onChange` and `onSelectionChange`. Every component has a showcase page with its props,
keyboard map, accessibility notes and a demo (`npx @synthryn/sytui-showcase`).

Components that need a name for assistive technology take `aria-label` or a
`Label` child; tests query by that role and name. The [product guide](product-guide.md#components)
lists every component.

`Button` takes `size`: `"small"` (one row), `"default"` (two rows as pixels, three
as characters), `"large"` (three rows) or `"icon"` (default height, for one
glyph); the type is `ButtonSize`.
Text fields, selects and pickers take `"small"`, `"default"` and `"large"` (`FieldSize`; no
`"icon"`), and controls of one size name share a height. List rows (`ListBoxItem`, `MenuItem`)
are one row; their 48 px pointer target comes from hit slop. A `Group` draws the box of a compound field (an input with a
button beside it) and gives its `size` to the input inside it; buttons inside
another control default to `"small"`.

### Password fields

`type="password"` on `TextField`, `Input` or a plain `<input>` hides the value:

```tsx
import { Input, Label, TextField } from "@synthryn/sytui";

const token = (
  <TextField type="password" name="token">
    <Label>Token</Label>
    <Input />
  </TextField>
);
```

- The screen shows one `•` for each character a person sees, or `*` where the terminal shows ASCII
  only. The placeholder stays readable. Word keys and a double click take the value as one word.
- The value goes to `onChange`, `validate` and the form's data. SyTUI puts it in nothing else: not in
  the screen, the accessibility tree, linear mode, its logs and errors, or what a test reads.
- Copy, cut and a selection over the page give nothing and leave the clipboard as it was. Paste, undo
  and redo work.
- `type` may change while the app runs, for a button that shows the value: value, caret and focus
  stay, and the undo steps so far are dropped. While it is `"text"` the ordinary rules apply, except
  that a value your app replaces still does not come back by undo.
- A value your app replaces, or a form reset, takes the undo steps with it. It also ends an open input
  method composition, as in every input.
- It holds as much as any input, 16,384 bytes. A paste that does not fit is refused whole instead of
  cut, because nobody would see the missing part (see [Limits](#limits)).
- It is one line: a line break in a paste becomes a space, as in a browser, and one at either end goes. A
  key that needs its line breaks keeps them with `rawPaste` on the `Input`.

It does not protect the value from the application itself: what your handlers log, an error message
your `validate` returns, `onPaste` and `onKeyDown` handlers, React DevTools and the memory of the
process all can hold it.

### Words in another language

The built-in components ship their words ("Remove", "Loading", ...) in a few languages, and
`I18nProvider` chooses which. `defineLocale` adds a language or replaces some words; call it before
the components render. What a language leaves out stays as it was, and falls back to English.

```tsx
import { defineLocale, I18nProvider, SearchField } from "@synthryn/sytui";

defineLocale("fr", { searchField: { clear: "Effacer" }, spinner: { loading: "Chargement" } });

const app = (
  <I18nProvider locale="fr-FR">
    <SearchField aria-label="Recherche" />
  </I18nProvider>
);
```

The type `SytuiStrings` lists every component and word.

### Icons

`Icon` draws one of the bundled icons in the color of the text around it: vector
artwork on a graphics terminal and one plain character on cells, so no symbol
font is needed.

```tsx
import { Button, Icon } from "@synthryn/sytui";

const icons = (
  <div className="flex gap-2">
    <Button>
      <Icon name="copy" />
      Copy
    </Button>
    <Icon name="warning" label="Warning" />
  </div>
);
```

Without `label` an icon is decoration and hidden from assistive technology.
`size` is its height in rows (default 1; it is twice as wide in cells). `glyph`
replaces the bundled cell character with your own, for a font you know the
terminal has. The names, also exported as `ICON_NAMES`:

`check`, `close`, `plus`, `minus`, `chevron-up`, `chevron-down`,
`chevron-left`, `chevron-right`, `arrow-up`, `arrow-down`, `arrow-left`,
`arrow-right`, `search`, `menu`, `info`, `warning`, `error`, `star`, `heart`,
`folder`, `file`, `copy`, `trash`, `settings`, `play`, `pause`, `user`.

## Application keymaps

Define application commands once and pass the authored keymap to `run`. A
command fires the handler that a component registered with `useAction` (from
`@synthryn/sytui`) for the same command ID, or the matching entry of the `actions`
option. Both handlers get the command's context (`UIActionContext`) and, second, the interaction,
whose `signal` is aborted when the app starts to shut down. Use `compileKeymap` (or `defineKeymap`) to validate and inspect a map
before starting the app.

An upper-case letter means Shift plus the letter: `G` is `shift+g`, and `g g` and
`G` are different commands. Written with a modifier, the case of the letter does not matter:
`Ctrl+K` is `ctrl+k`, and Shift is spelled out as `ctrl+shift+k`.

`mod` is the platform's primary shortcut modifier: Ctrl on Linux and Windows, Command (`super`) on
macOS. Many macOS terminals keep Command for themselves and never send it, so bind `ctrl` as well
where a command has to work in any terminal.

Multi-stroke routes accept spaces or `>` between strokes and use the bounded
`keymapOptions.timeoutMs` setting (default 1000 ms, at most 60000; `0` waits for the next stroke).
`setKeymap` applies a new time-out at once. Equal-precedence conflicts fail compilation;
a route that is a prefix of another,
such as `ctrl+k` beside `ctrl+k ctrl+s`, also fails compilation and names both
commands. `prefixConflicts: "diagnose"` keeps the overlap and reports it in
`inspection.diagnostics`.

```tsx
import { compileKeymap, run, useAction } from "@synthryn/sytui";

const keymap = compileKeymap(
  [{ id: "palette.open", title: "open palette", source: "application", keys: "g g" }],
  { timeoutMs: 1_000 },
);
if (!keymap.ok) throw new Error(keymap.error.code);

function App() {
  useAction("palette.open", () => undefined);
  return <span>press g g</span>;
}

await run(<App />, { keymap: keymap.value }).waitUntilExit();
```

### Interaction observers

`interactionOptions` adds callback-only observers without exposing the command
registry, focus manager, hit tester or terminal host. `onCommand` and
`onCommandAsync` receive semantic command invocations; their return values are
ignored.

```tsx
import { run, type SytuiCommandInvocation } from "@synthryn/sytui";

const onCommand = (invocation: SytuiCommandInvocation): void => {
  if (invocation.commandId === "task.add") {
    // update application state here
  }
};

await run(<span>ready</span>, { interactionOptions: { onCommand } }).waitUntilExit();
```

Use observers only for cross-cutting logging or an embedding that owns the
command behaviour itself; component state belongs in the component.

### Observing committed frames

`onFrameAccessibility` receives each committed frame: its accessibility
snapshot, the focused and hovered node, and every placed element that carries a
`data-testid`, with the cells it visibly covers on the surface. It exists for
end-to-end tests and tooling; an app that does not pass it does no per-frame
work, and an exception thrown by the callback is ignored. A frame is delivered
when the native session accepts a commit, so a pointer move that changes no
style produces none. `hovered` is true for the element under the pointer and
its ancestors; `bounds` is null when nothing of the element is visible. An
element without a role or a name has `role`, `name` and `state` null, but still
has its id and cells.

```tsx
import { Button, run, type SytuiFrameAccessibility } from "@synthryn/sytui";

const onFrameAccessibility = (frame: SytuiFrameAccessibility): void => {
  const send = frame.nodes.find((node) => node.testId === "composer-send");
  if (send?.bounds !== null && send !== undefined) {
    // click at send.bounds.column + 1, send.bounds.row
  }
};

await run(<Button data-testid="composer-send">Send</Button>, {
  onFrameAccessibility,
}).waitUntilExit();
```

### Moving focus

At start the first element that can take focus has it, without showing it, so typing into a first
field needs no click. The first Tab or Shift+Tab shows focus on that element and moves nothing; the
next one moves on. This differs from a browser, where nothing is focused until the first Tab. The
same holds for any element that has focus but has never shown `focus-visible`, such as a button that
was only clicked. A Tab that an `onKeyDown` handler cancels with `preventDefault()` is the handler's.

A page key, Home, End, Escape, a chord or a typed letter shows no ring on a focus that nothing asked
for and nobody has seen. The arrows, Enter and Space act on that element and show it.
While focus is in that state, PageUp, PageDown, Home and End that nothing handles scroll the page:
the largest container that scrolls (inside an open modal, if there is one).

A component takes focus on mount with its `autoFocus` prop. To move focus
later, call the function `useFocusRequest()` (from `@synthryn/sytui`) returns with
the explicit `id` of the target element. The host applies the request when the
next frame commits, if the target is visible, enabled and focusable and the
user has not moved focus since the call; otherwise focus stays where it was.
`ref.blur()` on the focused element leaves nothing focused until focus is given again.

What moves the focus decides whether something scrolls. `ref.focus()` scrolls the containers of the
element to it, as in a browser, unless you pass `{ preventScroll: true }`. `autoFocus` in an item that
a `VirtualFeed` mounts out of view scrolls nothing. Nor does the focus that goes back when a dialog,
popover or menu closes.

`FocusScope` wraps a group of elements (a panel, a custom popup): `contain` keeps Tab inside it,
`autoFocus` focuses its first element on mount and `restoreFocus` returns focus on unmount, without
scrolling to it. Inside
it, `useFocusManager()` returns `focusNext`, `focusPrevious`, `focusFirst` and `focusLast`.

Where the terminal reports window focus, `onFocus` is told of each change.

### Input methods

An input method composes in the terminal, not in the application. The terminal draws the pre-edit
text in its own font over the field, at the terminal cursor, which every frame leaves on the caret
cell of the focused field; the candidate window follows it. The application receives only the
committed text. On the pixel route the caret is an image and the terminal cursor is hidden on the
cell nearest to it, so the pre-edit text can start up to half a cell and half a row beside it.

Composition events (`start`, `update`, `end`, `cancel`) exist only for hosts that embed SyTUI and
send them. A pre-edit is limited to 16,384 UTF-16 units.

### Pointer and touch input

Terminals keep Shift+click and Shift+drag for their own text selection. In a text field or on
selectable text Ctrl+click extends the selection, and in a list it extends a multiple selection.
`SYTUI_SHIFT_CLICK=1` asks the terminal to report Shift+click to the app instead (xterm and Ghostty
do; Kitty does not).

`SytuiInputMouseEvent` is the compatibility spelling for all cell-based
pointer input. Host-native samples may carry `device`, `pointerId`,
`isPrimary`, `contactCount` and `contactPolicy`; the facade fills omissions as
`mouse`, `0`, `true`, `1` and `single-primary`. A native touch cancellation is
delivered as `action: "cancel"` and must clear any application drag or
selection state without treating it as a release.

SyTUI currently admits one primary contact at a time. A host must label a
simultaneous-contact sample with `contactPolicy: "multi-contact"`; the
single-contact interaction bridge rejects that sample rather than collapsing
two contacts into one drag.

Host streams and lifecycle controls are pre-release options under the
`advanced` property. For example, `advanced.interrupts.signalPolicy: "caller"`
leaves process-signal ownership with the embedding application, which then owns
the complete terminal lifecycle; set `advanced.interrupts.enabled` to `false`
only when the caller also handles Ctrl-C input. `enabled: false` leaves the
handling of uncaught errors on; `failures: false` turns it off.

A `SytuiAppError` is bounded and has credential-like strings redacted; its `message` and `cause` can
still hold file paths, so read one before sharing it.

An error that ends the app is printed after the terminal is restored, and the
process exits with status 1. A caller of `waitUntilExit()` receives a render,
effect or element error as a rejection and reports it itself; an uncaught error
or unhandled rejection is raised again after the restore, so a process-level
`uncaughtException` handler still sees it. Errors thrown or rejected by event handlers do
not end the app: they are logged and passed to the `onError` option (set
`strictHandlers` to end the app instead). To contain a render or effect error,
wrap the subtree in `ErrorBoundary`:

```tsx
import type { ReactElement } from "react";
import { Button, ErrorBoundary } from "@synthryn/sytui";

function PreviewPane({
  fileId,
  preview,
}: {
  readonly fileId: string;
  readonly preview: ReactElement;
}) {
  return (
    <ErrorBoundary
      resetKeys={[fileId]}
      fallback={(_error, retry) => <Button onPress={retry}>Retry</Button>}
    >
      {preview}
    </ErrorBoundary>
  );
}
```

`advanced.screenMode` selects the owned terminal region. It defaults to
`"alternate-screen"`, while `"split-footer"` reserves a footer under the normal
shell output. An app that owns the terminal refuses `"main-screen"` before writing
anything. Split-footer rendering uses `advanced.footerHeight` (12 by default,
capped to the terminal height). `footerAnchor: "cursor"` starts the footer under
the shell prompt instead of at the bottom, `exitFooter: "clear"` erases it on exit
instead of leaving it, and mouse capture defaults to `"passthrough"` so the wheel
and text selection stay the terminal's. `<Scrollback mark>` marks prompts and
command output for terminals with shell integration, and
`useApp().setWorkingDirectory(path)` reports the working directory, on a whole screen too
(`shellIntegration: false` turns both off). `advanced.externalOutputMode` says what happens to `console.log` and other writes
to stdout while the app runs. The default captures them: a split footer prints them
above itself, and the alternate screen keeps the last 1 MiB and prints it after
leaving. An app that writes its own escape codes needs `"passthrough"`, which is
also the main screen's only mode. Stderr that goes to the same terminal is held
the same way. On Windows only writes through `process.stderr` are held, so native output still reaches the console. If the process crashes or is killed while holding it, a helper
process restores the terminal and prints the held text. A child program's standard output is not held: pipe
it, or run the program inside `useApp().withTerminal`.
[Serve an app over SSH](serving-over-ssh.md) describes what injected streams need.
An app whose input and output are both custom streams, neither open on the terminal the process was
started on (as `/dev/tty` is), takes nothing from the terminal, environment or
signals of the process, unless `advanced.remote: false` says that they lead to that terminal. Custom
streams must call the returned app's resize path when their
dimensions change.
Close a terminal stream you opened (`input.destroy()`) once the app has ended: Node goes on reading it, and
the process stays.

### Native session ownership

`advanced.nativeSession` changes only the terminal mode and native-frame output
owner. It does not replace the injected Node stream boundary; the host and
native session retain simultaneous, explicit responsibilities:

| Boundary                              | Node host responsibility                                                                                    | Native session responsibility                                                                     |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Input reads and parser admission      | Reads the injected stream and forwards bytes through native ingress                                         | Parses admitted bytes and publishes input events                                                  |
| Frame writes                          | Suppresses host-authored frames; a host-forwarded native frame may drain through the injected output stream | Produces native frames; native-direct bytes bypass the host writer                                |
| Terminal modes                        | Owns host mode leases; native output mode leaves these leases disabled                                      | Owns native raw, screen, and related physical modes                                               |
| Resize                                | Observes the stream or explicit resize source and forwards dimensions                                       | Applies each forwarded resize                                                                     |
| Stream, resize, and process listeners | Installs and removes all Node stream/resize/process listeners and owns signal policy                        | Installs no Node stream or process listeners                                                      |
| Cleanup                               | Detaches listeners, restores host flow, and closes the host                                                 | Restores native modes; app disposes a factory-created session, caller disposes a borrowed session |

`advanced.inputOwnership`, `advanced.interrupts`, and injected stream cleanup
therefore remain host or caller controls. A native session does not imply a
native Node stream or signal backend. A borrowed native session remains the
caller's responsibility after `app.close()`; dispose it to restore its native
terminal modes. A factory-created session is app-owned and is disposed during
app cleanup.

The owned runner observes `SIGINT` and `SIGTERM`, plus `SIGHUP`, `SIGQUIT`,
`SIGABRT`, and `SIGPIPE` on POSIX hosts (`SIGHUP`, sent when the window is closed, and `SIGBREAK` on Windows). An injected
`process` boundary may declare its `supportedSignals`; when omitted, SyTUI
probes the host's candidate signals and fails closed if registration is not
supported. `SIGTSTP` and `SIGCONT` use the separate typed
`jobControlSource` hook and are never inferred from process hooks. With
`interrupts.jobControl: true`, `useApp().suspend()` restores the terminal and
stops the process as Ctrl+Z does in a shell, for an app that binds its own
suspend key. In a full app Ctrl+Z does the same when no handler takes the key, so
a focused text field keeps it for undo. An injected
`jobControlSource` needs `jobControlStop` beside it for either. `suspend()` throws
without job control and on Windows. The whole process group
stops, so a package script that started the app stops with it. If the process cannot
be stopped, the app takes the terminal back and keeps running.
`useApp().repaint()` sets the terminal modes again and draws the whole screen,
images included. Ctrl+L does the same when no handler takes the key, and so does
a terminal that reports an unchanged size, as `dtach -r winch` does. In tmux with Kitty
graphics the app asks tmux for that signal on every attach. `useApp().setMouseReporting(false)` (also on the app) hands the mouse back to the
terminal while the app runs, so the terminal's own selection works; hover and held
pointers are cancelled, keys and bracketed paste are unaffected, and suspend and
resume keep the choice. `true` takes the mouse again. It does nothing where the
app reports no mouse.

`useApp().withTerminal(work)` (also on the app) gives the terminal to another program and takes it
back when `work` settles. Start the program inside `work` with `stdio: "inherit"`:

```tsx
import { spawn } from "node:child_process";
import { once } from "node:events";
import { Button, run, useApp } from "@synthryn/sytui";

function EditButton({ file }: { readonly file: string }) {
  const app = useApp();
  const edit = () =>
    app.withTerminal(async () => {
      const editor = spawn(process.env.EDITOR ?? "vi", [file], { stdio: "inherit" });
      await once(editor, "close");
    });
  return <Button onPress={edit}>Edit</Button>;
}

await run(<EditButton file="notes.txt" />).waitUntilExit();
```

Until `work` settles the app reads no input and draws nothing; state changes, titles, clipboard
writes and notifications wait. Then it takes a new window size and draws the whole screen, images
included. The call settles as `work` does, with its result or its own error. If the terminal cannot be taken
back, it rejects with `SYTUI_APP_TERMINAL_NOT_RETURNED`, or with an `AggregateError` of both failures.
Inside `work`, do not wait for the app: `invalidate()`, `whenIdle()`, `step()` and `run()` reject.
Keys typed while the terminal is being given away reach the app once it is back. Ctrl+C reaches the other
program and does not end the app. The call rejects with `SytuiAppError` before the app has started,
once it is closing, while another call runs, and where there is no terminal to give: headless apps
and Windows.

Mouse positions are whole cells. Where the terminal reports them in pixels, pointer events also carry
`columnFraction` and `rowFraction`, from 0 at the left or top edge of the cell to 1, and sliders, colour
areas and hit regions use them; elsewhere both are absent. A drag that leaves the window is cancelled.

Before an
owned fatal signal or uncaught process failure is re-raised, SyTUI closes the
app and restores modes owned by the app. Borrowed native modes remain
caller-owned and require explicit native-session disposal after app cleanup.
Use `signalPolicy: "caller"` when an embedding process owns those policies; an app that is not on the
terminal of the process has it by default.
An owned signal received during startup waits for the initial publication and
run handoff before retiring native output and restoring the terminal.

## Sources and state

React state, effects and external stores (`useSyncExternalStore`) own
application state. A store outside React is read with `useSyncExternalStore`
and stays caller-owned: dispose it after the app closes.

```tsx
import { useSyncExternalStore } from "react";
import { run, useRenderContext } from "@synthryn/sytui";

const store = {
  getSnapshot: () => "ready",
  subscribe: (_listener: () => void) => () => undefined,
};

function Status() {
  const message = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { viewport } = useRenderContext();
  return <span>{`${message} (${viewport.columns} columns)`}</span>;
}

await run(<Status />).waitUntilExit();
```

## Adapters for external tools

Two adapters let an application keep ownership of an external tool and report its outcome to SyTUI.
They read no credentials, spawn nothing and open no paths.

- `createSytuiExternalEditorAdapter` validates a bounded UTF-8 request, hands it to your callback
  and returns a bounded receipt. SyTUI never starts a shell or editor. The adapter does not release
  the terminal: for an editor that runs in it, call `withTerminal` in your callback.
- `runSytuiTransaction` returns a receipt for commit, rollback or failure. A failed action runs the
  optional rollback, and callback failures surface as redacted `SytuiError` values.

## Styling with Tailwind classes

`className` takes Tailwind v4 utilities on every HTML tag and every component.
The official Tailwind compiler turns the classes into small style programs that
the Rust engine evaluates, so variants resolve in the engine, not in
JavaScript: state (`hover:`, `focus-visible:`, `data-[selected]:`), color scheme
(`dark:`), preferences (`motion-reduce:`), and breakpoints measured in terminal
cells (`sm:`, `md:`). There is no DOM and no browser cascade. A class with no
terminal meaning is dropped with a diagnostic; `strictUtilities: true` (the
`run` option or the config setting) turns it into an error.

```tsx
import { Button, cx, run } from "@synthryn/sytui";

function Card({ busy }: { readonly busy: boolean }) {
  return (
    <div className="flex flex-col gap-1 p-2 bg-muted border border-border sm:flex-row">
      <span className="font-bold text-primary">deploy</span>
      <span className={cx("text-muted-foreground", busy && "underline")}>
        {busy ? "running" : "idle"}
      </span>
      <Button className="data-[hovered]:underline">start</Button>
    </div>
  );
}

await run(<Card busy={false} />).waitUntilExit();
```

Lengths are measured in terminal cells: `1rem` is 2 columns by 1 row (a cell is
8 by 16 px), and `1ch` is one column. Size an overlay or a popup in `rem` and `ch`
when it must line up with text, for example `w-[40ch]` or `h-[10rem]`.

Use `cx` for conditional composition. Colors are semantic tokens (`bg-muted`,
`text-primary`, `border-border`, `text-destructive`) declared by the theme.
Opacity below 100% needs an output route that composites paint; ANSI cell
output cannot blend with the terminal's own background. A style value never fails
a frame: a shadow blur beyond 64 px (`shadow-2xl` at a large cell size) is drawn
with the 64 px cap and reported as a frame warning.

## Themes

The component tokens are shadcn/ui's: `background`, `foreground`, `card`,
`card-foreground`, `popover`, `popover-foreground`, `primary`,
`primary-foreground`, `secondary`, `secondary-foreground`, `muted`,
`muted-foreground`, `accent`, `accent-foreground`, `border`, `input`, `ring`,
`destructive`, `destructive-foreground`, `warning`, `chart-1` to `chart-5` and the
`sidebar` family (`sidebar`, `sidebar-foreground`, `sidebar-primary`,
`sidebar-primary-foreground`, `sidebar-accent`, `sidebar-accent-foreground`,
`sidebar-border`, `sidebar-ring`). SyTUI adds `hover` (the row under the
pointer), `focus` and `focus-foreground` (the fill of a focused control and the text on it),
`ring-foreground` (the default of `focus-foreground`), `success` (added lines,
positive marks), `code-keyword` and `code-number` (keywords, types and tags, and numbers
and constants, in code; a theme that sets `ring` or `warning` and not these gives
code that color) and `scrim` (the layer dimming the page behind a modal; its alpha is the
dimming, default `#000000cc`). `--radius` and one set of motion defaults
(`--default-transition-duration`, `--ease-enter`, `--ease-exit`, `--ease-move`
and the `--motion-*` durations) come with them. A `Sheet` slides with `--motion-dialog-in` and
`--motion-dialog-out`, and stays mounted until the way out has ended, however long
you make it; the other motion variables are for your own classes.
`accent` tints a selected row so its text and
checkbox stay readable. Every token has a dark default without any setup; your
own `@theme` comes after the defaults and wins. `componentThemeCss` returns an
`@theme` block with a dark default for each; pass it, extended with your own
entries, as `tailwind.theme`:

```tsx
import { componentThemeCss, run } from "@synthryn/sytui";

const theme = `${componentThemeCss({ "--color-primary": "#56d6c9" })}
@theme {
  --color-success: #57d88a;
}`;

await run(<span className="text-success">ready</span>, { tailwind: { theme } }).waitUntilExit();
```

The app-wide `theme` option of `run` sets the matching component tokens at the
root (`canvas` is `background`, `text` is `foreground`, and so on), and wins
over the built-in values on light and dark terminals alike. `hover` is mixed from
the theme's `text` and `surface` unless the theme names it.

A `ring` color set anywhere without `ring-foreground` gets black or white text,
whichever reads better on it.

On plain cells a focused button of one row, list row, tab, toggle, field or calendar day is filled.
`focus` is that fill and `focus-foreground` the text on it. They are `ring` and `ring-foreground`
unless the theme names them; a `focus` without `focus-foreground` gets black or white text. Rings,
outlines and the borders of focused three-row fields stay `ring`. A `Sidebar` fills with `sidebar-ring`,
which a theme that names `focus` and not `sidebar-ring` gets from `focus`.

Text the user selects is painted with `selection` and `selection-foreground` as `tailwind.theme` or
the `theme` option of `run` sets them, or as a `ThemeProvider` around the text does. One selection has
one pair, that of the theme it starts in, also where it goes on into text of another theme.

Styles come from class names. A rule in `tailwind.theme` whose selector has none is logged at
start as `sytui.tailwind.rule-never-applies`, with its selector and line.

The built-in components keep their classes whatever the app's theme does to its own.
Under `prefix(tw)` you may write `tw:flex`; unprefixed classes still work, as they
would beside a second stylesheet. After a reset such as `--*: initial` or
`--color-*: initial`, the component tokens and Tailwind's spacing, type, radius and
other scales the components use stay as defaults that your own values override, for
your classes too. Tailwind's palette and container widths (`w-md`, `max-w-lg`) stay
removed after a reset: no component uses them.

### A web stylesheet

`tailwind.theme` and a provider's `theme` also take a shadcn/ui `globals.css` as
written. Custom properties in `:root` apply, those in `.dark` apply while the
dark scheme is in force, and `@theme` mappings are kept. Class rules stay, in their
`@layer`, `@media`, `@supports` and `@container` blocks. `@import` lines and element
rules are skipped, and every skipped declaration is logged as `sytui.theme.skipped`.

```tsx
import { readFileSync } from "node:fs";
import { run } from "@synthryn/sytui";

const theme = readFileSync("globals.css", "utf8");
await run(<span className="bg-popover">menu</span>, { tailwind: { theme } }).waitUntilExit();
```

### Light and dark terminals

SyTUI asks the terminal for its background color at start and again when the terminal reports a
theme change. The built-in component tokens and the `dark:` variant follow the answer. A terminal
that does not answer counts as dark. Tokens declared in your `@theme` keep your values on both. Set
`colorScheme: "dark"` or `"light"` in `sytui.config.ts` to stop following the terminal.

### Scoped themes

`ThemeProvider` accepts `theme` as a custom-property map, `@theme` CSS or a web stylesheet and an
optional `mode="dark" | "light"`. It inherits tokens and mode from the nearest
provider, and theme updates change native scopes without remounting children:

```tsx
import { ThemeProvider, run } from "@synthryn/sytui";

await run(
  <ThemeProvider theme={{ "--color-brand": "#0088ff" }} mode="dark">
    <span className="text-brand dark:underline">Content</span>
  </ThemeProvider>,
  { tailwind: { theme: "@theme { --color-brand: #ffffff; }" } },
).waitUntilExit();
```

Declare custom token names in `tailwind.theme` so the compiler knows the
utilities; providers override their values at runtime. `useThemeScope()`
exposes the stable scope ID and `setTheme(map | null)` for an imperative
override layer; `null` restores the provider's tokens.

A mounted screen restyles live. Changing the `theme` map or `@theme` CSS of a provider, or any
`className` (a class map keyed by state, `cx(...)`), re-resolves the styles in Rust and repaints
only what they touch. The tree is not remounted, so focus, the caret, scroll offsets and a
half-typed input survive. Changing the app-wide `tailwind.theme` passed to `run` needs a restart;
put tokens that change at runtime in a `ThemeProvider`.

### Starting without compiling Tailwind

By default `run` loads and runs the official Tailwind compiler at every start (tens of
milliseconds). An app whose class vocabulary is known at build time can ship the compiled
stylesheet instead:

```tsx
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import {
  compileTailwindSnapshot,
  parseTailwindSnapshot,
  run,
  tailwindSnapshotKey,
} from "@synthryn/sytui";

const options = {};
const classStrings = ["p-4 text-foreground", "bg-muted rounded-md"];

// Build time: the same `tailwind` options as `run`, plus every class string the app draws.
const built = await compileTailwindSnapshot(options, classStrings);
writeFileSync(`snapshots/${built.key}.json`, JSON.stringify(built));

// Start time: load the file named after the current configuration, if there is one.
const file = `snapshots/${tailwindSnapshotKey(options)}.json`;
const snapshot = existsSync(file) ? parseTailwindSnapshot(readFileSync(file, "utf8")) : undefined;
await run(<span className="p-4 text-foreground">ready</span>, {
  tailwind: { ...options, ...(snapshot && { snapshot }) },
}).waitUntilExit();
```

A snapshot is used only when its `key` equals the key of the `tailwind` options and the packaged
Tailwind compiler; a snapshot for another theme or compiler is ignored and the sheet is compiled
live, so a stale file costs time and never correctness. With a snapshot the main thread does not
load Tailwind: the compiler boots on a worker thread in the background. A class that is not in
the snapshot never blocks a frame: the frame draws without it, the worker compiles it, and the
screen repaints with the class when the worker answers (a few tens of milliseconds, longer while
the thread is still booting). In development each such class is logged once as a warning,
`sytui.tailwind.uncompiled-class` with the class name, so the app can add it to the classes it
precompiles (or let `snapshotFile` learn it). The thread starts on the next turn of the event loop,
not before the first frame. The snapshot also
carries the stylesheet's rules as plain data (`tree`), so a start does not parse the CSS; a
snapshot without `tree`, or with one that does not read, parses its CSS instead. It also carries
the classes' style records, encoded ahead (`table`), so a start does not derive them; a table
prepared by another SyTUI release is ignored.
List every class string the first screens draw; tokens that produce no CSS belong in the list too,
because a token the snapshot does not know is treated as new. Where worker threads are
unavailable the snapshot is ignored.

An app that cannot list its classes at build time lets SyTUI keep the snapshot itself:
`tailwind: { theme, snapshotFile: "<cache dir>/tailwind.json" }`. The file is read at start, used
under the same key rule, and rewritten (a second after the first class it did not cover, or at exit)
with every class the run compiled, so the second start skips the compile and a later run that draws
a new screen adds that screen's classes. Only a file this user alone owns and can write, in a
directory only this user can write, is read; it is created with mode `0600`. One file holds one
configuration: a theme change replaces its content. `snapshot`, when also given, is what is read.

`nativeTrustCache` (a `run()` option) names a file where the loader remembers the digests of the
native package files it verified. A file whose identity (device, inode, mode, size, mtime, ctime)
is unchanged since it matched its attested digest is neither read nor hashed again at the next
start, which saves reading the native binary; any file that changed in any way is hashed and verified as
before. The memo is used only when this user alone owns and can write the file and its directory
(it is created with mode `0600`), and a file that fails verification is never remembered. The option
applies to every load of the native binary in the process, including those made before the native
session is created. An app that ships should set this and `tailwind.snapshotFile` to files in the
user's cache folder; together they cut most of the work of a second start. A file that exists but is
refused for its owner or mode is named in the log. Windows has no owner ids or modes to check: there, both this file and the
snapshot file are trusted only inside `%USERPROFILE%\AppData\Local`.

### Container-relative styles

`@container` marks an element as a size container and `@sm:`, `@md:`, `@lg:` ... `@max-sm:` style
the descendants against that element's width, not the terminal's. A sidebar or card therefore
reflows inside whatever pane holds it:

```tsx
<aside className="w-full @container">
  <div className="flex flex-col gap-1 @md:flex-row">
    <span>Ada Lovelace</span>
    <span className="text-muted-foreground">Analytical Engine</span>
  </div>
</aside>
```

A `rem` of the breakpoint is two columns: `@xs` is 40 cells, `@sm` 48, `@md` 56, `@lg` 64, `@xl` 72,
and a bound is inclusive (`@md` applies at 56 cells). The viewport variants `sm:` (80 cells), `md:`
(96), `lg:` (128) still measure the terminal. Name a container with `@container/name` and address it with `@md/name:`.

## Configuration

`defineConfig` types a project config file; `run(app, config)` accepts the same
keys. `run` loads `sytui.config.ts`, `.mts`, `.js` or `.mjs` (first match in that
order) from the nearest `package.json` directory of the entry script; with none,
no config file is loaded, and `process.cwd()` is not a fallback. The file
default-exports one object:

```ts
// sytui.config.ts
import { defineConfig } from "@synthryn/sytui";

export default defineConfig({
  logging: { level: "info", file: "app.jsonl" }, // off | error | warn | info | debug | trace
  profile: { enabled: false, budgetMs: 16, overlayKey: "f12" },
  strictUtilities: true,
  renderer: "auto", // auto | kitty | cell
  text: "pixel", // pixel | terminal (terminal: all text uses the terminal's font, also over Kitty graphics)
  layout: "cells", // cells | pixels (pixels: boxes stand at their CSS pixels where graphics draw the text)
  locale: "de-DE", // BCP 47; components format with it. Default: from LC_ALL, LC_MESSAGES, LANG
  colorDepth: "truecolor", // monochrome | ansi16 | ansi256 | truecolor
  colorScheme: "auto", // auto | dark | light (auto follows the terminal's background)
  frameBudgetMs: 16,
  mouse: "auto", // auto | capture | passthrough
  copyOnSelect: "auto", // auto | true | false
  copyHosts: ["rex", "herdr"], // hosts that copy a selection themselves
  notifications: "auto", // auto | off | bell | osc99 | osc9 | osc777
  bell: true, // whether notify may ring the terminal bell
  hyperlinks: "auto", // auto | true | false
  openLinks: true, // whether a link without a handler opens its address on a press
});
```

Precedence per setting: the `run()` argument, then `SYTUI_LOG`
(`<level>[,file=<path>]`), `SYTUI_PROFILE` (`1`, `0` or a budget in ms),
`SYTUI_RENDERER`, `SYTUI_TEXT`, `SYTUI_LAYOUT`, `SYTUI_COLOR_SCHEME` and `SYTUI_LOCALE`, then the file, then
defaults. `SYTUI_PROFILE` also takes `file=<path>`.
`TERM` and `COLORTERM` are always respected. `NO_COLOR` removes colour and, unless `SYTUI_RENDERER`
is set, selects the cell renderer: pictures and pixel text are not drawn, because the Kitty route
would still paint the authored colours of images and surfaces. Borders stay Unicode (ASCII comes from
`styleEnvironment.ascii`, a `dumb` terminal, or an `LC_ALL`, `LC_CTYPE` or `LANG` that names `C`,
`POSIX` or a character set other than UTF-8), and a configured `colorDepth` with colour, or
`styleEnvironment.noColor: false`, keeps colour.
A `colorDepth` of `"monochrome"` and `styleEnvironment.noColor: true` select the cell renderer the
same way, unless a renderer is chosen with `renderer` or `SYTUI_RENDERER`.

Reduced motion and contrast come from `styleEnvironment.reducedMotion` and
`styleEnvironment.contrast` (`more`, `less` or `no-preference`), then `SYTUI_REDUCED_MOTION`
(`1`, `0`) and `SYTUI_CONTRAST`, then the desktop setting on macOS and GNOME. The desktop is asked
after the first frame, only for a local terminal. Invalid values fail with the key path, for example
`config.profile.budgetMs: expected a positive number`; unknown keys are errors.
TypeScript config files need a TypeScript-capable runtime (Node 22.18+/24 type
stripping with erasable syntax, tsx or bun); otherwise the error names the file
and suggests `sytui.config.mjs`. `run()` returns a handle with the app's `id`
(`RunOptions.id`, or generated; unique among running apps) and `config`, a promise of the merged settings.
Several apps may run in one process; the log setting is process-wide, and the earliest running app's
decides.

Log records are JSON lines in a file, never on the terminal. Without `file=` the file is
`sytui-<pid>.jsonl` in `$XDG_STATE_HOME/sytui` when that is set, else `%LOCALAPPDATA%\sytui\logs` on
Windows, `~/Library/Logs/sytui` on macOS and `~/.local/state/sytui` elsewhere.
Records carry metadata only, never application text. At `info`: `sytui.app.start` (columns, rows,
`TERM`), `sytui.app.exit` (`reason` is `normal`, `error` or the signal, plus frames written) and
`sytui.frame.commit` (per-stage microseconds) and `sytui.terminal.route` each time the drawing
route changes (`graphics` is `kitty` or `cells`, `environment` is `direct`, `ssh`, `multiplexer` and
so on, `temp_file` is what the temporary-file probe found). At `warn`: `sytui.commit.failed` (stage, stable
error code, transaction) and `sytui.native.route-rejected` for a key, pointer or paste that had no
target (`input` names the kind). At `debug`: `sytui.frame.slow` for a frame whose stages add up to more than 33 ms
(transaction and total), `sytui.terminal.probe-refused`, `sytui.commit.superseded` and the same rejection for
terminal replies and resizes.

`SYTUI_IMAGE_COLOR_SPACE=srgb|display-p3` sets the encoding of uploaded images.
Unset, images are sent as sRGB, except in Ghostty on macOS
(`TERM_PROGRAM=ghostty`), which shows image samples as Display P3 while its
cells are sRGB: there they are sent as Display P3 so an image colour matches
the cell beside it. Set `srgb` when Ghostty itself runs with
`window-colorspace = display-p3`. Over SSH the app usually does not see `TERM_PROGRAM`: with
Ghostty on a Mac at the near end, set `SYTUI_IMAGE_COLOR_SPACE=display-p3` on the remote side.

A terminal that stops reading (a sleeping laptop, a stalled SSH link, output paused with Ctrl+S)
pauses the app and never ends it. Frames, probe queries and terminal controls wait while the
terminal stays open and go on where they stopped. Set `SYTUI_WRITE_RETRY_MS=<milliseconds>` to end
the run with an error instead after that long with zero bytes drained; every drained byte renews
the wait. In split-footer mode, scrollback rows and footer heights of which the terminal took nothing
are sent again instead; rows it took in part end the run. A closed terminal or an I/O error ends the run at once. Ctrl+C, SIGTERM and closing the
app still end it within a few seconds while the terminal is stopped.

Half a second after such a terminal took its last byte, your handlers get keys, pastes, mouse events
and resizes again, in order and each once. An app that turned the interrupt key off can therefore
end itself with `exit()` on its own Ctrl+C. Mouse events are matched with the last page that was
written; before the first page they reach nothing. What handlers change is drawn together once the
terminal reads again. On Windows input waits until the terminal reads.

Closing such an app waits half a second for the last frame and drops the rest of it, also
on a link that is slow but still reading. Suspending (SIGTSTP) waits up to 5 seconds for the terminal
to read again. After that the suspend is dropped and the app keeps running; suspend again once the
terminal reads. Resuming (SIGCONT) waits until the terminal reads again or closes. Ctrl+C and SIGTERM
have no effect during either wait.
Restoring modes at exit (mouse, cursor and the alternate screen) waits up to 1500 ms without
progress, or `SYTUI_WRITE_RETRY_MS`, so a terminal that is slow but draining is always restored and
the run ends clean, even after Ctrl+C. Once the terminal has shown it stopped draining, restoring
stays short (the alternate screen waits 250 ms, the other controls do not wait).
Over SSH the colour depth comes from the same evidence as a local run
(`COLORTERM`, then `TERM`: `256color` is 256 colours, a known `TERM` is 16, `dumb` and unknown are none;
`NO_COLOR` wins), for any terminal. A native observation of the remote terminal is trusted once it is
proved; the proof is made once and kept until a resize, a resume from suspend or a different terminal.

## Terminal environment, clipboard and notifications

Three hooks report and use the terminal the app runs in. All three need an app started with `run`.
`detectEnvironment()` is the non-hook accessor: it reads the process environment (or the
`environment` you pass) and, when you pass the app's `capabilities`, its probe evidence.

```tsx
import {
  Button,
  detectEnvironment,
  useClipboard,
  useEnvironment,
  useNotify,
} from "@synthryn/sytui";

export function Status() {
  const environment = useEnvironment();
  const clipboard = useClipboard();
  const notify = useNotify();
  return (
    <Button
      onPress={() => {
        void clipboard.write("copied", { target: "clipboard" });
        void notify({ title: "Build", body: "finished", urgency: "normal" });
      }}
    >
      {environment.terminal.value} {environment.multiplexer.value ?? "no multiplexer"}
    </Button>
  );
}

export const outsideReact = detectEnvironment({ environment: { TERM_PROGRAM: "ghostty" } });
```

### `useEnvironment()`

Returns `{ ssh, mosh, multiplexer, terminal, graphics, keyboardProtocol, superKey, clipboard,
notifications }`. Each field is `{ value, confidence, source }`. `confidence` is one of:

- `observed`: the terminal reported it (a probe reply or live behaviour in the capability ledger);
- `declared`: a variable names exactly this value (`TMUX`, `KITTY_WINDOW_ID`, `SSH_TTY`);
- `inferred`: derived from other evidence (`TERM`, a per-terminal table, the absence of markers, or a
  marker a multiplexer or SSH hop may have carried over from another terminal);
- `unknown`: no evidence; `value` is the safe default.

`source` names the evidence, for example `SSH_TTY`, `TERM=xterm-kitty` or `capability: images`. The
hook returns the same object while nothing detected has changed. It subscribes to the capability
ledger, so evidence that arrives after the first render (a graphics probe answer) re-renders the
component; the app never polls.

Use `value` to choose what to draw, and do not hide or replace content while `confidence` is not
`observed`: an answer can be open again for a moment after a resize or another reply of the
terminal, then `confidence` falls back to `inferred` and `value` stays. An app that waits for the first answer
keeps in state that it came.

### `usePixelLayout()`

`true` where the app runs with `layout: "pixels"` and pixels draw its text, so boxes stand at their
CSS pixels. A border is then one pixel wide and takes no row of its own: use it to leave out a
`translate` or an extra space that only makes up for the cell grid.

### `useCapabilities()`

Returns the live capability inspection (`snapshot`, `pointer`, `get(feature)`, `supports(feature)`,
`subscribe(listener)`). The component re-renders whenever evidence changes (a probe reply, a new route
or epoch, a native session that can now prove images), and the returned object is new for each
change, so a memoized child sees it. `subscribe` is the same signal for code outside React.
The same holds here: `supports("images")` can be `false` for a moment after it was `true`.

| Field               | Values                                                                                                                                 | Rules                                                                                                                                                                                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ssh`               | `boolean`                                                                                                                              | `SSH_TTY` is declared; `SSH_CONNECTION` or `SSH_CLIENT` alone is inferred; no marker is inferred `false`.                                                                                                                                                   |
| `mosh`              | `boolean`                                                                                                                              | Any of `MOSH_CONNECTION`, `MOSH_IP`, `MOSH_PORT`, or, over SSH on Linux and macOS, a `mosh-server` parent process. Mosh drops clipboard and notification sequences.                                                                                         |
| `multiplexer`       | `tmux`, `screen`, `zellij`, `herdr`, `cmux`, `rex`, `null`                                                                             | `TMUX`, `STY`, `ZELLIJ`/`ZELLIJ_SESSION_NAME`, `HERDR_PANE_ID`/`HERDR_WORKSPACE_ID`, `CMUX_SURFACE_ID`/`CMUX_WORKSPACE_ID`, `REX_BLOCK`/`REX_SESSION`/`REX_SERVER`, in that precedence; `TERM`/`TERM_PROGRAM` is the inferred fallback for tmux and screen. |
| `terminal`          | `kitty`, `ghostty`, `wezterm`, `iterm`, `apple`, `alacritty`, `foot`, `vte`, `konsole`, `windows-terminal`, `vscode`, `rex`, `unknown` | `TERM_PROGRAM`, then a terminal's own variables (`KITTY_WINDOW_ID`, `GHOSTTY_RESOURCES_DIR`, `WEZTERM_PANE`, `ITERM_SESSION_ID`, `REX_BLOCK`, ...), then `LC_TERMINAL`, then `TERM`. Declared only when nothing could have carried it over.                 |
| `graphics.route`    | `direct`, `ssh`, `multiplexer`, `mosh`, `tmux-kitty`, `cell-override`                                                                  | The route the native session selects, from the same variables.                                                                                                                                                                                              |
| `graphics.renderer` | `kitty`, `cell`, `unknown`                                                                                                             | Observed from the `images` capability when the session has proof; otherwise the route and the terminal decide.                                                                                                                                              |
| `keyboardProtocol`  | `kitty`, `legacy`, `unknown`                                                                                                           | `observed` as `kitty` once the terminal answers the keyboard query; until then inferred from the terminal, with tmux, screen and Mosh `legacy`.                                                                                                             |
| `superKey`          | `unbound-only`, `unavailable`, `unknown`                                                                                               | `unbound-only`: Super/Cmd chords arrive through the Kitty keyboard protocol except the ones the terminal binds itself. See [Limitations](../limitations.md#super-and-cmd).                                                                                  |
| `clipboard`         | `osc52`, `unavailable`, `unknown`                                                                                                      | The `clipboard` capability when observed; otherwise a per-terminal table.                                                                                                                                                                                   |
| `notifications`     | `osc99`, `osc9`, `osc777`, `none`                                                                                                      | Kitty reads OSC 99; Ghostty, WezTerm, iTerm2 and Rex read OSC 9; foot and Windows Terminal (1.26) read OSC 777; Apple Terminal, VS Code and Mosh have none. Unidentified terminals fall back to OSC 777 (`unknown`).                                        |

### `useClipboard()`

`clipboard.write(text, { target })` writes one OSC 52 sequence after the frames queued before it.
`target` is `"clipboard"` (default) or `"primary"`. The text is at most 1 MiB of UTF-8 and well
formed. Inside tmux a clipboard write runs `tmux -S <socket> load-buffer -w -` (tmux 3.2 or newer,
the socket from `TMUX`, no shell, the text on stdin, killed after two seconds): tmux fills its paste
buffer and sends the OSC 52 to the outer terminal itself, which works with the default
`set-clipboard external` and without `allow-passthrough`. When tmux is older, the command fails, or
the write targets `"primary"`, the sequence is sent plain and again in a DCS passthrough with every
ESC doubled (tmux forwards that only with `allow-passthrough on`); such a write above 786,420 bytes
of text fails, because tmux would drop it. Behind screen it is wrapped in a plain DCS,
one envelope per 512 bytes. The receipt reports
`transport: "osc52" | "osc52-tmux" | "osc52-screen" | "tmux-buffer"` and
`acceptance`: `expected` where the terminal is known to take writes, else `unconfirmed`. Terminals
send no reply, so neither is a confirmation; on `unconfirmed` say the text was sent to the terminal,
not that it was copied.

`copyOnSelect` (`auto`, `true` or `false`) copies the pointer selection when a drag, or a double or triple
click, ends on a selection. A click that selected only the cell under it copies nothing. `auto` skips the hosts in `copyHosts` (default `rex`, `herdr`), which
already copy a selection themselves, as long as text is drawn in cells. Where text is drawn as
pictures those hosts find no words, so `auto` copies there too; `true` and `false` decide outright.
tmux is not one of the hosts: it
passes a drag on to an app that captures the mouse, so the app copies.

### Clipboard reads, pasted files and images

`clipboard.read(options)` asks the terminal for clipboard data of any MIME type with the Kitty
clipboard protocol (OSC 5522), so an image on the clipboard arrives as bytes. The bytes travel
through the terminal, so it works over SSH. It first asks once with the DECRQM query
`CSI ? 5522 $ p` whether the terminal speaks the protocol; a terminal that answers 0 or 4, or does not
answer within `probeTimeoutMs`, gets `SYTUI_CLIPBOARD_UNSUPPORTED` and nothing else is sent. Call it
from a paste event or an explicit action: the terminal may ask the user for permission.

With `localHelper: true`, a terminal without the protocol is not the end: outside SSH and Mosh the
read asks `wl-paste` (Wayland), `xclip` (X11), `pbpaste` (macOS) or PowerShell (Windows), without a
shell and with a time-out, and reports `transport: "local-helper"`. The last two read text only.

`clipboard.receivePaste(text, options)` turns the text of a paste event into files:

- A drag and drop pastes file paths, which terminals quote, backslash-escape or give as `file://`
  URLs. Paths that exist on the machine the app runs on come back as `{ kind: "path", path, mime,
  local: true }` and nothing is sent to the terminal. A folder's `mime` is `inode/directory`.
- Paths that do not exist here (a drop on another machine over SSH) and an empty paste (many terminals
  paste nothing for an image) ask the clipboard. The result is `{ kind: "bytes", mime, bytes }` items
  with `source: "clipboard"`. When the terminal cannot deliver them the paths come back with
  `local: false` and `source: "paths"`.
- Any other text is `source: "text"` with no files and never reaches the terminal.

`parsePastedPaths(text, limit, exists)` is the path parser alone. It returns the absolute paths the
text consists of: POSIX, drive-letter and UNC paths and `file://` URLs, separated by whitespace,
quoted or backslash-escaped. It returns `[]` when any word is something else, or there are more than
`limit` paths (32). A word that starts with `/` counts as a path whether or not it exists, so a
pasted `/help` comes back as one. Pass `exists` (`receivePaste` checks the local disk) to also read
one unquoted path with spaces per line.

```tsx
import { useClipboard } from "@synthryn/sytui";

export function Attach(props: { readonly onFile: (name: string, bytes: Uint8Array) => void }) {
  const clipboard = useClipboard();
  return (
    <div
      tabIndex={0}
      onPaste={(event) => {
        void clipboard
          .receivePaste(event.text, { maxBytes: 4 * 1024 * 1024, mimeTypes: ["image/png"] })
          .then((receipt) => {
            if (!receipt.ok) return;
            for (const file of receipt.files) {
              if (file.kind === "bytes") props.onFile(file.mime, file.bytes);
            }
          });
      }}
    >
      Paste a file or an image here
    </div>
  );
}
```

A focused element receives the paste through `onPaste`. A focused `input` or `textarea` then inserts
it as text unless the handler calls `event.preventDefault()`.

Options of `read` and `receivePaste`:

| Option             | Default                                         | Meaning                                                                   |
| ------------------ | ----------------------------------------------- | ------------------------------------------------------------------------- |
| `mimeTypes`        | PNG, JPEG, WebP, GIF images and `text/uri-list` | The types to ask for.                                                     |
| `appName`          | the window title, else `Terminal app`           | The name the terminal shows when it asks for permission.                  |
| `maxBytes`         | 8 MiB                                           | Most decoded bytes across all items; more is `SYTUI_CLIPBOARD_TOO_LARGE`. |
| `maxItems`         | 16                                              | Most items; more is `SYTUI_CLIPBOARD_TOO_LARGE`.                          |
| `timeoutMs`        | 15000                                           | Wait for the terminal, including the time it asks the user.               |
| `probeTimeoutMs`   | 750                                             | Wait for the terminal to say it speaks the protocol.                      |
| `consent`          | none                                            | Called before anything is sent; `false` is `SYTUI_CLIPBOARD_DENIED`.      |
| `localHelper`      | `false`                                         | Read with a program of this machine where the terminal offers no read.    |
| `target`           | `clipboard`                                     | `primary` reads the primary selection.                                    |
| `maxFiles` (paste) | 32                                              | Most paths taken from one paste.                                          |

A refused read is `SYTUI_CLIPBOARD_DENIED` (the terminal sent `EPERM`), a busy terminal
`SYTUI_CLIPBOARD_BUSY`, and a clipboard without the requested types `SYTUI_CLIPBOARD_EMPTY`. Data
past a limit is dropped and the rest of that reply is ignored. Behind tmux and screen the request is
wrapped like an OSC 52 write; tmux returns the reply to the pane only when the terminal and tmux
support the protocol, otherwise the probe times out and paths are the fallback. Mosh drops the
sequences, so reads report unsupported there.

What terminals deliver, for choosing a route:

| Source                           | What the app gets                                                                                                           |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Drag and drop of a file          | A bracketed paste of the path (quoted, escaped or `file://`); the path is on the machine of the terminal, not the SSH host. |
| Image copied to the clipboard    | Nothing or an empty paste in most terminals; Kitty answers an OSC 5522 read with the bytes.                                 |
| OSC 52 read                      | Text only, and most terminals disable it; SyTUI does not use it.                                                            |
| iTerm2 and WezTerm file transfer | Proprietary sequences (OSC 1337 `File`, `ReceiveFile`) that are not read; drops arrive as paths.                            |

### Hyperlinks (OSC 8)

Elements with an `href` (including Markdown links) are written as OSC 8 hyperlinks when the output
profile has `osc8` and the capability snapshot reports `osc-8` as observed. `run()` supplies both from
the `hyperlinks` setting: `auto` turns them on for terminals known to open them (Alacritty, Kitty,
Ghostty, WezTerm, iTerm2, VTE 0.50 or newer by `VTE_VERSION`, foot, Windows Terminal, Konsole), over SSH
because the sequence travels in the byte stream, inside Zellij, and inside tmux 3.4 or newer (by
`TERM_PROGRAM_VERSION`). GNU screen, Mosh and unknown terminals stay off, so they never receive the
sequence. `hyperlinks: true` or `false` forces them on or off. A caller that passes
`advanced.environment.capabilities` with its own `osc8` keeps it.

### `useNotify()`

`notify({ title, body, urgency })` writes one desktop-notification sequence and resolves to
`{ emitted: true, route, wrap, bell, acceptance: "unconfirmed" }` or `{ emitted: false, reason, message }`
with `reason` one of `disabled`, `unsupported`, `invalid`, `unavailable`, `failed`, `focused`, `rate-limited`. `emitted`
means the sequence reached the terminal, not that it was shown. The route follows
`environment.notifications` unless the `notifications` setting (or the `route` option of one call)
forces `bell`, `osc99`, `osc9` or `osc777`, or turns notifications `off`:

| Route    | Bytes                                                                                            | Urgency             |
| -------- | ------------------------------------------------------------------------------------------------ | ------------------- |
| `osc99`  | `ESC ] 99 ; i=<id>:d=0:u=<n> ; <title> ESC \` then `ESC ] 99 ; i=<id>:d=1:p=body ; <body> ESC \` | `u=0`, `u=1`, `u=2` |
| `osc9`   | `ESC ] 9 ; <title>: <body> BEL` (a space before a leading digit)                                 | not carried         |
| `osc777` | `ESC ] 777 ; notify ; <title> ; <body> BEL` (a `;` in the title becomes `,`)                     | not carried         |
| `bell`   | `BEL`                                                                                            | not carried         |

While the person is at this window nothing is sent (`focused`) unless `always` is set: the terminal
reports the focus, or, where no report has come, a key or click arrived in the last ten seconds. The
Kitty form also says to show it only when the window has no focus.

A Kitty title or body over 2,048 bytes is split into several chunks, `appName` is sent as its
application name, and inside screen the text is sent as base64 and the chunks end with BEL.

The bell rings where the terminal has no notification sequence, and beside one that may not arrive:
in tmux, which drops it unless `allow-passthrough` is on, in Windows Terminal, which shows one
from 1.26 on with its setting enabled, and where OSC 777 is only the fallback (Alacritty, mlterm,
Rio, VTE terminals, Warp, xterm, Zed and unrecognised ones), which a terminal may ignore. It rings at most once a second. The `bell` setting, or `bell`
on one call, turns it off.

The title is at most 256 characters and the body 4096; control characters become spaces and invisible
ones such as bidi overrides are removed, so text cannot reorder itself or end the sequence early. Under GNU screen, titles and notification text are printable ASCII
(`?` for the rest; Kitty notifications keep theirs as base64), because screen would read some characters as
escape codes. Native OS delivery stays in the application.

### `useTerminalTitle()`

`terminalTitle(title)` sets the terminal window or tab title with `ESC ] 2 ; <title> BEL` and
resolves to `{ set: true }` or `{ set: false, reason, message }` with `reason` one of `invalid`,
`unavailable`, `failed`. `set` means the sequence reached the terminal, not that the title changed.
Control and invisible characters are removed; a title over 256 characters is refused as `invalid`. The first
title also saves the person's own on the terminal's title stack (`ESC [ 22 ; 2 t`);
`terminalTitle(null)` restores it, and so does closing the app or ending the process: an empty title
(for WezTerm, `wezterm`) for terminals without a title stack, then `ESC [ 23 ; 2 t`. A title you set
by hand in such a terminal is lost. The sequence is
never wrapped for tmux or screen, which read it as the pane title.

### `useTerminalProgress()`

`progress({ value, max, state })` shows progress on the terminal's tab or taskbar (`OSC 9 ; 4`) and
`progress(null)` removes it, as does closing the app. Without `value` it is indeterminate; `max` is 1
by default; `state` is `"normal"`, `"paused"` or `"error"`. It resolves to `{ set: true }` or
`{ set: false, reason, message }` with `reason` one of `invalid`, `unavailable`, `failed`,
`unsupported`. Only terminals known to draw it get the sequence (Ghostty, Windows Terminal, iTerm2 3.6
and newer, and Kitty 0.47 and newer once it has named its version), because others show a
notification instead.

### `useApp().writeSequence(sequence)`

`writeSequence` (also on the app) sends the app's own OSC strings, such as progress (`OSC 9;4`) or
program status (`OSC 7501`), in order with frames. It resolves to `{ written: true }` or
`{ written: false, reason, message }` with `reason` one of `invalid`, `unavailable`, `failed`.

- It takes one or more complete OSC strings, each ended by BEL or ST, bare or in tmux passthrough.
  Anything else, such as CSI, plain text or an unfinished string, is `invalid` and writes nothing.
  So is more than 2 MiB.
- The bytes go out as given. Wrap them for tmux and check that the terminal supports them yourself.
  Under GNU screen every character outside printable ASCII, other than the string ends, is sent as
  `?`, because screen would read some of them as escape codes.
- During `withTerminal` the bytes wait until the terminal is back. After the app closes it is
  `unavailable`.

### `useProgramStatusSupport()`

`programStatusSupport()` resolves to `true` when the terminal keeps the status programs report with
`OSC 7501`, such as working or done, and `false` when it does not answer within 750 ms or cannot be
asked. The first call writes `ESC ] 7501 ; ? ESC \`; later calls share the answer, and one that
arrives late makes the next call `true`. tmux is asked directly, without passthrough, so send it
status records unwrapped as well. GNU screen and Mosh are never asked.

### `useTerminalColors()`

`terminalColors()` asks the terminal for its own colours, to build a theme from them. It resolves to
`{ foreground, background, palette }`, each colour as `#rrggbb`: `palette` holds entries 0 to 15 and
is `null` unless all sixteen were answered, and either default colour is `null` when unanswered. It
resolves as soon as everything is answered, else after 750 ms with what arrived, and to `null` when
nothing was answered. Every call asks again (calls made while one is out share it). One write asks
`OSC 10`, `OSC 11` and `OSC 4`, led by one more `OSC 4` entry from 16 to 255 that marks where its
answers start, so late palette answers to an earlier call are not mixed in. tmux is asked directly
and answers for its pane; GNU screen and Mosh are never asked.

```tsx
import { useEffect, useState, type ReactNode } from "react";
import { ThemeProvider, useEnvironment, useTerminalColors } from "@synthryn/sytui";

export function TerminalTheme({ children }: { readonly children: ReactNode }) {
  const terminalColors = useTerminalColors();
  const scheme = useEnvironment().evidence.replies?.colorScheme;
  const [theme, setTheme] = useState<Record<string, string>>({});
  useEffect(() => {
    let stale = false;
    void terminalColors().then((colors) => {
      if (stale || colors === null) return;
      const { foreground, background, palette } = colors;
      setTheme({
        ...(foreground && { "--color-foreground": foreground }),
        ...(background && { "--color-background": background }),
        ...(palette && { "--color-accent": palette[4] ?? "" }),
      });
    });
    return () => {
      stale = true;
    };
  }, [terminalColors, scheme]);
  return <ThemeProvider theme={theme}>{children}</ThemeProvider>;
}
```

`scheme` changes only when a terminal that reports it switches between dark and light; a switch
between two themes of the same kind is picked up by the next call.

## Limits

A frame is bounded, so one screen cannot grow without end. These are the bounds an app is most
likely to meet:

| What                          | Bound                 |
| ----------------------------- | --------------------- |
| Text of one `span` element    | 65,536 bytes of UTF-8 |
| All text painted in one frame | 262,144 bytes         |
| Width or height of one box    | 32,768 cells          |
| Text held by one `Input`      | 16,384 bytes of UTF-8 |
| Accessibility nodes           | 4,096                 |
| Elements mounted in one app   | 65,536                |
| Text mounted in one app       | 4 MiB of UTF-8        |
| Markdown guide shown whole    | about 9,300 lines     |

A `span` whose text is over its limit draws a notice naming the limit instead, and the notice is
logged; the rest of the screen draws.

Content past the element or text limit of the app is a render error: the nearest error boundary shows
its fallback and the rest of the app goes on. `Markdown` shows the beginning of a text that is too long
instead, with a line that says how many lines are shown. The figure is for a guide with headings,
lists, tables, links and code; [Hard limits](../performance.md#hard-limits) has other documents.

Past 4,096 accessibility nodes the app keeps running: the nodes after the limit are left out of what
assistive output reads (the focused element always stays in), and a warning is printed once.

An `Input` keeps the beginning of a paste that is larger than it can hold or than its `maxLength`. It
never cuts silently: `onInputCut` receives `droppedBytes` and `limitBytes`, and a notice is shown unless
the handler calls `preventDefault()`. Typing at `maxLength` calls `onInputCut` too but shows nothing.
One paste holds at most 4 MiB; a longer one is dropped whole and reported the same way. While it is
held, a paste takes up to 4 MiB in the parser (12 MiB if its bytes are not UTF-8).

A [password field](#password-fields) takes nothing of a paste that is too large, and reports it the same
way; the notice does not say how long the paste was. It draws at most 5,461 bullets, the part around
the caret when the value is longer.

`onPaste` on an input receives the whole text before it is inserted; `preventDefault()` takes the
paste over. Pasted text is normalised: CR and CRLF become LF, control characters other than tab and
LF are removed, and a single-line input turns line breaks into spaces. `rawPaste` turns this off for
one field. Text the engine
measures is laid out no wider than the box bound. A frame that passes the other bounds is refused
and the app ends with an error naming the bound, so show long content through `Virtualizer` or a
window of it, not as one element. A conversation of any length, with items of
different heights that grow while they stream, is a `VirtualFeed`.

## VirtualFeed

`VirtualFeed` is a scroll view of items with different heights, such as a conversation: only the items
near the viewport are mounted, and it follows the newest item while you are at the end.

| Prop                                   | Default  | What it does                                                           |
| -------------------------------------- | -------- | ---------------------------------------------------------------------- |
| `items`, `getKey`, `renderItem`        | required | The whole list, oldest first; a stable key; one item's element.        |
| `followTail`                           | `true`   | Keep following the end while the viewport is at it.                    |
| `initialPosition`                      | `"tail"` | Open at the newest item (`"tail"`) or the oldest (`"head"`).           |
| `overscan`                             | 1        | Pages kept mounted above and below the viewport.                       |
| `estimatedItemHeight`, `initialItems`  | 4, 24    | Rows assumed, and items mounted (one or more), before layout is known. |
| `onStartReached`                       |          | Near the oldest item: load an older page and prepend it.               |
| `onTailChange`, `onLeaveTail`          |          | The viewport reached or left the end.                                  |
| `onVisibleRangeChange`                 |          | The items in view changed.                                             |
| `className`, `id`, `aria-label`, `ref` |          | The ref has `jumpToTail`, `scrollToIndex`, `scrollBy` and `isAtTail`.  |

`jumpToTail()` goes to the end and keeps it in view while the newest items are still getting their
heights; any other scroll, or a press on the feed, ends that at once. With `followTail={false}` it
stays with the item that was newest until that has not grown for one second, for three seconds at
most, and does not go on to later ones.

```tsx
import { VirtualFeed } from "@synthryn/sytui";

interface Message {
  readonly id: string;
  readonly text: string;
}

export const Chat = ({ messages }: { readonly messages: readonly Message[] }) => (
  <VirtualFeed
    aria-label="conversation"
    className="h-full"
    items={messages}
    getKey={(message) => message.id}
    renderItem={(message) => <p>{message.text}</p>}
  />
);
```

## Testing

`render(element, { columns, rows, tailwind, strictUtilities })` from
`@synthryn/sytui/testing` mounts the tree on a real native session behind scripted
terminal streams and resolves once the first frame is settled. It returns
`user`, `screen`, `rerender`, `unmount`, `frame()` and the screen queries, over the live
frame and accessibility snapshot: `getBy*`, `queryBy*`, `findBy*`, `getAllBy*`,
`queryAllBy*` and `findAllBy*` for `Text`, `Role` and `TestId` (`data-testid`), `focused()` for the node with
keyboard focus, and `cellAt(column, row)` for a cell's text, colours and attributes. A
match carries `bounds`, the cells it covers; a `TestId` match also carries `rect` and
`contentRect`, its boxes as laid out, also where it is scrolled out of view, and `pixelRect`, the
border box in device pixels under `layout: "pixels"` (null in cells). `findBy*` and `waitFor(callback,
{ timeout, interval })` wait in real time (1000 ms by default), so they also see what a
timer or I/O brings.

`user` offers `press`, `type`, `keyboard("{Shift+Enter}")`, `paste`, `pointer`, `hover`,
`dblClick`, `tripleClick`, `scroll`, `feed` (raw input bytes), `advanceTime` and
`resize`; each resolves once the frame has settled. `advanceTime(ms)` moves the motion
clock and runs the component timers (hover delays, exit transitions, type-ahead) that
fall due within that time. `type` refuses key names and
`keyboard` refuses a bare key name, so neither is written out as text by mistake.
`pointer({ target, action, button })` takes `button: "primary"` (the default),
`"middle"` or `"secondary"`, so `button: "secondary"` simulates a right-click.
`action: "drag"` with `to` drags, `clickCount` double- or triple-clicks and `modifiers`
holds keys, and `action: "tap"` taps. `render` also takes `keymap`, `keymapOptions`, `theme`,
`styleEnvironment` (`colorDepth: "truecolor"` for exact colours), `scrollFeel`, `onError`, and
`screenMode: "split-footer"` with `footerHeight` and `footerMaxHeight` (read `view.scrollback()` and
`view.footerRows()`). `view.ansi()` and `view.html()` give the frame with its colours.
`renderer: "kitty"` makes the app answer as on the pixel route while the frames stay text: `pixel:`
applies and `cell:` does not, `useEnvironment().graphics.renderer` says `kitty` and components draw
as they do there. No pictures are drawn and `translate` moves nothing;
[`testing/pixels`](#pictures-and-pixels) captures those.
`expectUsable(view)` tabs through the view and fails on a control without a name, one that shows no
focus or cannot be reached, and similar faults. `npx sytui test` runs `*.test.ts(x)` files; see
[testing in CI](testing-ci.md). As under `run()`, a frame is published before its layout
callbacks run. An app left mounted by a failed test does not keep the process alive, but
`unmount()` it in a `finally` block.

```tsx
import assert from "node:assert/strict";
import { Switch } from "@synthryn/sytui";
import { render } from "@synthryn/sytui/testing";

const view = await render(
  <Switch>
    <span>notifications</span>
  </Switch>,
  { columns: 30, rows: 4 },
);
try {
  const toggle = view.getByRole("switch");
  await view.user.press(toggle);
  assert.ok(view.queryByRole("switch", { checked: true }));
} finally {
  await view.unmount();
}
```

### Pictures and pixels

`render` draws cells. `@synthryn/sytui/testing/pixels` shows what Kitty graphics draws: `capture`
runs an app module in a private pseudo-terminal that answers like Kitty, so the app takes the same
route as on a real one. It needs the optional package `node-pty` and runs on Linux and macOS. The
module exports the component to draw as `App`; give a `.tsx` module
`nodeArguments: ["--import", "tsx"]`.

```ts
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { capture, diffPixels, pixelGolden } from "@synthryn/sytui/testing/pixels";

const session = await capture(new URL("./app.tsx", import.meta.url), {
  columns: 60,
  rows: 12,
  cell: { width: 10, height: 20 },
  nodeArguments: ["--import", "tsx"],
});
try {
  await session.input("\r");
  const saved = JSON.parse(await readFile("app.golden.json", "utf8"));
  assert.deepEqual(diffPixels(pixelGolden(session.screen()), saved), []);
  await writeFile("app.svg", session.renderToSvg());
} finally {
  await session.close();
}
```

`input` takes the bytes a terminal sends and `resize` changes its size. Both, like `settled()`,
resolve once the screen shows its final frame: the app has handled the input, pictures are proven,
the whole screen is painted and no image upload is outstanding. Nothing waits a fixed time, so an
animation that never ends keeps them waiting. F12 is reserved: `capture` marks the end of each input
with it. `screen()` returns the cells and the placed images with their RGBA pixels.

`pixelGolden` turns a screen into JSON to keep beside the test, and `diffPixels` lists every cell
that differs from it, with no tolerance: `"cell"` for its character, colours or attributes,
`"pixels"` for what is drawn there as graphics. `renderToSvg()` is a picture of the screen: images
are exact, and text left in cells uses the viewer's monospace font. Fonts, cell size and SyTUI's
version all change pixels, so compare goldens made with the same ones.

A recorder that drives a real terminal can wait for the first final frame: with
`SYTUI_SETTLED_FD=3` the app writes the line `settled` to that descriptor, for example
`node app.js 3>settled.log`.

## Starter generator

The `@synthryn/sytui/starter` subpath exposes `generateSytuiStarter` and its alias
`createSytuiStarter`. Both write a fixed, strict project file set to a new or
empty directory (a folder that holds only `.git` counts as empty) and return the generated file list. They never install
packages, overwrite existing files or publish anything:

```ts
import { generateSytuiStarter } from "@synthryn/sytui/starter";

generateSytuiStarter({ directory: "./my-terminal-app" });
```

`template: "chat"`, `"logs"` or `"settings"` writes that example app and its test in place of the
tabbed one.

The generated `src/app.tsx` is one React component built from `@synthryn/sytui`:
overview/activity `Tabs`, a `TextField` and
`Button`s, and responsive split cards laid out with Tailwind classes; `main.tsx`
passes the element and the `componentThemeCss` theme of `src/theme.ts` to `run`. The generated test uses `render` and
`user` from `@synthryn/sytui/testing` and exercises role/name queries, keyboard and
pointer routes, and 120x24/80x24/40x18/20x18 resizes. A `sytui.config.ts`
documents the project settings (see Configuration). The project also gets `.oxlintrc.json` with the
SyTUI lint rules, `AGENTS.md`, `CLAUDE.md`, the agent skill in `.claude/skills/sytui/`, and `dev`,
`lint` and `check` scripts. See [getting started](../getting-started.md) to install SyTUI.

## Command line and lint

| Command                                                               | What it does                                       |
| --------------------------------------------------------------------- | -------------------------------------------------- |
| `sytui starter <directory> [--name <name>] [--template <template>]`   | Writes the starter project.                        |
| `sytui dev <entry> [--watch <path>]... [--inspect[=<port>]] [-- ...]` | Runs an app and reloads it on changes.             |
| `sytui test [<file>...] [-- <node --test options>]`                   | Bundles and runs test files.                       |
| `sytui editor-css [--theme <file.css>]`                               | Prints a stylesheet for Tailwind class completion. |
| `sytui --help`, `sytui --version`                                     | Usage and version.                                 |

`@synthryn/sytui/lint` is a plugin for oxlint (`jsPlugins`) and ESLint (`configs.recommended`). It
reports classes a terminal cannot honour and component mistakes; an app with its own `@theme`
default-exports `createPlugin({ theme })` from a plugin file of its own.

## Advanced options

The root facade also exports render option types,
terminal output resource profiles, terminal environment hints, action handlers
and typed SyTUI errors, for embedding and integration work.

### Custom surfaces and untrusted code

Custom surfaces are first-party code: the application supplies the render function and runs it in its
own process, so SyTUI validates what it returns (bounds, cell counts, text) but does not sandbox it.
Do not run untrusted code in a surface, and do not expect SyTUI to defend against code that
tampers with JavaScript built-ins.

### Route and rendering knobs

SyTUI chooses between the Kitty (pixel) route and the cell route by itself, from what the terminal
answers, and a web-style app never needs to pick one. These settings override that choice or turn
on diagnostics; keep them out of application code unless you are debugging a terminal.

| Knob                       | Where                                                | What it does                                                                                                                                                                                                                                                                                                                            |
| -------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `renderer`                 | `run()` option, `sytui.config.ts`                    | `"auto"` (default), `"kitty"` or `"cell"` forces a route.                                                                                                                                                                                                                                                                               |
| `SYTUI_RENDERER`           | environment                                          | The same choice as `renderer`, below the `run()` argument and above the config file.                                                                                                                                                                                                                                                    |
| `SYTUI_TEXT`               | environment                                          | `pixel` or `terminal`: the same choice as `text`, below the `run()` argument and above the config file.                                                                                                                                                                                                                                 |
| `SYTUI_LAYOUT`             | environment                                          | `cells` or `pixels`: the same choice as `layout`, below the `run()` argument and above the config file.                                                                                                                                                                                                                                 |
| `SYTUI_GRAPHICS=kitty`     | environment                                          | Declares that the terminal behind tmux, or a Rex before 1.0.1, shows Kitty graphics; see [tmux](../getting-started.md#tmux) for `allow-passthrough all` and the `terminal-features` line it needs.                                                                                                                                      |
| `cellFallback`             | prop on `Image`, `Chart` and `Canvas`                | Text the cell route draws instead of pixels. Only an override: leave it out and the engine draws the cell form itself.                                                                                                                                                                                                                  |
| `profile`, `SYTUI_PROFILE` | `sytui.config.ts`, environment                       | The per-frame profiler (`enabled`, `budgetMs`, `overlayKey`); it measures frames and does not change a route.                                                                                                                                                                                                                           |
| `strictUtilities`          | `run()` option, `sytui.config.ts`, `render`          | Turns a Tailwind class the engine drops (with a warning) into an error; see [Limitations](../limitations.md).                                                                                                                                                                                                                           |
| `scrollFeel`               | `@synthryn/sytui/testing` `render` and `run` options | `notchRows` (rows of a lone wheel notch, default 3; reports at least 32 ms apart are separate notches, up to three reports within 2 ms are one notch, a denser stream moves one row a report, and 1 turns this off) and `animate` (glide on page, end and focus jumps); tests set `{ notchRows: 1, animate: false }` for exact offsets. |

Every environment variable is listed in the [environment reference](../reference/environment.md).

`SytuiResourceProfile` contains the terminal budgets enforced by this facade:
`outputBytes`, `terminalOperations` and `writeBoundaries`. Runtime, extension
and persistence budgets are owned by their respective host boundaries and are
not accepted as high-level terminal options.

## Inline mode

`advanced.screenMode: "split-footer"` runs the app as a footer at the bottom of the terminal, under the terminal's own scrollback.

- `advanced.footerHeight`: a row count, or `"auto"` to follow the height of the content. `advanced.footerMaxHeight` caps an auto footer (default: the terminal height). A border takes a row at the top and one at the bottom, so a bordered root needs at least three rows; in one row only its border shows.
- `<Scrollback items={items}>{(item, index) => node}</Scrollback>` writes each finished item above the footer once, in order, at the full terminal width; it then leaves the live tree. `items` is append-only: changing or removing an item that was already written has no effect. Outside split-footer the items render in normal flow. To move a finished reply out of the footer, add it to `items` in the same state update that removes it from the footer: both are drawn at once, and the reply stays on the screen.
- `useApp().clearScrollback()` clears the screen and scrollback and repaints the footer. It rejects outside split-footer.
- Resizing preserves the scrollback already written. With `advanced.resizeScrollback: "rebuild"`, each width change writes the most recent `<Scrollback>` items again, laid out at the new width, then repaints the footer. Items that are all still on screen are replaced where they stand. Otherwise the screen and scrollback are cleared first, and what stood in the terminal before the app started goes with them. `advanced.resizeScrollbackLimit` caps the items kept and replayed (default 500); older items stay cleared. A height-only change never rebuilds, and `clearScrollback()` drops the kept items.
- An item written in the moment the window changes its width can lose rows, because the terminal may read it after it has wrapped the footer. It is rare, and more likely where the footer is drawn from cells and in tmux, which reports a change up to a quarter of a second late. A change of the height alone keeps the items; rows of the old footer can then stay between them. In a terminal SyTUI does not know, rows of the old footer can stay on screen after the window gets narrower.
- Items take the background of the page: the root's, or that of your app's outermost element where it is as wide as the terminal. A filled row inside it does not colour them.
- A clean exit leaves the footer on screen; `advanced.exitFooter: "clear"` erases it. The one that stays is drawn from cells, also where the running app shows pictures: they leave with the app, so its text takes the terminal's font and its corners are square.
- `advanced.footerAnchor: "cursor"` starts the footer under the shell prompt instead of at the bottom. In WezTerm, narrowing the window before the footer is drawn, at start or right after `fg`, can then erase the last line above it.
- On a Kitty-graphics terminal the footer takes the same pixel route as full-screen mode (rounded fills, rings, half-row lifts). Its images sit at the footer rows and are removed before the footer resizes, rows are written above it or scrollback is cleared, so none reaches scrollback. Cells-only terminals draw the footer from cells.
