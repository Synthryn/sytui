# Markdown, code and diffs

`Markdown` draws CommonMark and GFM as SyTUI elements. `CodeBlock` draws source code with
syntax highlighting, and `DiffView` draws diffs. All ask the native engine for the heavy part, the Markdown parser and the
language grammars, and map the result to HTML-vocabulary elements styled with Tailwind classes.
Every class, marker, label and default is configuration, so an app re-skins them without
touching a component.

<!-- docs-example: skip -->

```tsx
import { Markdown } from "@synthryn/sytui";

<Markdown source={answer} streaming={!done} onOpenLink={openInBrowser} />;
```

## What is parsed

The native parser (`pulldown-cmark`) reads CommonMark and the GFM extensions: tables, task
lists, strikethrough and block-quote alerts (`> [!NOTE]`). A bare `https://` or `www.`
address in running text becomes a link, with the trailing punctuation GFM leaves outside it.
Raw HTML never becomes markup: an inline tag is literal text and an HTML block is a code block
of language `html`.

Footnotes stand at the end under a rule, in the order the text first refers to them, wherever the
source defines them. One that nothing refers to is not drawn.

| Markdown         | Element                                     | Class map keys                                                                                                                        |
| ---------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Heading          | `h1` to `h6`                                | `heading1` to `heading6`                                                                                                              |
| Paragraph        | `p`                                         | `paragraph`                                                                                                                           |
| Emphasis, strong | `em`, `strong`, `s`                         | `emphasis`, `strong`, `strikethrough`                                                                                                 |
| Inline code      | code chip (mono text, one cell of padding)  | `inlineCode`                                                                                                                          |
| Link, image      | `a` (or text when the address is refused)   | `link`, `image`                                                                                                                       |
| Block quote      | `div`, with a title line for an alert       | `blockQuote`, `alertTitle`, `alertNote` ... `alertCaution`                                                                            |
| List             | `ul` or `ol` of `li`, one marker column     | `list`, `orderedList`, `item`, `itemMarker`, `itemBody`                                                                               |
| Table            | `table`, `thead`, `tbody`, `tr`, `th`, `td` | `table`, `tableHead`, `tableBody`, `tableRow`, `tableHeaderCell`, `tableCell`, `alignStart`, `alignLeft`, `alignCenter`, `alignRight` |
| Thematic break   | `hr`                                        | `thematicBreak`                                                                                                                       |
| Fenced code      | `CodeBlock`                                 | `codeBlock`                                                                                                                           |

Pass `classes` to replace any of them, `markers` for the bullets, ordered suffix and task
boxes, and `imageLabel` and `alertTitle` for the generated text. The defaults live in
`MARKDOWN_CLASSES` and `MARKDOWN_DEFAULTS`, and use only the theme tokens (`text-foreground`,
`bg-muted`, `text-ring`, ...), so one `@theme` re-skins every document.

## Streaming

With `streaming`, text appended to `source` parses only the trailing open blocks, and the
result is the same as parsing the whole text at once. A block that did not change keeps its
parsed form and its elements. A last line that is only a pipe, a number or a list marker is
held back until what it becomes is known. A source with a link definition is parsed whole on
every update, and so is an edit inside the closed text. A code block whose code only grew is
highlighted again from its last line.

The engine lays out every mounted node on every frame, so frame cost grows with what is
mounted. A view over a very long answer mounts only the blocks it shows with `range`, and
learns the block count from `onBlockCount`.

## Links and copying

A link is an `a` element with `href`, so it takes focus and Enter or a click calls
`onOpenLink(uri)`. Only `http`, `https`, `mailto` and `file` addresses pass the terminal-safe
link policy (no control characters or whitespace); any other scheme is drawn as plain text, with the address after the label.

An app that handles its own addresses lists the schemes in `appLinkSchemes`
(`appLinkSchemes={["app-address"]}`, names without the colon). A link to one is focusable,
pressable and calls `onOpenLink(uri)` like any other, but it is never written to the terminal as
an OSC 8 hyperlink, so no terminal tries to open it. Schemes that are malformed or already in the
list above are ignored; `http` links keep both the OSC 8 hyperlink and `onOpenLink`.

The engine also writes the address into the terminal as an OSC 8 hyperlink around the label, so
a terminal that opens links on its own opens it with a click. That needs the label to be
terminal text: where it is drawn as pixels (the Kitty graphics route) the terminal has nothing
to attach the link to.

Links in text written by others (a chat, a model's answer) open on a press like any other. Pass
`openLinks: false` to `run()` to turn this off, or handle them with `onOpenLink`.

Without a handler of their own, a `Markdown` link (no `onOpenLink`), an `<a href>` (no `onClick`)
and a `Link` (no `onPress`) open an `http`, `https` or `mailto` address on Enter or a click, with
the desktop's opener (`open`, `xdg-open` or `rundll32`). Nothing is opened over SSH, by an
app on streams of its own, or when the program's standard output is not a terminal (a test run, a server). Any element with an `href` property
links the text beneath it. The link is written only when the output profile sets `osc8` and the
capability snapshot reports `osc-8` as observed; terminals without OSC 8 never receive the
sequence. `run()` sets both for terminals known to support it; the `hyperlinks` setting
(`auto`, `true`, `false`) forces them on or off (see the API guide). A link is closed at the
end of its run, line and frame, so it never stays open across a frame.

A focused document copies on `copyKey` (`y` by default, so Ctrl+C stays the application's
interrupt): `copyAs="source"` writes the Markdown source and `"rendered"` the text as drawn,
with list markers and tab-separated table rows. Pointer selection copies the rendered text
the app's `textSelection` controller sees.

## CodeBlock

<!-- docs-example: skip -->

```tsx
<CodeBlock language="ts" code={source} lineNumbers highlightLines={[3, [7, 9]]} />
```

The engine highlights more than two hundred languages through TextMate grammars (`syntect` with the
`two-face` grammar set, pure Rust). The common ones are listed under
[Highlighted languages](#highlighted-languages); an unknown name draws plain text. Each run
gets a token class (`keyword`, `string`, `comment`, `number`, `function`, `type`, `tag`,
`attribute`, ...) and `classes.tokens` maps the class to Tailwind utilities.

The line-number gutter is drawn but not selectable, so a copy holds the code only. Long lines
clip by default; `wrap` folds them between tokens, and one token wider than the block is still
clipped.

A large input highlights only the window it draws. `range={{ first, count }}` draws that window
of lines, `maxLines` caps the lines drawn without one, and the engine remembers parser state
every 128 lines so scrolling forward or appending resumes near where the last call stopped. A
window far into a huge input shows plain text for the render that cannot reach it within
`parseBudget` lines, and the block asks again until it fills in.

### Highlighted languages

These names work in `language`, in a Markdown fence and as a file extension of a `DiffView` file
name; `CODE_LANGUAGES` holds them as a list. Other grammars of the set are found by their own names.
PowerShell has none and draws plain.

| Language         | Names                                    |
| ---------------- | ---------------------------------------- |
| Bash and shells  | `sh`, `bash`, `zsh`, `shell`, `console`  |
| Batch            | `batch`                                  |
| C                | `c`                                      |
| C#               | `cs`, `csharp`                           |
| C++              | `cpp`, `c++`                             |
| Clojure          | `clojure`, `clj`                         |
| CMake            | `cmake`                                  |
| CSS              | `css`                                    |
| Dart             | `dart`                                   |
| Diff             | `diff`, `patch`                          |
| Dockerfile       | `dockerfile`, `docker`                   |
| Elixir           | `elixir`, `ex`, `exs`                    |
| Erlang           | `erlang`                                 |
| F#               | `fsharp`, `f#`                           |
| Fish             | `fish`                                   |
| Go               | `go`, `golang`                           |
| GraphQL          | `graphql`                                |
| Haskell          | `haskell`, `hs`                          |
| HTML             | `html`, `htm`                            |
| INI              | `ini`                                    |
| Java             | `java`                                   |
| JavaScript       | `js`, `javascript`, `mjs`, `cjs`, `node` |
| JSON             | `json`, `jsonc`, `json5`, `jsonl`        |
| Julia            | `julia`                                  |
| Kotlin           | `kotlin`, `kt`                           |
| LaTeX            | `latex`, `tex`                           |
| Less             | `less`                                   |
| Lisp             | `lisp`                                   |
| Lua              | `lua`                                    |
| Makefile         | `makefile`, `make`                       |
| Markdown         | `markdown`, `md`                         |
| Nix              | `nix`                                    |
| Objective-C      | `objective-c`, `objc`                    |
| OCaml            | `ocaml`                                  |
| Perl             | `perl`                                   |
| PHP              | `php`                                    |
| Protocol Buffers | `protobuf`, `proto`                      |
| Python           | `python`, `py`, `python3`                |
| R                | `r`                                      |
| Ruby             | `ruby`, `rb`                             |
| Rust             | `rust`, `rs`                             |
| Sass             | `sass`                                   |
| Scala            | `scala`                                  |
| SCSS             | `scss`                                   |
| SQL              | `sql`, `postgres`, `mysql`               |
| Svelte           | `svelte`                                 |
| Swift            | `swift`                                  |
| Terraform        | `terraform`, `tf`, `hcl`                 |
| TOML             | `toml`                                   |
| TSX and JSX      | `tsx`, `jsx`                             |
| TypeScript       | `ts`                                     |
| Vue              | `vue`                                    |
| XML              | `xml`                                    |
| YAML             | `yaml`, `yml`                            |
| Zig              | `zig`                                    |

## DiffView

```tsx
import { DiffView } from "@synthryn/sytui";

export const Patch = ({ gitDiff }: { readonly gitDiff: string }) => (
  <DiffView patch={gitDiff} mode="split" />
);
```

```tsx
import { DiffView } from "@synthryn/sytui";

export const Change = ({ before, after }: { readonly before: string; readonly after: string }) => (
  <DiffView oldText={before} newText={after} fileName="app.ts" />
);
```

`DiffView` draws a unified diff as one element per row: an optional file row, an `@@` hunk row,
and each line with its old and new numbers, a `+`, `-` or space marker and the code, highlighted
by the same engine highlighter as `CodeBlock` (the language comes from `language`, else from the
file extension). Added and removed rows are tinted through `classes`, which use theme tokens
only.

A `patch` is read as `git diff` or `diff -u` output: several files, several hunks, and a bare
hunk all work. With `oldText` and `newText` the native engine runs a Myers line diff and the
whole file is shown. The search is bounded at 1,024 edited lines; a pair that differs more shows
the changed middle as one removed block and one added block, which is a correct but not minimal
diff.

Unchanged runs longer than `context` lines (3) on either side of a change fold into a button that
reads `... N unchanged lines`; Enter, Space or a click expands it. `context={Infinity}` folds
nothing. `mode="split"` pairs each run of removals with the additions after it, old on the left
and new on the right, and falls back to unified when the view is narrower than `splitMinWidth`
(80 columns), so neither side gets an unreadable width.

Gutters and markers are not selectable, so a selection copies the code only. In split mode a drag
that begins and ends on one side selects and copies that side; one that crosses both copies both. `range={{ first, count }}` draws a window of rows
and highlights only the lines in it; `maxRows` caps the rows drawn without one, and the button below then draws as many again.

## Customization map

| Choice                       | Where                                                                                 |
| ---------------------------- | ------------------------------------------------------------------------------------- |
| Element classes              | `classes`, default `MARKDOWN_CLASSES`                                                 |
| Bullets, task boxes, suffix  | `markers` (`taskBox` draws read-only checkboxes), default `MARKDOWN_DEFAULTS.markers` |
| Copy mode, key, focus        | `copyAs`, `copyKey`, `copyable`                                                       |
| Streaming                    | `streaming`                                                                           |
| Image and alert text         | `imageLabel`, `alertTitle`                                                            |
| Double-size headings         | `scaleHeadings` (levels up to it draw at `textScale` 2 under `textSizing`), default 0 |
| Code block options per fence | `codeBlock`                                                                           |
| Token classes                | `CodeBlock` `classes.tokens`, default `CODE_BLOCK_CLASSES.tokens`                     |
| Gutter, wrap, header         | `lineNumbers`, `wrap`, `showLanguage`, `copyButton` (Markdown fences turn both on)    |
| Line cap, parse budget       | `maxLines`, `parseBudget`                                                             |
| Defaults for every document  | `MarkdownContext`, `CodeBlockContext`                                                 |
| Diff classes and defaults    | `DiffView` `classes`, `DIFF_VIEW_CLASSES`, `DIFF_VIEW_DEFAULTS`                       |
| Diff layout and folding      | `mode`, `splitMinWidth`, `context`, `lineNumbers`, `fileHeaders`                      |
| Diff window                  | `range`, `maxRows`, `parseBudget`                                                     |
| Defaults for every diff      | `DiffViewContext`                                                                     |
