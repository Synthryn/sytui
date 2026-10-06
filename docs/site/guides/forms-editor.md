# Forms and editor

## Keep the controller, not the terminal, in charge

Create a `TextInputController`, attach it with `createInputRef`, and keep the
controller alive until the workflow closes. `Form` supplies a semantic submit
route; your action owns validation and persistence.

These TSX examples require project-level `jsxImportSource: "sytui"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { createInputRef, runApp, staticSource } from "sytui";
import { Form, FormField, Input, TextInputController } from "sytui/ui";

const controller = new TextInputController({ maxLength: 80 });
const inputRef = createInputRef(controller);
const view = (
  <Form label="search" submitCommandId="search.submit" submitLabel="Search">
    <FormField label="query">
      {inputRef.attach(<Input controller={controller} label="query" />)}
    </FormField>
  </Form>
);

try {
  await runApp({
    source: staticSource(view),
    actions: { "search.submit": (): void => undefined },
  });
} finally {
  controller.dispose();
}
```

Validate the public interaction path with deterministic user events:

```sh
npm --prefix examples/sytui-agent-console run test
```

Use `Editor` with the same controller for a bounded single-surface editor. For
document line windows, selection, undo, and save/cancel routes, attach a
`DocumentEditorInputController` to `DocumentEditor`:

```tsx
import { createInputRef, runApp, staticSource, type UIActionContext } from "sytui";
import { DocumentEditor, DocumentEditorController, DocumentEditorInputController } from "sytui/ui";

const initialText = Array.from({ length: 40 }, (_, line) => `Line ${line + 1}`).join("\n");
const document = new DocumentEditorController(initialText);
const input = new DocumentEditorInputController(document);
const inputRef = createInputRef(input, { multiline: true });
let savedText = initialText;

const source = staticSource((context) => {
  const width = context?.viewport.columns ?? 80;
  const height = context?.viewport.rows ?? 24;
  const current = input.snapshot.viewport;
  if (current.width !== width || current.height !== height) {
    const resized = input.resizeViewport(width, height);
    if (!resized.ok) throw new Error(resized.error.remedy);
  }
  const viewport = input.snapshot.viewport;
  return inputRef.attach(
    <DocumentEditor
      controller={input}
      viewport={{
        topLine: viewport.topLine,
        leftColumn: viewport.leftColumn,
        width,
        height,
      }}
    />,
  );
});

const actions = {
  "document-editor.save": (): void => {
    const result = document.readText({ start: 0, end: document.snapshot.length });
    if (!result.ok) throw new Error(result.error.remedy);
    savedText = result.value;
  },
  "document-editor.cancel": (): void => {
    const result = document.replace({ start: 0, end: document.snapshot.length }, savedText);
    if (!result.ok) throw new Error(result.error.remedy);
    const caret = input.setCaret(0);
    if (!caret.ok) throw new Error(caret.error.remedy);
    const scroll = input.scrollViewport(0, 0);
    if (!scroll.ok) throw new Error(scroll.error.remedy);
  },
  "document-editor.scroll": (context: UIActionContext): void => {
    const direction = context.pointer?.wheel?.direction;
    if (direction !== "up" && direction !== "down") return;
    const viewport = input.snapshot.viewport;
    const maxTopLine = Math.max(0, (document.snapshot.lineCount ?? 0) - viewport.height);
    const topLine = Math.max(
      0,
      Math.min(maxTopLine, viewport.topLine + (direction === "down" ? 1 : -1)),
    );
    const result = input.scrollViewport(topLine, viewport.leftColumn);
    if (!result.ok) throw new Error(result.error.remedy);
  },
};

try {
  await runApp({ source, actions });
} finally {
  input.dispose();
  document.dispose();
}
```

The render function rebuilds the editor projection from the live viewport and
controller snapshot, so text and caret changes appear at both 20 and 80 columns.
The attachment owns the input ID; do not set `id` on `DocumentEditor`. The
example saves to memory; replace that action with your persistence logic. For
clipboard or an external editor, use the injected controller/facade adapters;
SyTUI never spawns a shell or editor binary.

Terminal caveats:

- Text limits are explicit. Choose a `maxLength` and document limits that fit
  the surface rather than building an unbounded string.
- Controllers are caller-owned: dispose them when the form or editor closes.
- Validate both keyboard and pointer activation where the host supports a
  pointer; both routes should reach the same command ID.

Next: move to `DocumentEditor` when line windows, undo, or save/cancel routes
become part of the workflow.
