export const PACKED_TAKEOVER_CONTRACT = String.raw`

const takeoverFacade = await import(packageNames[0]);
const { createElement: createReactElement, useSyncExternalStore: useExternalState } = await import("react");
const { useRenderContext: usePackedRenderContext } = takeoverFacade;

function nativeState(options) {
  let state = options.initialState;
  const listeners = new Set();
  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    setState(next) {
      if (Object.is(next, state)) return;
      state = next;
      for (const listener of listeners) listener();
    },
    dispose: () => listeners.clear(),
  };
}

function sourceElement(source, render) {
  function PackedSource() {
    const state = useExternalState(source.subscribe, source.getSnapshot);
    return render(state, usePackedRenderContext());
  }
  return createReactElement(PackedSource);
}

function packedValue(result, label) {
  assert.equal(result?.ok, true, label + ": " + (result?.error?.remedy ?? "no admission diagnostic"));
  return result.value;
}

function packedFailure(result, label) {
  assert.equal(result?.ok, false, label);
  assert.equal(result.error?.redacted, true, label + ": error crossed the public boundary");
  return result.error;
}

for (const [surface, module, names] of [
  ["startup", takeoverFacade, ["run"]],
  ["failure", takeoverFacade, ["SytuiAppError"]],
  ["components", takeoverFacade, ["Button", "Dialog", "DialogTrigger", "Image", "Modal", "Text", "TextField", "Input"]],
]) {
  for (const name of names) {
    assert.equal(typeof module[name], "function", surface + ": missing packed export " + name);
  }
}

for (const [surface, name] of [
  ["external-editor", "createSytuiExternalEditorAdapter"],
  ["rollback", "runSytuiTransaction"],
]) {
  assert.equal(typeof takeoverFacade[name], "function", surface + ": missing adapter bridge " + name);
}

for (const [surface, name] of [
  ["extensions", "createSytuiExtensionAdapter"],
  ["extensions", "loadComponentRunnerHandle"],
  ["physical-routes", "createSytuiPhysicalRoute"],
  ["mobile-accessibility", "createSytuiAccessibilityHost"],
  ["trusted-performance", "createSytuiPerformanceReceipt"],
]) {
  assert.equal(name in takeoverFacade, false, surface + ": deferred row invented a facade export");
}
assert.equal("Terminal" in takeoverFacade, false, "terminal ownership leaked as a singleton");
assert.equal("createSytuiRenderRoot" in takeoverFacade, false, "the legacy render root is not public");

const externalEditor = takeoverFacade.createSytuiExternalEditorAdapter((request) => ({
  outcome: "completed",
  content: request.content + "\npacked edit",
}));
packedFailure(
  await externalEditor.handoff({
    requestId: "bad\nrequest",
    filePath: "/tmp/packed-draft.md",
    content: "draft",
    mode: "open",
  }),
  "external editor malformed request",
);
const editorReceipt = packedValue(
  await externalEditor.handoff({
    requestId: "packed-editor-1",
    filePath: "/tmp/packed-draft.md",
    content: "draft",
    maxBytes: 256,
    mode: "save",
  }),
  "external editor handoff",
);
assert.equal(editorReceipt.outcome, "completed");
assert.equal(editorReceipt.content, "draft\npacked edit");
const failingExternalEditor = takeoverFacade.createSytuiExternalEditorAdapter(() => ({
  outcome: "failed",
  error: new Error("token=packed-secret"),
}));
const editorFailure = packedValue(
  await failingExternalEditor.handoff({
    requestId: "packed-editor-failure",
    filePath: "/tmp/packed-draft.md",
    content: "draft",
    mode: "open",
  }),
  "external editor failure receipt",
);
assert.equal(editorFailure.outcome, "failed");
assert.equal(editorFailure.error?.message.includes("packed-secret"), false);

const rollbackEvents = [];
const rolledBack = packedValue(
  await takeoverFacade.runSytuiTransaction({
    action: "settings.save",
    transactionId: "packed-transaction-1",
    execute: () => {
      throw new Error("password=packed-secret");
    },
    rollback: (context) => rollbackEvents.push(context.failure.message),
  }),
  "rollback transaction",
);
assert.equal(rolledBack.outcome, "rolled-back");
assert.equal(rolledBack.rollback, "completed");
assert.equal(rolledBack.error?.message.includes("packed-secret"), false);
assert.equal(rollbackEvents.length, 1);
const recoveredTransaction = packedValue(
  await takeoverFacade.runSytuiTransaction({
    action: "settings.save",
    transactionId: "packed-transaction-2",
    execute: () => "recovered",
  }),
  "recovered transaction",
);
assert.equal(recoveredTransaction.value, "recovered");

const mediaSource = { mimeType: "image/png", data: "AAAA" };
const mediaBounds = { columns: 8, rows: 3 };

const { EventEmitter: PackedEmitter } = await import("node:events");
const { setTimeout: packedSleep } = await import("node:timers/promises");

class PackedInput extends PackedEmitter {
  columns = 80;
  isRaw = false;
  isTTY = true;
  rows = 24;
  rawModes = [];
  pause() { return this; }
  resume() { return this; }
  setRawMode(enabled) {
    this.rawModes.push(enabled);
    this.isRaw = enabled;
    return this;
  }
}

class PackedOutput extends PackedEmitter {
  columns = 80;
  isTTY = true;
  rows = 24;
  chunks = [];
  write(bytes) {
    this.chunks.push(Buffer.from(bytes));
    return true;
  }
  text() {
    return Buffer.concat(this.chunks).toString("utf8").replace(/\u001b\[[0-?]*[ -/]*[@-~]/gu, "");
  }
}

async function until(predicate, label) {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (predicate()) return;
    await packedSleep(10);
  }
  assert.fail("packed takeover timed out waiting for " + label);
}

// The public run() on injected terminal streams: what a consumer application does.
function packedRun(element, input, output) {
  return takeoverFacade.run(element, {
    advanced: {
      environment: {
        inputIsTTY: true,
        noColor: false,
        outputIsTTY: true,
        platform: "linux",
        rawModeAvailable: true,
        term: "xterm-256color",
      },
      input,
      interrupts: { enabled: false },
      output,
      rawMode: true,
    },
  });
}

// Terminal bytes reach the focused control the way a real terminal delivers them.
async function typeBytes(input, bytes) {
  await until(() => input.listenerCount("data") > 0, "the terminal input subscription");
  input.emit("data", Buffer.from(bytes));
}

let lifecycleState = "ready";
let lastRenderedState = "";
const packedInput = new PackedInput();
const packedOutput = new PackedOutput();
const editorChanges = [];
const takeoverSource = nativeState({ initialState: lifecycleState });
const takeoverElement = sourceElement(takeoverSource, (state) => {
  lastRenderedState = state;
  return createReactElement(
    "view",
    { className: "flex-col", role: "group", "aria-label": "sytui packed consumer" },
    createReactElement(takeoverFacade.Text, null, "packed consumer " + state),
    createReactElement(
      takeoverFacade.TextField,
      { "aria-label": "message", defaultValue: "draft + state", onChange: (value) => editorChanges.push(value) },
      createReactElement(takeoverFacade.Input),
    ),
    createReactElement(takeoverFacade.Text, null, state === "failed" ? "recoverable failure" : "no failure"),
    state === "ready"
      ? null
      : createReactElement(takeoverFacade.Button, { id: "dynamic", onPress: () => undefined }, "dynamic action"),
    createReactElement(takeoverFacade.Image, {
      alt: "packed preview",
      bounds: mediaBounds,
      cellFallback: "packed fallback",
      source: mediaSource,
    }),
  );
});
const takeoverHandle = packedRun(takeoverElement, packedInput, packedOutput);
await until(() => packedOutput.text().includes("packed consumer ready"), "the first frame");
assert.equal(packedInput.rawModes[0], true, "raw mode was not entered at startup");
assert.equal(packedOutput.text().includes("dynamic action"), false);
await typeBytes(packedInput, "!");
await until(() => editorChanges.at(-1) === "draft + state!", "terminal input to reach the text field");
lifecycleState = "failed";
takeoverSource.setState(lifecycleState);
await until(
  () => packedOutput.text().includes("recoverable failure") && packedOutput.text().includes("dynamic action"),
  "the failed state frame",
);
assert.equal(lastRenderedState, "failed");
lifecycleState = "recovered";
takeoverSource.setState(lifecycleState);
// Differential rendering rewrites only the changed cells, so the unchanged "packed consumer " prefix is not re-emitted.
await until(() => packedOutput.text().includes("recovered"), "the recovered frame");
takeoverHandle.exit();
await takeoverHandle.waitUntilExit();
assert.deepEqual(packedInput.rawModes, [true, false], "raw mode was not restored on exit");

const formInput = new PackedInput();
const formOutput = new PackedOutput();
const formFocus = { first: false, second: false };
const formValues = { first: "", second: "" };
const formElement = createReactElement(
  "view",
  { className: "flex-col" },
  ...["first", "second"].map((name) =>
    createReactElement(
      takeoverFacade.TextField,
      {
        key: name,
        "aria-label": name,
        onChange: (value) => (formValues[name] = value),
        onFocusChange: (focused) => (formFocus[name] = focused),
      },
      createReactElement(takeoverFacade.Input),
    ),
  ),
);
const formHandle = packedRun(formElement, formInput, formOutput);
await until(() => formFocus.first, "initial focus on the first field");
assert.equal(formFocus.second, false);
await typeBytes(formInput, "a");
await until(() => formValues.first === "a", "the first field value");
assert.equal(formValues.second, "");
await typeBytes(formInput, "\t");
await until(() => formFocus.second && !formFocus.first, "Tab to move focus");
await typeBytes(formInput, "b");
await until(() => formValues.second === "b", "the second field value");
assert.equal(formValues.first, "a");
formHandle.exit();
await formHandle.waitUntilExit();

for (const viewport of [
  { columns: 120, rows: 32 },
  { columns: 80, rows: 24 },
  { columns: 40, rows: 16 },
  { columns: 20, rows: 16 },
]) {
  const input = new PackedInput();
  const output = new PackedOutput();
  output.columns = viewport.columns;
  output.rows = viewport.rows;
  let renders = 0;
  let firstViewport;
  const source = nativeState({ initialState: "viewport" });
  const element = sourceElement(source, (_state, context) => {
    renders += 1;
    firstViewport = context.viewport;
    return createReactElement(takeoverFacade.Text, null, String(firstViewport.columns));
  });
  const handle = packedRun(element, input, output);
  await until(() => firstViewport !== undefined, "the first render at " + viewport.columns + " columns");
  assert.deepEqual(firstViewport, viewport);
  await packedSleep(50);
  assert.equal(renders, 1, "viewport renders: " + String(renders));
  handle.exit();
  await handle.waitUntilExit();
}

process.stdout.write("sytui-pack: production-shaped takeover lifecycle verified\n");
`;
