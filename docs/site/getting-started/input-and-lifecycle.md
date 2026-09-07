# Handle resize, input, and close

```tsx
/** @jsxImportSource sytui */

import { createApp, createAppSource, createInputRef } from "sytui";
import { AppShell, Input, Panel, Text, TextInputController } from "sytui/ui";

const controller = new TextInputController({ maxLength: 80 });
const inputRef = createInputRef(controller);

const source = createAppSource({
  initialState: { message: "type a query" },
  render: (state, context) => {
    const columns = context?.viewport.columns ?? 80;
    return (
      <AppShell columns={columns} label="query">
        <Panel label="search">
          {inputRef.attach(<Input controller={controller} label="query" />)}
          <Text text={`${state.message} (${columns} columns)`} />
        </Panel>
      </AppShell>
    );
  },
});

const app = createApp({ source });
try {
  await app.run();
} finally {
  await app.close();
  controller.dispose();
}
```

`TextInputController` retains text and edit state; `createInputRef` attaches
that controller to the public `Input` and lets the facade discover it without a
scene ID or a manual subscription. Keep the controller alive until the app has
closed, then dispose it in the same owner that created it.

The render context carries the measured viewport. When the terminal is resized,
the host renders again and the `columns` value changes. Prefer measured,
semantic layout over a separate resize event listener. For a fixed narrow
layout, test at 20 columns and keep labels and failure text visible rather than
clipping them.

`close()` is idempotent and restores terminal state. Put it in `finally` so
errors, EOF, and interrupts take the same cleanup path. `dispose()` is an alias
for closing an app; use one of them, not a second terminal lifecycle.

Use the [Reference](../reference/index.md) page to find the current lifecycle,
interaction, and support contracts.
