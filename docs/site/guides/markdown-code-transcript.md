# Markdown, code, and transcripts

## Stream bounded output

Use retained controllers for append-only output. Keep Markdown, code, and
transcript bodies on the same terminal-native content path.

These TSX examples require project-level `jsxImportSource: "@sytui/react"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { CodeBlock, Markdown, Panel, Transcript } from "@sytui/react";
import { MarkdownController, TranscriptController } from "sytui/ui";

const markdown = new MarkdownController();
markdown.append("# Results\n\n");
markdown.append("The answer is arriving in chunks.");

const transcript = new TranscriptController({ maxEntries: 10_000 });
transcript.append({
  id: "tool-1",
  kind: "plain",
  role: "tool",
  content: "running tests",
});

const view = (
  <Panel label="output" className="col gap-1 overflow-scroll">
    <Markdown controller={markdown} label="result" streaming />
    <CodeBlock code="npm test" language="sh" />
    <Transcript controller={transcript} label="activity" />
  </Panel>
);

void view;
```

Validate content behavior headlessly, including a compact viewport and the
stream's cleanup path:

```sh
npm --prefix examples/sytui-agent-console run test
```

`Markdown` admits headings, paragraphs, links, lists, quotes, tables, and
fenced code. `CodeBlock` accepts bounded fenced code and an optional language
label. `Transcript` keeps a bounded tail. Unsupported markup remains text;
terminal control sequences never become link authority.

Give `Transcript` an `id` and pass `measuredScroll` from
`context.measuredScrollFor(id)` to scroll it in an anchored `ScrollArea`.
Streaming follows the tail only when the last accepted placement was at the end.
While the reader is above the tail, the transcript keeps the visible record in a
window of at most 512 records, so appended records do not move it.

For a long document, use `renderMarkdownRowWindow` to retain parser context
while projecting only bounded physical rows. The result reports `totalRows`,
`start`, `end`, and `continuation` evidence and can be passed to
`projectSytuiCellFrameWindow` from the public facade.

Wrapping is laid out by the Rust engine, never in TypeScript. `RichTextBlocks`
and `Markdown` take the host's wrap provider from the render context, and
`renderMarkdownRowWindow` takes it as `textWrap`:

```ts
const window = renderMarkdownRowWindow(source, { columns, rows, textWrap: context.textWrap });
```

A host without native wrapping supplies no provider, and wrapped text then fails
with `TextWrapUnavailableError` instead of falling back; pass `wrap={false}` to
`RichTextBlocks` for unwrapped rows. One wrapped text may be at most 65,536 UTF-8
bytes. A long paragraph builds only the visible rows plus overscan.

Terminal caveats:

- The source and block limits are part of the public contract. Truncation is a
  visible state, not a claim of complete output.
- Ordinary text remains selectable/searchable through the terminal path. A
  future or host-promoted raster surface is not automatically terminal text.
- Rich content does not establish desktop screen-reader or OS accessibility
  parity; use the documented semantic projection where needed.

Next: add a bounded stream test that proves truncation stays visible instead
of implying complete output.
