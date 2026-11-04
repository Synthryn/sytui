/**
 * Runs in the packed `sytui` consumer after the takeover contract, in the same
 * module scope (`assert`, `takeoverFacade`, `takeoverHost`, `PackedInput`, `PackedOutput`,
 * `createReactElement` are defined there). One React root hosts the whole
 * application; nothing here uses a native source.
 */
export const PACKED_REACT_ROOT_CONTRACT = String.raw`
const packedReact = await import("@sytui/react");
const { createActionRegistry } = await import("@sytui/jsx");
const { useState: useRootState } = await import("react");
const rootViewports = [];
const rootCalls = { remove: 0 };
let removeCommandId = "";

function PackedRootApplication() {
  const [removed, setRemoved] = useRootState(false);
  const [dialogOpen, setDialogOpen] = useRootState(false);
  rootViewports.push(packedReact.useRenderContext().viewport.columns);
  return createReactElement(
    "view",
    {},
    createReactElement(packedReact.Button, { id: 1n, label: "first", commandId: "packed.first", onAction: () => undefined }),
    removed
      ? null
      : createReactElement(packedReact.Button, {
          id: 2n,
          label: "removable",
          commandId: "packed.remove",
          onAction: (context) => {
            rootCalls.remove += 1;
            removeCommandId = context.commandId;
            setRemoved(true);
          },
        }),
    createReactElement(packedReact.Button, {
      id: 3n,
      label: "open",
      commandId: "packed.open",
      onAction: () => setDialogOpen(true),
    }),
    createReactElement(
      packedReact.Dialog,
      {
        id: 10n,
        open: dialogOpen,
        invokerId: 3n,
        dismissible: true,
        closeCommandId: "packed.close",
        onAction: () => setDialogOpen(false),
      },
      createReactElement(packedReact.Button, { label: "apply", commandId: "packed.apply" }),
    ),
  );
}

const rootInput = new PackedInput();
const rootOutput = new PackedOutput();
const rootRegistry = createActionRegistry();
const rootApp = takeoverHost.createHostedApp({
  actions: rootRegistry,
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
  interactionOptions: { defaultFocusTarget: () => 3n },
});
const rootKey = (key) => ({ key, modifiers: [], routeGeneration: "1", type: "key" });
assert.equal((await rootApp.start()).state, "active");
await rootApp.whenIdle();
// Startup focus: the application's default target wins over the first control.
assert.equal(rootApp.interaction.snapshot.focusedNodeId, 3n, "root startup focus");

// Disappearing control: activating it removes it; its action is refused afterwards.
assert.deepEqual(rootApp.interaction.focus(2n), { ok: true, value: 2n });
const removable = rootApp.interaction.artifacts.commandTargets.find((target) => target.nodeId === 2n);
assert.ok(removable, "root removable control has a command target");
assert.equal((await rootApp.interaction.dispatchAsync(rootKey("enter"))).value.handled, true);
await rootApp.whenIdle();
assert.equal(rootCalls.remove, 1);
assert.equal(rootApp.interaction.artifacts.targets.some((target) => target.nodeId === 2n), false);
assert.notEqual(rootApp.interaction.snapshot.focusedNodeId, 2n, "root focus left the removed control");
assert.equal(rootRegistry.getHandler(removeCommandId), undefined, "root removed control action is retired");
const lateRemove = await rootApp.interaction.dispatchAsync(rootKey("enter"));
assert.equal(rootCalls.remove, 1, "root stale action ran again (late dispatch ok=" + String(lateRemove.ok) + ")");

// Dialog invoker restore: Escape closes the dialog and returns focus to the invoker.
assert.deepEqual(rootApp.interaction.focus(3n), { ok: true, value: 3n });
assert.equal((await rootApp.interaction.dispatchAsync(rootKey("enter"))).value.handled, true);
await rootApp.whenIdle();
assert.ok(
  rootApp.interaction.artifacts.focusScopes.some((scope) => scope.modal === true),
  "root dialog opened a modal scope",
);
assert.equal((await rootApp.interaction.dispatchAsync(rootKey("escape"))).value.handled, true);
await rootApp.whenIdle();
assert.equal(rootApp.interaction.snapshot.focusedNodeId, 3n, "root dialog invoker restored");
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
const rootResize = await rootApp.interaction.dispatchAsync({ columns: 50, rows: 20, routeGeneration: "1", type: "resize" });
assert.equal(rootResize.ok, true);
await rootApp.whenIdle();
assert.equal(rootApp.interaction.snapshot.viewport?.columns, 50);
assert.equal(rootViewports.at(-1), 50, "root rendered against the resized viewport");

assert.equal((await rootApp.close()).outcome, "closed");
process.stdout.write("sytui-pack: one React root verified startup focus, retired actions, dialog restore, clipboard receipt and resize\n");
`;
