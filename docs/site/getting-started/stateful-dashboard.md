# Add state and actions

Use the React JSX configuration from
[Build your first app](first-app.md#project-jsx-configuration).

```tsx
import { useState } from "react";
import { createReactApp } from "sytui";
import {
  AppShell,
  Button,
  DataGrid,
  Panel,
  Stack,
  StatusBar,
  Text,
  useRenderContext,
} from "@sytui/react";

function Dashboard() {
  const [runs, setRuns] = useState(0);
  const status = runs === 0 ? "ready" : "completed";
  const { viewport } = useRenderContext();
  const columns = viewport.columns;
  return (
    <AppShell
      columns={columns}
      label="build dashboard"
      statusBar={
        <StatusBar items={[{ id: "status", label: "status", value: status, tone: "success" }]} />
      }
    >
      <Stack direction="column">
        <Panel label="overview">
          <Text text={`runs: ${runs}`} />
          <Button
            commandId="build.run"
            label="run build"
            onAction={() => setRuns((current) => current + 1)}
          >
            run build
          </Button>
        </Panel>
        <DataGrid
          label="recent builds"
          viewportColumns={columns}
          navigation={false}
          columns={[
            { id: "job", label: "job" },
            { id: "state", label: "state" },
          ]}
          rows={[{ id: "latest", cells: ["build", status] }]}
        />
      </Stack>
    </AppShell>
  );
}

const app = createReactApp({ element: <Dashboard /> });
try {
  await app.run();
} finally {
  await app.close();
}
```

React state changes schedule the next native publication. Give an interactive
component a semantic `commandId`; its `onAction` receives the same semantic
context for keyboard and pointer input. Stable commands outside the component
can instead use the app's `actions` map. Do not register a second handler for
the same command just to support another input route.

`useRenderContext` supplies the live viewport and re-renders the component when
it changes. No manual resize subscription is needed. Add I/O around the action
and represent loading or failure as state, rather than writing terminal bytes.

Next: attach retained text input and finish cleanup in
[Handle resize, input, and close](input-and-lifecycle.md).
