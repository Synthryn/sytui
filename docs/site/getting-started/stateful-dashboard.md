# Add state and actions

These TSX examples require project-level `jsxImportSource: "sytui"`. See
[Build your first app](first-app.md#project-jsx-configuration).

```tsx
import { createApp, createAppSource, type UIActionContext } from "sytui";
import { AppShell, Button, DataGrid, Panel, Stack, StatusBar, Text } from "sytui/ui";

interface DashboardState {
  readonly runs: number;
  readonly status: "ready" | "completed";
}

const source = createAppSource<DashboardState>({
  initialState: { runs: 0, status: "ready" },
  render: (state, context) => {
    const columns = context?.viewport.columns ?? 80;
    return (
      <AppShell
        columns={columns}
        label="build dashboard"
        statusBar={
          <StatusBar
            items={[{ id: "status", label: "status", value: state.status, tone: "success" }]}
          />
        }
      >
        <Stack direction="column">
          <Panel label="overview">
            <Text text={`runs: ${state.runs}`} />
            <Button commandId="build.run" label="run build">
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
            rows={[{ id: "latest", cells: ["build", state.status] }]}
          />
        </Stack>
      </AppShell>
    );
  },
});

const actions = {
  "build.run": (_context: UIActionContext): void => {
    source.updateState((state) => ({ runs: state.runs + 1, status: "completed" }));
  },
};

const app = createApp({ source, actions });
try {
  await app.run();
} finally {
  await app.close();
}
```

`createAppSource` is a synchronous, caller-owned state store. `render` receives
the current state and an optional viewport context. `setState(next)` replaces
the snapshot; `updateState(updater)` derives the next snapshot. Either method
notifies the app and schedules the same native render path.

Give an interactive component a semantic `commandId`, then handle that command
once in the app's `actions` map. The handler updates application state; it does
not write terminal escape sequences or maintain a second component tree. Add
your I/O around the handler and represent loading or failure as state in the
view.

The `context?.viewport.columns` value makes the dashboard width-aware without a
manual resize listener. Keep a fallback for the first render before a host
viewport is available. The next page adds a controlled input and explains
shutdown ordering.

Next: attach retained text input and finish cleanup in
[Handle resize, input, and close](input-and-lifecycle.md).
