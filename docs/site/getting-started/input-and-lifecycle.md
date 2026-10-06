# Handle resize, input, and close

These TSX examples require project-level `jsxImportSource: "sytui"`. See
[Build your first app](first-app.md#project-jsx-configuration).

```tsx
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

const app = createApp({
  source,
  interactionOptions: {
    onKey: ({ key }) => {
      if (key === "Enter") source.updateState(() => ({ message: "submitted" }));
    },
  },
});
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

`updateState` in `onKey` schedules a repaint. For an external change that does
not update the source, `app.invalidate()` requests one; a `null` result inside
an input callback is not confirmation that a frame was published. If you need
to wait, call `await app.whenIdle()` from the app owner after the callback
returns, not from inside the callback.

`close()` is idempotent and restores terminal state owned by the app. Put it in
`finally`; with `createApp`, the caller also owns interrupt handling. Use
`runApp` for default interrupt handling. `dispose()` is an alias for closing
an app; use one of them, not a second terminal lifecycle.

Next: make the dashboard readable at each width in [Style the screen with
utilities](styling.md).
