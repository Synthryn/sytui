# Test behavior before the terminal

The first check is deliberately render and routing only. Its local `runs`
counter proves that a semantic handler was reached, but it is not application
state. Treat no-op or local-counter handlers as layout/routing checks, not as
connected production interaction tests.

These are native-source integration tests, using the existing
`renderComponent` API and `jsxImportSource: "sytui"` in a separate test project.
They do not compile with the React JSX runtime used by the new-app tutorial.
For React app ownership, test `createReactApp` with injected input/output and
assert state updates and effect cleanup when the app closes.

```tsx
import { renderComponent } from "@sytui/testing";
import { Button } from "sytui/ui";

export async function testRunAction(): Promise<void> {
  let runs = 0;
  const renderer = renderComponent(
    () => (
      <Button commandId="build.run" label="run build">
        run build
      </Button>
    ),
    {
      actions: {
        "build.run": (): void => {
          runs += 1;
        },
      },
      viewport: { columns: 20, rows: 8 },
    },
  );

  try {
    const button = renderer.screen.getByRole("button", { name: "run build" });
    const result = await renderer.user.clickTarget(button);
    if (!result.ok || runs !== 1) throw new Error("run action was not handled");
  } finally {
    renderer.dispose();
  }
}
```

`@sytui/testing` is a deterministic, headless test boundary. Query the
semantic role and name, drive the same user action a terminal user would, and
dispose the renderer after each test. This catches command wiring, focus, and
20-column layout without a real terminal or clock.

## Exercise the connected model

For behavior confidence, render the production model source (any `ComponentTestSource`) with its real
action map and keymap. Drive both routes, wait for the source and renderer to
be idle, then assert the model state and the UI it produces:

```tsx
import assert from "node:assert/strict";
import { compileKeymap, type NativeScreenSource, type UIActionContext } from "sytui";
import { renderComponent } from "@sytui/testing";
import { Button, Panel, Text } from "sytui/ui";

type BuildState = Readonly<{
  readonly runs: number;
  readonly status: "ready" | "completed";
}>;

let state: BuildState = { runs: 0, status: "ready" };
const listeners = new Set<() => void>();
const source: NativeScreenSource<BuildState> = {
  getSnapshot: () => state,
  subscribe: (listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  render: (current) => (
    <Panel label="build dashboard">
      <Text text={`runs: ${current.runs}`} />
      <Text text={`status: ${current.status}`} />
      <Button commandId="build.run" label="run build">
        Run build
      </Button>
    </Panel>
  ),
  dispose: () => listeners.clear(),
};

function update(next: BuildState): void {
  state = next;
  for (const listener of listeners) listener();
}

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
    update({ runs: state.runs + 1, status: "completed" });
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
  assert.equal(source.getSnapshot().runs, 1);
  assert.match(renderer.screen.captureText(), /runs: 1/u);

  const button = renderer.screen.getByRole("button", { name: "run build" });
  const pointer = await renderer.user.clickTarget(button);
  if (!pointer.ok) throw new Error(pointer.error.remedy);
  await renderer.user.idle();
  assert.equal(source.getSnapshot().status, "completed");
  assert.match(renderer.screen.captureText(), /runs: 2/u);
  assert.equal(renderer.frame.columns, 20);
} finally {
  renderer.dispose();
}
```

`clickTarget` uses the rendered hit-tested bounds; it does not invoke the
handler directly. The model state and rerendered text therefore cover the
connected action path, while the 20-column viewport keeps the narrow layout in
the same check. When another node covers the target's center, or the target is
outside the viewport, `clickTarget` returns a `user.clickTarget` failure naming the
node that owns the point instead of activating it; nothing is pressed.

Run the app's normal build and test commands from the checkout. Add a real PTY
check when the risk is terminal lifecycle, physical output, split input, or
resize delivery:

```sh
npm --prefix examples/sytui-pty-smoke run test:node
```

Keep this headless check as the fast feedback loop. Use a PTY only when
terminal lifecycle, physical output, split input, or resize delivery is the
behavior under test.
