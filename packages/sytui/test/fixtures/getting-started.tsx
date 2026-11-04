/** @jsxImportSource @sytui/react */
import { useSyncExternalStore } from "react";
import { Button, Panel, Stack, Text, createRoot } from "@sytui/react";
import { compileKeymap, cx, type UIActionContext } from "sytui";
import { renderComponent } from "@sytui/testing";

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

function BuildDashboard() {
  const current = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return (
    <Panel label="build dashboard">
      <Text text={`runs: ${current.runs}`} />
      <Text text={`status: ${current.status}`} />
      <Button commandId="build.run" label="run build">
        Run build
      </Button>
    </Panel>
  );
}

type TestRunState = Readonly<{
  readonly runs: number;
  readonly status: "ready" | "completed";
}>;

let state: TestRunState = { runs: 0, status: "ready" };
const listeners = new Set<() => void>();
const store = {
  getSnapshot: () => state,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

export async function testRunAction(): Promise<void> {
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
      state = { runs: state.runs + 1, status: "completed" };
      for (const listener of listeners) listener();
    },
  };
  const root = createRoot({ actions });
  root.render(<BuildDashboard />);
  const renderer = renderComponent(root, {
    actionRegistry: root.actionRegistry,
    keymap: keymapResult.value,
    viewport: { columns: 20, rows: 8 },
  });

  try {
    const keyboard = await renderer.user.keyboard("Control+B");
    if (!keyboard.ok) throw new Error(keyboard.error.remedy);
    await renderer.user.idle();
    if (store.getSnapshot().runs !== 1) throw new Error("keyboard action was not connected");
    if (!renderer.screen.captureText().includes("runs: 1")) {
      throw new Error("keyboard action did not rerender the view");
    }
    const button = renderer.screen.getByRole("button", { name: "run build" });
    const pointer = await renderer.user.clickTarget(button);
    if (!pointer.ok) throw new Error(pointer.error.remedy);
    await renderer.user.idle();
    if (store.getSnapshot().runs !== 2 || store.getSnapshot().status !== "completed") {
      throw new Error("pointer action was not connected");
    }
    if (!renderer.screen.captureText().includes("runs: 2") || renderer.frame.columns !== 20) {
      throw new Error("pointer action did not rerender the narrow view");
    }
  } finally {
    renderer.dispose();
  }
}
