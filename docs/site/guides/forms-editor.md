# Forms and editor

## Keep the controller, not the terminal, in charge

Create a `TextInputController`, attach it with `createInputRef`, and keep the
controller alive until the workflow closes. `Form` supplies a semantic submit
route; your action owns validation and persistence.

```tsx
/** @jsxImportSource sytui */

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

Use `Editor` with the same controller for a bounded single-surface editor. Use
`DocumentEditor` and `DocumentEditorController` when the document needs line
windows, selection, undo, and save/cancel command IDs. For clipboard or an
external editor, use the injected controller/facade adapters; SyTUI never
spawns a shell or editor binary.

Terminal caveats:

- Text limits are explicit. Choose a `maxLength` and document limits that fit
  the surface rather than building an unbounded string.
- A controller is caller-owned: dispose it when the form or editor closes.
- Validate both keyboard and pointer activation where the host supports a
  pointer; both routes should reach the same command ID.

See [Reference](../reference/index.md) for the public boundary. The detailed
editor and clipboard contract is `packages/sytui/docs/product-guide.md` in the
checkout.
