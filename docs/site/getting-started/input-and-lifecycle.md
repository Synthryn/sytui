# Handle resize, input, and close

Use the React JSX configuration from
[Build your first app](first-app.md#project-jsx-configuration).

```tsx
import { useState } from "react";
import { run } from "sytui";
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

try {
  await run(<Search />).waitUntilExit();
} finally {
  controller.dispose();
}
```

`TextInputController` retains text and edit state. The React `Input` binding
preserves its controller metadata so the facade discovers it without scene IDs
or manual input subscriptions. Keep caller-created controllers alive until the
app has exited, then dispose them in their owning scope. Closing the React root
does not transfer ownership of external controllers to it.

`useRenderContext` carries the measured viewport. Prefer semantic layout over
a separate resize listener. Test at 20 columns and keep labels and failure text
visible rather than clipping them.

React state changes schedule a repaint, including changes from external stores
read with `useSyncExternalStore`.

A component exits the app with `useApp().exit()` from `@sytui/react`; the handle
returned by `run` offers the same idempotent `exit()` from outside the tree.
Either restores terminal state owned by the app and settles
`waitUntilExit()`. Use one terminal lifecycle owner.

Next: make the dashboard readable at each width in [Style the screen with
utilities](styling.md).
