/**
 * Runs in the packed `sytui` consumer after the takeover contract, in the same
 * module scope (`assert`, `takeoverFacade`, `takeoverHost`, `PackedInput`, `PackedOutput`,
 * `createReactElement` are defined there). One React root hosts the whole
 * application; nothing here uses a native source.
 */
export const PACKED_REACT_ROOT_CONTRACT = String.raw`
const packedReact = await import("../src/react/index.ts");
const { useState: useRootState } = await import("react");
const rootViewports = [];
const rootCalls = { remove: 0 };

function PackedRootApplication() {
  const [removed, setRemoved] = useRootState(false);
  rootViewports.push(packedReact.useRenderContext().viewport.columns);
  return createReactElement(
    "view",
    { className: "flex-col" },
    createReactElement(takeoverFacade.Button, { id: "first" }, "first"),
    removed
      ? null
      : createReactElement(
          takeoverFacade.Button,
          {
            id: "removable",
            onPress: () => {
              rootCalls.remove += 1;
              setRemoved(true);
            },
          },
          "removable",
        ),
    createReactElement(
      takeoverFacade.DialogTrigger,
      null,
      createReactElement(takeoverFacade.Button, { id: "open" }, "open"),
      createReactElement(
        takeoverFacade.Modal,
        { isDismissable: true },
        createReactElement(
          takeoverFacade.Dialog,
          { "aria-label": "packed dialog" },
          createReactElement(takeoverFacade.Button, { id: "apply" }, "apply"),
        ),
      ),
    ),
  );
}

const rootInput = new PackedInput();
const rootOutput = new PackedOutput();
const rootApp = takeoverHost.createHostedApp({
  advanced: {
    environment: {
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    },
    input: rootInput,
    interrupts: { enabled: false },
    output: rootOutput,
    rawMode: true,
  },
  element: createReactElement(PackedRootApplication),
});
assert.equal((await rootApp.start()).state, "active");
await rootApp.whenIdle();
function rootNode(name) {
  const matches = rootApp.interaction.artifacts.accessibility.nodes.filter((node) => node.role === "button" && node.name === name);
  assert.equal(matches.length, 1, "one root control named " + name);
  const nodeId = BigInt(matches[0].id);
  assert.equal(rootApp.interaction.artifacts.targets.some((target) => target.nodeId === nodeId), true);
  return nodeId;
}
const firstNode = rootNode("first");
const removableNode = rootNode("removable");
const openNode = rootNode("open");
assert.equal(rootApp.interaction.snapshot.focusedNodeId, firstNode, "root startup focus");

// Disappearing control: activating it removes it; its action is refused afterwards.
assert.deepEqual(rootApp.interaction.focus(removableNode), { ok: true, value: removableNode });
await typeBytes(rootApp, rootInput, "\r");
assert.equal(rootCalls.remove, 1);
assert.equal(rootApp.interaction.artifacts.targets.some((target) => target.nodeId === removableNode), false);
assert.equal(rootApp.interaction.artifacts.accessibility.nodes.some((node) => node.name === "removable"), false);
assert.notEqual(rootApp.interaction.snapshot.focusedNodeId, removableNode, "root focus left the removed control");
await typeBytes(rootApp, rootInput, "\r");
assert.equal(rootCalls.remove, 1, "root stale action ran again");

// Dialog invoker restore: Escape closes the dialog and returns focus to the invoker.
assert.deepEqual(rootApp.interaction.focus(openNode), { ok: true, value: openNode });
await typeBytes(rootApp, rootInput, "\r");
assert.ok(
  rootApp.interaction.artifacts.focusScopes.some((scope) => scope.modal === true),
  "root dialog opened a modal scope",
);
assert.equal((await rootApp.interaction.dispatchAsync({ key: "Escape", modifiers: [], routeGeneration: "1", type: "key" })).value.handled, true);
await rootApp.whenIdle();
assert.equal(rootApp.interaction.artifacts.focusScopes.some((scope) => scope.modal === true), false, "dispatched Escape released the modal scope");
assert.equal(rootApp.interaction.artifacts.accessibility.nodes.some((node) => node.role === "dialog"), false, "dispatched Escape released the dialog");
// A raw ESC byte is ambiguous until the parser's escape window passes: the next read resolves it.
await typeBytes(rootApp, rootInput, "\r");
assert.ok(rootApp.interaction.artifacts.focusScopes.some((scope) => scope.modal === true), "root dialog reopened");
for (const listener of rootInput.listeners.get("data") ?? []) listener(Buffer.from("\u001b"));
await rootApp.step();
await rootApp.step();
await rootApp.whenIdle();
assert.equal(rootApp.interaction.artifacts.focusScopes.some((scope) => scope.modal === true), false, "raw Escape closed the dialog");
await rootApp.whenIdle();
assert.equal(rootNode("open"), openNode, "root invoker identity survived the dialog");
assert.equal(rootApp.interaction.snapshot.focusedNodeId, openNode, "root dialog invoker restored");
assert.equal(rootApp.interaction.artifacts.focusScopes.some((scope) => scope.modal === true), false);

// Clipboard: fake streams are not a physical terminal, so the receipt refuses
// the write instead of claiming OSC 52 reached a terminal.
const rootCopy = await rootApp.clipboard.write("copied");
assert.equal(rootCopy.ok, false);
assert.ok(
  rootCopy.code === "SYTUI_CLIPBOARD_UNAVAILABLE" || rootCopy.code === "SYTUI_CLIPBOARD_WRITE_FAILED",
  "root clipboard receipt: " + rootCopy.code,
);

// Resize: the React tree renders against the new viewport.
rootOutput.columns = 50;
rootOutput.rows = 20;
for (const listener of rootOutput.listeners.get("resize") ?? []) listener();
const rootResize = await rootApp.step();
assert.equal(rootResize.outcome, "events", "terminal resize was not read as an input event");
await rootApp.whenIdle();
assert.equal(rootApp.interaction.snapshot.viewport?.columns, 50);
assert.equal(rootViewports.at(-1), 50, "root rendered against the resized viewport");

assert.equal((await rootApp.close()).outcome, "closed");
process.stdout.write("sytui-pack: one React root verified startup focus, retired actions, dialog restore, clipboard receipt and resize\n");
`;
