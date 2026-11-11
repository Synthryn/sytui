export const PACKED_TAKEOVER_CONTRACT = String.raw`

const takeoverFacade = await import(packageNames[0]);
const takeoverHost = await import([packageNames[0], "_internal/host"].join("/"));
const takeoverUi = await import([packageNames[0], "ui"].join("/"));
const { createElement: createReactElement, useSyncExternalStore: useExternalState } = await import("react");
const { useRenderContext: usePackedRenderContext } = await import("@sytui/react");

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
  ["startup-harness", takeoverHost, ["createHostedApp"]],
  ["model", takeoverFacade, ["createSytuiRenderRoot"]],
  ["transcript", takeoverUi, ["Transcript", "Markdown", "AgentStream"]],
  ["tools", takeoverUi, ["StructuredToolParts"]],
  ["approvals", takeoverUi, ["ApprovalQueue", "ApprovalQueueController"]],
  ["questions", takeoverUi, ["QuestionQueue", "QuestionQueueController"]],
  ["notifications", takeoverUi, ["Toast", "ToastStack", "StatusState"]],
  ["editor", takeoverUi, ["Editor", "DocumentEditor", "Input", "Composer"]],
  ["form", takeoverUi, ["FormField"]],
  ["failure", takeoverFacade, ["SytuiAppError"]],
  ["failure", takeoverUi, ["FailureState"]],
  ["images", takeoverUi, ["Image"]],
  ["components", takeoverFacade, ["Button", "Image", "Text", "TextField", "Input"]],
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

const mediaSource = takeoverUi.createMediaSource({ mimeType: "image/png", data: "AAAA" });
const mediaBounds = { columns: 8, rows: 3 };

const inputController = new takeoverUi.TextInputController({ value: "draft" });
const transcriptController = new takeoverUi.TranscriptController({
  entries: [{ id: "transcript-1", content: "**packed transcript**", kind: "markdown", role: "assistant" }],
});
const streamController = new takeoverUi.AgentStreamController({
  entries: [{ id: "stream-1", kind: "assistant", status: "running", content: "streaming" }],
});
const approvalController = new takeoverUi.ApprovalQueueController({
  instanceTokenFactory: () => "packed-approval-token",
  pending: [{ id: "approval-1", title: "run tests", risk: "medium", tool: "shell" }],
});
const questionController = new takeoverUi.QuestionQueueController({
  instanceTokenFactory: () => "packed-question-token",
  pending: [{
    id: "question-1",
    title: "choose a plan",
    questions: [{
      question: "Which plan?",
      header: "Plan",
      options: [
        { label: "safe", description: "bounded" },
        { label: "fast", description: "quick" },
      ],
      custom: false,
    }],
  }],
});
// Terminal bytes reach the focused control the way a real terminal delivers them.
async function typeBytes(app, input, bytes) {
  for (const listener of input.listeners.get("data") ?? []) listener(Buffer.from(bytes));
  const step = await app.step();
  assert.equal(step.outcome, "events", "terminal bytes were not read as input events");
  await app.whenIdle();
}

class PackedInput {
  columns = 80;
  isRaw = false;
  isTTY = true;
  rows = 24;
  listeners = new Map();
  rawModes = [];
  on(event, listener) {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
    return this;
  }
  removeListener(event, listener) {
    this.listeners.get(event)?.delete(listener);
    return this;
  }
  pause() { return this; }
  resume() { return this; }
  setRawMode(enabled) {
    this.rawModes.push(enabled);
    this.isRaw = enabled;
    return this;
  }
}

class PackedOutput {
  columns = 80;
  isTTY = true;
  rows = 24;
  listeners = new Map();
  writes = 0;
  on(event, listener) {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
    return this;
  }
  removeListener(event, listener) {
    this.listeners.get(event)?.delete(listener);
    return this;
  }
  write(_bytes) {
    this.writes += 1;
    return true;
  }
}

let lifecycleState = "ready";
let packedNotifications = [{ id: "notice-1", message: "packed notification", tone: "info" }];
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
      source: mediaSource,
    }),
  );
});
const takeoverApp = takeoverHost.createHostedApp({
  advanced: {
    environment: {
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    },
    input: packedInput,
    interrupts: { enabled: false },
    output: packedOutput,
    rawMode: true,
  },
  render: { defaultViewport: { columns: 80, rows: 24 } },
  element: takeoverElement,
});
const startedTakeover = await takeoverApp.start();
assert.equal(startedTakeover.state, "active");
assert.equal(startedTakeover.framesWritten, 1);
await takeoverApp.whenIdle();
assert.equal(takeoverApp.snapshot.framesWritten, startedTakeover.framesWritten, "startup settled");
assert.ok(packedOutput.writes > 0, "packed takeover emitted no frame");
const initialArtifacts = takeoverApp.interaction.artifacts;
assert.ok(initialArtifacts?.accessibility.nodes.some((node) => node.name === "sytui packed consumer"));
assert.equal(initialArtifacts?.accessibility.nodes.some((node) => node.name === "dynamic action"), false);
assert.equal(packedValue(transcriptController.append({ id: "transcript-2", content: "ready", role: "system" }), "transcript state").entries.length, 2);
assert.equal(packedValue(streamController.update("stream-1", { status: "completed" }), "agent stream state").activeId, null);
const approvalToken = approvalController.snapshot.pending[0]?.instanceToken;
assert.equal(packedValue(approvalController.approve("approval-1", approvalToken), "approval state").pending.length, 0);
const questionToken = questionController.snapshot.pending[0]?.instanceToken;
assert.equal(packedValue(questionController.reply("question-1", questionToken, [["safe"]]), "question state").pending.length, 0);
assert.equal(packedValue(inputController.dispatch({ kind: "command", commandId: "input.insert", text: " + state" }), "editor state").snapshot.value, "draft + state");
await takeoverApp.invalidate();
await typeBytes(takeoverApp, packedInput, "!");
assert.equal(editorChanges.at(-1), "draft + state!");
const resizeInput = await takeoverApp.interaction.dispatchAsync({ columns: 40, rows: 16, routeGeneration: "1", type: "resize" });
assert.equal(resizeInput.ok, true);
assert.equal(takeoverApp.interaction.snapshot.viewport?.columns, 40);
lifecycleState = "failed";
takeoverSource.setState(lifecycleState);
await takeoverApp.invalidate();
assert.equal(lastRenderedState, "failed");
const dynamicAction = takeoverApp.interaction.artifacts?.accessibility.nodes.filter((node) => node.name === "dynamic action");
assert.equal(dynamicAction?.length, 1);
assert.equal(takeoverApp.interaction.artifacts?.targets.some((target) => target.nodeId === BigInt(dynamicAction[0].id)), true);
lifecycleState = "recovered";
packedNotifications = [];
takeoverSource.setState(lifecycleState);
await takeoverApp.invalidate();
assert.equal(lastRenderedState, "recovered");
assert.equal(takeoverApp.snapshot.state, "active");
const takeoverClose = await takeoverApp.close();
assert.equal(takeoverClose.outcome, "closed");
assert.equal(takeoverApp.snapshot.state, "closed");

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
const formApp = takeoverHost.createHostedApp({
  advanced: {
    environment: {
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    },
    input: formInput,
    interrupts: { enabled: false },
    output: formOutput,
    rawMode: true,
  },
  element: formElement,
});
assert.equal((await formApp.start()).state, "active");
await formApp.whenIdle();
assert.equal(formFocus.first, true);
assert.equal(formFocus.second, false);
await typeBytes(formApp, formInput, "a");
assert.equal(formValues.first, "a");
assert.equal(formValues.second, "");
await typeBytes(formApp, formInput, "\t");
assert.equal(formFocus.first, false);
assert.equal(formFocus.second, true);
await typeBytes(formApp, formInput, "b");
assert.equal(formValues.first, "a");
assert.equal(formValues.second, "b");
assert.equal((await formApp.close()).outcome, "closed");

for (const viewport of [
  { columns: 120, rows: 32 },
  { columns: 80, rows: 24 },
  { columns: 40, rows: 16 },
  { columns: 20, rows: 16 },
]) {
  const input = new PackedInput();
  const output = new PackedOutput();
  let renders = 0;
  let firstViewport;
  const source = nativeState({ initialState: "viewport" });
  const element = sourceElement(source, (_state, context) => {
    renders += 1;
    firstViewport = context.viewport;
    return createReactElement(takeoverFacade.Text, null, String(firstViewport.columns));
  });
  const app = takeoverHost.createHostedApp({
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
    element,
  });
  output.columns = viewport.columns;
  output.rows = viewport.rows;
  const started = await app.start();
  assert.equal(started.state, "active");
  assert.deepEqual(firstViewport, viewport);
  // React renders once with the default viewport before the host reports the real one.
  assert.ok(renders <= 2, "viewport renders: " + String(renders));
  assert.equal((await app.close()).outcome, "closed");
}

assert.deepEqual(packedInput.rawModes, [true, false]);
assert.equal(inputController.dispose().ok, true);
assert.equal(inputController.dispatch({ kind: "command", commandId: "input.insert", text: "late" }).ok, false);

const recoveryInput = new PackedInput();
const recoveryOutput = new PackedOutput();
const recoverySource = nativeState({ initialState: "recovered" });
const recoveryElement = sourceElement(recoverySource, (state) =>
  createReactElement(takeoverFacade.Text, null, state),
);
const recoveryApp = takeoverHost.createHostedApp({
  advanced: {
    environment: {
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: "linux",
      rawModeAvailable: true,
      term: "xterm-256color",
    },
    input: recoveryInput,
    interrupts: { enabled: false },
    output: recoveryOutput,
    rawMode: true,
  },
  element: recoveryElement,
});
assert.equal((await recoveryApp.start()).state, "active");
assert.equal((await recoveryApp.close()).outcome, "closed");
assert.equal(recoveryApp.snapshot.state, "closed");

assert.equal(approvalController.dispose().ok, true);
assert.equal(questionController.dispose().ok, true);
assert.equal(streamController.dispose().ok, true);
assert.equal(transcriptController.dispose().ok, true);
process.stdout.write("sytui-pack: production-shaped takeover lifecycle verified\n");
`;
