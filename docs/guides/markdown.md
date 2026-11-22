# Markdown and code

`Markdown` draws CommonMark and GFM as SyTUI elements. `CodeBlock` draws source code with
syntax highlighting. Both ask the native engine for the heavy part, the Markdown parser and the
language grammars, and map the result to HTML-vocabulary elements styled with Tailwind classes.
Every class, marker, label and default is configuration, so an app re-skins both without
touching a component.

```tsx
import { Markdown } from "sytui";

<Markdown source={answer} streaming={!done} onOpenLink={openInBrowser} />;
```

## What is parsed

The native parser (`pulldown-cmark`) reads CommonMark and the GFM extensions: tables, task
lists, strikethrough and block-quote alerts (`> [!NOTE]`). A bare `https://` or `www.`
address in running text becomes a link, with the trailing punctuation GFM leaves outside it.
Raw HTML never becomes markup: an inline tag is literal text and an HTML block is a code block
of language `html`.

| Markdown         | Element                                     | Class map keys                                                                                                          |
| ---------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Heading          | `h1` to `h6`                                | `heading1` to `heading6`                                                                                                |
| Paragraph        | `p`                                         | `paragraph`                                                                                                             |
| Emphasis, strong | `em`, `strong`, `s`                         | `emphasis`, `strong`, `strikethrough`                                                                                   |
| Inline code      | `code` chip                                 | `inlineCode`                                                                                                            |
| Link, image      | `a` (or text when the address is refused)   | `link`, `image`                                                                                                         |
| Block quote      | `div`, with a title line for an alert       | `blockQuote`, `alertTitle`, `alertNote` ... `alertCaution`                                                              |
| List             | `ul` or `ol` of `li` with a marker column   | `list`, `orderedList`, `item`, `itemMarker`, `itemBody`                                                                 |
| Table            | `table`, `thead`, `tbody`, `tr`, `th`, `td` | `table`, `tableHead`, `tableBody`, `tableRow`, `tableHeaderCell`, `tableCell`, `alignLeft`, `alignCenter`, `alignRight` |
| Thematic break   | `hr`                                        | `thematicBreak`                                                                                                         |
| Fenced code      | `CodeBlock`                                 | `codeBlock`                                                                                                             |

Pass `classes` to replace any of them, `markers` for the bullets, ordered suffix and task
boxes, and `imageLabel` and `alertTitle` for the generated text. The defaults live in
`MARKDOWN_CLASSES` and `MARKDOWN_DEFAULTS`, and use only the theme tokens (`text-foreground`,
`bg-muted`, `text-ring`, ...), so one `@theme` re-skins every document.

## Streaming

With `streaming`, text appended to `source` parses only the trailing open block. Every block
but the last is closed: later text cannot change it, so it keeps its parsed form and its
elements. An edit inside the closed text parses the whole source again. Turn `streaming` off
when the text stops growing: that parses the whole source once, so a reference-style link
whose definition came last resolves.

Parsing and building elements takes about 0.1 ms per chunk at the 95th percentile on a
5,000-line answer, but the engine lays out every mounted node on every frame, so a frame
costs time proportional to what is mounted: about 9 ms for 40 lines, 29 ms for 200 and 750 ms
for 5,000. A view over a very long answer mounts only the blocks it shows with `range`, and
learns the block count from `onBlockCount`.

## Links and copying

A link is an `a` element with `href`, so it takes focus and Enter or a click calls
`onOpenLink(uri)`. Only `http`, `https` and `mailto` addresses pass the terminal-safe link
policy; any other scheme is drawn as plain text. SyTUI does not yet emit OSC 8 hyperlink
escapes from cells, so a terminal that opens links on its own sees the visible address only.

A focused document copies on `copyKey` (`y` by default, so Ctrl+C stays the application's
interrupt): `copyAs="source"` writes the Markdown source and `"rendered"` the text as drawn,
with list markers and tab-separated table rows. Pointer selection copies the rendered text
the app's `textSelection` controller sees.

## CodeBlock

```tsx
<CodeBlock language="ts" code={source} lineNumbers highlightLines={[3, [7, 9]]} />
```

The engine highlights about fifty languages through TextMate grammars (`syntect` with the
`two-face` grammar set, pure Rust). A language is a name or an alias: `ts`, `tsx`, `js`,
`python`, `go`, `rust`, `sh`, `yml` and so on; an unknown name draws plain text. Each run
gets a token class (`keyword`, `string`, `comment`, `number`, `function`, `type`, `tag`,
`attribute`, ...) and `classes.tokens` maps the class to Tailwind utilities.

The line-number gutter is drawn but not selectable, so a copy holds the code only. Long lines
clip by default; `wrap` folds them between tokens, and one token wider than the block is still
clipped.

A large input highlights only the window it draws. `range={{ first, count }}` draws that window
of lines, `maxLines` caps the lines drawn without one, and the engine remembers parser state
every 128 lines so scrolling forward or appending resumes near where the last call stopped. A
window far into a huge input shows plain text for the render that cannot reach it within
`parseBudget` lines, and the block asks again until it fills in. Parsing runs at about 15,000
lines per second, so reaching line 50,000 takes a few seconds of budgeted renders, not one
frame.

## Customization map

| Choice                       | Where                                                             |
| ---------------------------- | ----------------------------------------------------------------- |
| Element classes              | `classes`, default `MARKDOWN_CLASSES`                             |
| Bullets, task boxes, suffix  | `markers`, default `MARKDOWN_DEFAULTS.markers`                    |
| Copy mode, key, focus        | `copyAs`, `copyKey`, `copyable`                                   |
| Streaming                    | `streaming`                                                       |
| Image and alert text         | `imageLabel`, `alertTitle`                                        |
| Code block options per fence | `codeBlock`                                                       |
| Token classes                | `CodeBlock` `classes.tokens`, default `CODE_BLOCK_CLASSES.tokens` |
| Gutter, wrap, language label | `lineNumbers`, `wrap`, `showLanguage`                             |
| Line cap, parse budget       | `maxLines`, `parseBudget`                                         |
| Defaults for every document  | `MarkdownContext`, `CodeBlockContext`                             |
