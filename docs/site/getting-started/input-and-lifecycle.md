# Handle resize, input, and close

Use the React JSX configuration from
[Build your first app](first-app.md#project-jsx-configuration).

```tsx
import { useState } from "react";
import { createReactApp } from "sytui";
import { AppShell, Button, Input, Panel, Text, useRenderContext } from "@sytui/react";
import { TextInputController } from "sytui/ui";

const controller = new TextInputController({ maxLength: 80 });

function Search() {
  const [message, setMessage] = useState("type a query");
  const { viewport } = useRenderContext();
  const columns = viewport.columns;
  return (
    <AppShell columns={columns} label="query">
      <Panel label="search">
        <Input controller={controller} label="query" />
        <Button
          commandId="query.submit"
          label="submit query"
          onAction={() => setMessage(`submitted: ${controller.snapshot.value}`)}
        />
        <Text text={`${message} (${columns} columns)`} />
      </Panel>
    </AppShell>
  );
}

const app = createReactApp({ element: <Search /> });
try {
  await app.run();
} finally {
  try {
    await app.close();
  } finally {
    controller.dispose();
  }
}
```

`TextInputController` retains text and edit state. The React `Input` binding
preserves its controller metadata so the facade discovers it without scene IDs
or manual input subscriptions. Keep caller-created controllers alive until the
app has closed, then dispose them in their owning scope. Closing the React root
does not transfer ownership of external controllers to it.

`useRenderContext` carries the measured viewport. Prefer semantic layout over
a separate resize listener. Test at 20 columns and keep labels and failure text
visible rather than clipping them.

React state changes schedule a repaint. `app.invalidate()` requests a frame
when an external change does not otherwise publish; a `null` result inside an
input callback is not confirmation that a frame was published. Call
`await app.whenIdle()` from the app owner after the callback returns, not from
inside the callback.

`close()` is idempotent and restores terminal state owned by the app. Put it in
`finally`; `createReactApp` leaves process-signal handling to the caller.
`dispose()` is an alias for closing an app; use one terminal lifecycle owner.

Next: make the dashboard readable at each width in [Style the screen with
utilities](styling.md).
