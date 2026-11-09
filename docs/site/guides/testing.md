# Testing a terminal screen

## Exercise the public input path

Use `@sytui/testing` for semantic interaction and resize checks. This recipe
attaches the public `TextInputController` binding, drives focus and text input,
then reads the controller state through the component before checking a narrow capture.

These TSX examples require project-level `jsxImportSource: "@sytui/react"`. See
[Build your first app](../getting-started/first-app.md#project-jsx-configuration).

```tsx
import { Input, createRoot, useSyncExternalStore } from "@sytui/react";
import assert from "node:assert/strict";
import { testRender } from "@sytui/testing";
import { TextInputController } from "sytui/ui";

const controller = new TextInputController({ maxLength: 80 });
function Query() {
  const snapshot = useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.snapshot,
  );
  return <Input controller={controller} value={snapshot.value} label="query" />;
}
const root = createRoot();
root.render(<Query />);
const renderer = testRender(root, {
  actionRegistry: root.actionRegistry,
  viewport: { columns: 80, rows: 24 },
});

try {
  const input = renderer.screen.getByRole("textbox", { name: "query" });
  const focused = await renderer.user.keyboard("Tab");
  const filled = await renderer.user.fill("ready");
  assert.equal(input.role, "textbox");
  assert.equal(focused.ok, true);
  if (!focused.ok) throw new Error("focus route was not accepted");
  assert.equal(focused.value.handled, true);
  assert.equal(filled.ok, true);
  if (!filled.ok) throw new Error("fill route was not accepted");
  assert.equal(filled.value.handled, true);
  assert.equal(controller.snapshot.value, "ready");
  const resized = await renderer.user.resize(20, 8);
  assert.equal(resized.ok, true);
  if (!resized.ok) throw new Error("resize route was not accepted");
  const narrow = renderer.screen.captureText();
  assert.match(narrow, /ready/);
} finally {
  renderer.dispose();
  controller.dispose();
}
```

The keyboard, fill, and resize calls return input receipts. Checking `ok` and
`value.handled` catches an unbound route instead of treating a no-op as a
passing test. The component subscribes to the controller with
`useSyncExternalStore`, so the semantic event renders the new snapshot.

## Test host-owned motion without sleeps

Motion is deterministic when the test supplies the frame rather than waiting
for a wall clock. Render two frames to observe the marker move, then render the
reduced-motion form and assert its stable cell and semantic policy:

```tsx
import type { ReactElement } from "react";
import { Progress, createRoot } from "@sytui/react";
import assert from "node:assert/strict";
import { testRender } from "@sytui/testing";

const progress = (frame: number, reducedMotion: boolean): ReactElement => (
  <Progress
    columns={20}
    frame={frame}
    indeterminate={true}
    animated={true}
    reducedMotion={reducedMotion}
    label="syncing"
  />
);

const root = createRoot();
root.render(progress(0, false));
const renderer = testRender(root, {
  actionRegistry: root.actionRegistry,
  viewport: { columns: 20, rows: 4 },
});
try {
  const first = renderer.screen.captureText();
  root.render(progress(1, false));
  await renderer.user.idle();
  assert.notEqual(renderer.screen.captureText(), first);

  root.render(progress(1, true));
  await renderer.user.idle();
  assert.match(renderer.screen.captureText(), /\?/u);
} finally {
  renderer.dispose();
}
```

For a remote overlay, inspect the public semantic result instead of asserting
an imagined transition:

```tsx
import { Drawer, Text, createRoot } from "@sytui/react";
import assert from "node:assert/strict";
import { testRender } from "@sytui/testing";

const remoteRoot = createRoot();
remoteRoot.render(
  <Drawer columns={20} open={true} label="navigation" remoteSession={true}>
    <Text text="links" />
  </Drawer>,
);
const remoteRenderer = testRender(remoteRoot, {
  actionRegistry: remoteRoot.actionRegistry,
  viewport: { columns: 20, rows: 8 },
});
try {
  const menu = remoteRenderer.screen.getByRole("menu", { name: "navigation" });
  assert.equal(menu.node?.description, "static presentation");
} finally {
  remoteRenderer.dispose();
}
```

No timer, retry loop, or screenshot is needed for these component contracts.
If the host scheduler itself is under test, inject a deterministic scheduler
and assert the frame updates it requests; keep PTY checks for terminal
lifecycle, resize delivery, and physical output.

Run the focused cookbook behavior test under the supported Node line:

```sh
mise exec node@22.23.2 -- node scripts/check/docs-cookbook.test.mjs
```

Assert observable behavior: accessible names, command outcomes, focus,
keyboard and pointer parity, empty/loading/failure states, Unicode and ASCII
fallbacks, and 20-column layout. Keep clocks, routes, capabilities, and
observations injected and deterministic.

For application keymaps, make pointer parity an explicit test decision rather
than silently assuming a route. `checkKeyboardPointerParity` accepts a raw or
compiled application keymap and fails with an actionable command ID when a
keyboard command has neither `pointerRoutes` nor a declared keyboard-only
semantic case:

```ts
import { checkKeyboardPointerParity } from "@sytui/testing";

const parity = checkKeyboardPointerParity(
  [
    {
      id: "palette.open",
      title: "open palette",
      source: "application",
      keys: "Ctrl+P",
    },
  ],
  {
    keyboardOnly: [{ commandId: "palette.open", semanticCase: "keyboard-chord" }],
  },
);
if (!parity.ok) throw new Error(parity.error.remedy);
```

When physical terminal ownership, resize delivery, escape parsing, or terminal
restoration is the risk, add the POSIX PTY smoke separately:

```sh
npm run build
npm --prefix examples/sytui-pty-smoke run test:node
```

Terminal caveats:

- A headless capture is not proof of pixels in a terminal emulator. Do not use
  an unproven screenshot as evidence; record its source and route when visual
  evidence is required.
- The native test harness is deterministic and useful for canonical captures,
  but it is not a replacement for a physical PTY test.
- Dispose renderers, controllers, and harnesses in `finally`; do not add sleeps
  or retry loops to hide lifecycle races.

The next step is a PTY check only for lifecycle or physical-output risk; keep
semantic input assertions in the headless lane.
