/** @jsxImportSource sytui */

import {
  createApp,
  createAppSource,
  compileKeymap,
  createInputRef,
  cx,
  runApp,
  staticSource,
  type UIActionContext,
} from "sytui";
import { renderComponent } from "@sytui/testing";
import {
  AppShell,
  Button,
  DataGrid,
  Input,
  Panel,
  Stack,
  StatusBar,
  Text,
  TextInputController,
} from "sytui/ui";

export async function firstApp(): Promise<void> {
  await runApp({
    source: staticSource(<Text text="hello from SyTUI" />),
  });
}

export async function callerOwnedApp(): Promise<void> {
  const app = createApp({
    source: staticSource(<Text text="caller-owned lifecycle" />),
  });
  try {
    await app.run();
  } finally {
    await app.close();
  }
}

interface DashboardState {
  readonly runs: number;
  readonly status: "ready" | "completed";
}

export async function statefulDashboard(): Promise<void> {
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
}

export async function inputAndLifecycle(): Promise<void> {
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
}

export function StatusPanel() {
  return (
    <Panel className={cx("col gap-1 p-1 bg-surface border-border")} label="status">
      <Text className="fg-accent bold" text="ready" />
      <Stack className="row gap-1" direction="row">
        <Text className="fg-muted" text="connected" />
      </Stack>
    </Panel>
  );
}

type TestRunState = Readonly<{
  readonly runs: number;
  readonly status: "ready" | "completed";
}>;

export async function testRunAction(): Promise<void> {
  const source = createAppSource<TestRunState>({
    initialState: { runs: 0, status: "ready" },
    render: (state) => (
      <Panel label="build dashboard">
        <Text text={`runs: ${state.runs}`} />
        <Text text={`status: ${state.status}`} />
        <Button commandId="build.run" label="run build">
          Run build
        </Button>
      </Panel>
    ),
  });
  const keymapResult = compileKeymap([
    {
      id: "build.run",
      title: "run build",
      source: "application",
      keys: "Control+B",
      pointerRoutes: [{ gesture: "activate", button: "primary" }],
    },
  ]);
  if (!keymapResult.ok) throw new Error(keymapResult.error.code);
  const actions = {
    "build.run": (_context: UIActionContext): void => {
      source.updateState((state) => ({ runs: state.runs + 1, status: "completed" }));
    },
  };
  const renderer = renderComponent(source, {
    actions,
    keymap: keymapResult.value,
    viewport: { columns: 20, rows: 8 },
  });

  try {
    const keyboard = await renderer.user.keyboard("Control+B");
    if (!keyboard.ok) throw new Error(keyboard.error.remedy);
    await renderer.user.idle();
    if (source.getSnapshot().runs !== 1) throw new Error("keyboard action was not connected");
    if (!renderer.screen.captureText().includes("runs: 1")) {
      throw new Error("keyboard action did not rerender the view");
    }
    const button = renderer.screen.getByRole("button", { name: "run build" });
    const pointer = await renderer.user.clickTarget(button);
    if (!pointer.ok) throw new Error(pointer.error.remedy);
    await renderer.user.idle();
    if (source.getSnapshot().runs !== 2 || source.getSnapshot().status !== "completed") {
      throw new Error("pointer action was not connected");
    }
    if (!renderer.screen.captureText().includes("runs: 2") || renderer.frame.columns !== 20) {
      throw new Error("pointer action did not rerender the narrow view");
    }
  } finally {
    renderer.dispose();
  }
}
