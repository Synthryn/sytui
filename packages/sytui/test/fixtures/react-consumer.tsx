import { useState, useSyncExternalStore, type ReactElement } from "react";
import { Box, Button, CommandPalette, DataGrid, VirtualizedList, createRoot } from "@sytui/react";
import { DialogController, TextInputController } from "@sytui/controllers";
import { CommandRegistry } from "@sytui/core";
import { captureFrameText, testRender } from "@sytui/testing";
import { reactRootFrameSource } from "../../src/react-root-source.ts";

function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  return (
    <Box id={1n}>
      <text id={2n} text="Installed React SDK" />
      <Button
        id={3n}
        label="increment"
        commandId="counter.increment"
        onAction={() => {
          setCount((current) => current + 1);
          calls += 1;
        }}
      >
        <text id={4n} text={String(count)} />
      </Button>
      <input id={5n} value="ready" />
    </Box>
  );
}

const query = new TextInputController();
const dialog = new DialogController({ open: true, invokerId: "packed-invoker" });
const registry = new CommandRegistry();
if (
  !registry.register({
    id: "project.build",
    title: "Build project",
    source: "application",
    keyboardRoutes: [{ keys: [{ key: "b" }] }],
  }).ok
)
  throw new Error("packed palette command registration failed");
const subscribeQuery = (listener: () => void): (() => void) => query.subscribe(listener);
const subscribeDialog = (listener: () => void): (() => void) => dialog.subscribe(listener);
const selections: string[] = [];
function Palette(): ReactElement {
  useSyncExternalStore(subscribeQuery, () => query.snapshot);
  const state = useSyncExternalStore(subscribeDialog, () => dialog.snapshot);
  return (
    <Box>
      <Button id="packed-invoker" label="open packed palette" />
      {state.open && (
        <CommandPalette
          id="packed-palette"
          columns={40}
          open
          queryController={query}
          dialogController={dialog}
          invokerId="packed-invoker"
          commandRegistry={registry}
          items={[{ id: "profiles", label: "Profiles", commandId: "project.profiles" }]}
          onSelect={(id, context) => {
            selections.push(`${String(id)}:${context.commandId}:${context.inputRoute}`);
          }}
          onAction={(context) => {
            if (context.commandId === "command-palette.close" && !dialog.close().ok) {
              throw new Error("packed palette close failed");
            }
          }}
        />
      )}
    </Box>
  );
}
const root = createRoot();
let calls = 0;
root.render(<Counter />);
const renderer = testRender(reactRootFrameSource(root), {
  viewport: { columns: 40, rows: 16 },
  focusedNodeId: 3n,
  actionRegistry: root.actionRegistry,
});
try {
  if (!captureFrameText(renderer.output.frame).includes("Installed React SDK")) {
    throw new Error("React TSX did not reach the native rendered frame");
  }
  const pressed = await renderer.user.keyboard("Enter");
  if (!pressed.ok || calls !== 1)
    throw new Error("installed React action binding did not dispatch");
  root.flush();
  await renderer.flush();
  if (!captureFrameText(renderer.output.frame).includes("1")) {
    throw new Error("React state update did not reach the native frame");
  }
  root.render(
    <Box>
      <VirtualizedList<{ name: string }>
        source={{
          count: 1,
          getKey: (index) => String(index),
          getItem: () => ({ name: "Packed virtual row" }),
        }}
        viewport={{ columns: 40, rows: 1 }}
        renderItem={(item) => <text>{item.name}</text>}
      />
      <DataGrid
        columns={[{ id: "name", label: "Name" }]}
        rows={[{ id: "packed", cells: ["Packed grid cell"] }]}
        renderCell={(value) => <text>{typeof value === "string" ? value : ""}</text>}
      />
    </Box>,
  );
  await renderer.flush();
  const collections = captureFrameText(renderer.output.frame);
  if (!collections.includes("Packed virtual row") || !collections.includes("Packed grid cell")) {
    throw new Error("installed React collections did not reach the native frame");
  }
  root.render(<Palette />);
  await renderer.flush();
  const queryId = renderer.screen.getByRole("textbox", { name: "command search" }).nodeId;
  if (renderer.screen.queryFocused() !== queryId)
    throw new Error("packed palette query not focused");
  for (const [text, role, identity] of [
    ["Profiles", "listitem", "profiles:project.profiles"],
    ["Build project", "listitem", "project.build:project.build"],
  ] as const) {
    const typed = await renderer.user.type(text);
    if (!typed.ok || !typed.value.handled) throw new Error("packed palette typing unhandled");
    root.flush();
    await renderer.user.idle();
    if (query.snapshot.value !== text)
      throw new Error("packed palette query controller not updated");
    if (renderer.screen.getByRole("textbox", { name: "command search" }).nodeId !== queryId) {
      throw new Error("packed palette query identity changed");
    }
    const target = renderer.screen.getByRole(role, { name: text });
    const other = text === "Profiles" ? "Build project" : "Profiles";
    if (renderer.scene.nodes.some((node) => node.semantics?.name === other)) {
      throw new Error("packed palette query did not filter results");
    }
    await renderer.user.keyboard("Tab");
    await renderer.user.keyboard("Enter");
    await renderer.user.clickTarget(target);
    if (selections.splice(0).join(",") !== `${identity}:keyboard,${identity}:pointer`) {
      throw new Error("packed palette activation lost identity or dispatched more than once");
    }
    await renderer.user.keyboard({ key: "Tab", modifiers: ["shift"] });
    for (let index = 0; index < text.length; index += 1) await renderer.user.keyboard("Backspace");
    root.flush();
    await renderer.user.idle();
  }
  await renderer.user.keyboard("Escape");
  root.flush();
  await renderer.user.idle();
  if (
    renderer.screen.queryByRole("dialog", { name: "command palette" }) !== null ||
    renderer.screen.queryFocused() !==
      renderer.screen.getByRole("button", { name: "open packed palette" }).nodeId
  ) {
    throw new Error("packed palette Escape did not restore invoker focus");
  }
} finally {
  renderer.dispose();
  root.unmount();
}
