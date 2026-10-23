export const PACKED_TAKEOVER_CONTRACT = String.raw`
import { createHash } from "node:crypto";
import { SYTUI_CORE_REVISION, serializeCanonicalJson, sha256Text } from "@sytui/spec";

const takeoverFacade = await import(packageNames[0]);
const takeoverUi = await import([packageNames[0], "ui"].join("/"));

function packedValue(result, label) {
  assert.equal(result?.ok, true, label + ": " + (result?.error?.remedy ?? "no admission diagnostic"));
  return result.value;
}

function packedFailure(result, label) {
  assert.equal(result?.ok, false, label);
  assert.equal(result.error?.redacted, true, label + ": error crossed the public boundary");
  return result.error;
}

function packedRunnerHandle(artifact, label) {
  return packedValue(takeoverFacade.loadComponentRunnerHandle(artifact), label);
}

for (const [surface, module, names] of [
  ["startup", takeoverFacade, ["createApp", "runApp"]],
  ["model", takeoverFacade, ["createAppSource", "createSytuiRenderRoot"]],
  ["transcript", takeoverUi, ["Transcript", "Markdown", "AgentStream"]],
  ["tools", takeoverUi, ["StructuredToolParts"]],
  ["approvals", takeoverUi, ["ApprovalQueue", "ApprovalQueueController"]],
  ["questions", takeoverUi, ["QuestionQueue", "QuestionQueueController"]],
  ["notifications", takeoverUi, ["Toast", "ToastStack", "StatusState"]],
  ["editor", takeoverUi, ["Editor", "DocumentEditor", "Input", "Composer"]],
  ["form", takeoverUi, ["FormField"]],
  ["failure", takeoverFacade, ["SytuiAppError"]],
  ["failure", takeoverUi, ["FailureState"]],
  ["images", takeoverUi, ["Image", "Media"]],
]) {
  for (const name of names) {
    assert.equal(typeof module[name], "function", surface + ": missing packed export " + name);
  }
}

for (const [surface, name] of [
  ["auth", "createSytuiAuthAdapter"],
  ["settings", "createSytuiSettingsSource"],
  ["settings", "createSytuiSettingsForm"],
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
  if (surface === "extensions") {
    assert.equal(typeof takeoverFacade[name], "function", surface + ": missing adapter bridge " + name);
  } else {
    assert.equal(name in takeoverFacade, false, surface + ": deferred row invented a facade export");
  }
}
assert.equal("Terminal" in takeoverFacade, false, "terminal ownership leaked as a singleton");

const extensionProfile = {
  profileId: "packed.component:0.1",
  revision: "0.1",
  memoryBytes: 64 * 1024 * 1024,
  stackBytes: 1024 * 1024,
  executionMicros: 1000,
  hostCallMicros: 500,
  messageBytes: 4096,
  sceneNodes: 8,
  sceneDepth: 8,
  pendingTasks: 2,
  eventsPerSecond: 8,
  outputBytes: 100000,
  terminalOperations: 0,
  writeBoundaries: 0,
  persistentStateBytes: 0,
  restartsPerMinute: 2,
};
const extensionArtifactSource = [
  "export default function createComponentRunner() {",
  "  return {",
  '    start: async () => ({ kind: "ready", memoryBytes: 1, imports: [] }),',
  '    turn: async () => ({ kind: "trap", trapCode: "unused" }),',
  "    stop: async () => undefined,",
  "    forceDispose: () => undefined,",
  "  };",
  "}",
  "",
].join("\n");
const extensionArtifactBytes = Buffer.from(extensionArtifactSource);
const extensionArtifactDigest = createHash("sha256").update(extensionArtifactBytes).digest("hex");
const extensionArtifact = {
  artifactBytes: extensionArtifactBytes.toString("base64"),
  artifactDigest: extensionArtifactDigest,
  semanticHash: "b".repeat(64),
  contractId: "sytui.core",
  contractRevision: SYTUI_CORE_REVISION,
  platform: process.platform === "win32" ? "windows" : process.platform,
  provenanceDigest: "c".repeat(64),
  publisher: { name: "Packed", source: "https://example.test" },
  imports: [],
};
const extensionManifest = {
  manifestRevision: "0.1",
  packageId: "packed.component",
  artifactVersion: "1.0.0",
  artifactDigest: extensionArtifactDigest,
  contractId: "sytui.core",
  contractRevision: SYTUI_CORE_REVISION,
  semanticHash: "b".repeat(64),
  extensionApi: ">=0.4 <0.5",
  contributionId: "packed.surface",
  installationId: "packed.install",
  instanceId: "packed.instance",
  displayName: "Packed component",
  extensionClass: "component",
  imports: [],
  capabilityRequests: [],
  resourceProfile: extensionProfile,
  stateSchemaRevision: "0",
  platforms: ["universal"],
  licenseExpression: "MIT",
  publisher: { name: "Packed", source: "https://example.test" },
  provenanceDigest: "c".repeat(64),
};
extensionArtifact.manifestDigest = sha256Text(serializeCanonicalJson(extensionManifest));
const extensionPolicy = {
  importAllowlist: [],
  supportedCapabilities: [],
  applicationCapabilities: [],
  userCapabilities: [],
  resourceLimits: extensionProfile,
  extensionApiVersion: "0.4",
  trustedArtifact: extensionArtifact,
};
const extensionExecutionGate = {
  run: async (_limitMicros, operation) => ({ kind: "completed", value: await operation() }),
};
const extensionMalformed = takeoverFacade.createSytuiExtensionAdapter({
  manifest: null,
  policy: null,
  runner: packedRunnerHandle(extensionArtifact, "extension malformed runner"),
  executionGate: extensionExecutionGate,
});
packedFailure(extensionMalformed, "extension malformed admission");
const extensionUnavailable = takeoverFacade.createSytuiExtensionAdapter({
  manifest: {
    ...extensionManifest,
    capabilityRequests: [{ capability: "task.timer", required: true, scope: "instance" }],
  },
  policy: extensionPolicy,
  runner: packedRunnerHandle(extensionArtifact, "extension unavailable runner"),
  executionGate: extensionExecutionGate,
});
const extensionUnavailableError = packedFailure(
  extensionUnavailable,
  "extension unavailable capability",
);
assert.equal(extensionUnavailableError.code, "SYTUI_COMPONENT_CAPABILITY_DENIED");
const extension = packedValue(
  takeoverFacade.createSytuiExtensionAdapter({
    manifest: extensionManifest,
    policy: extensionPolicy,
  runner: packedRunnerHandle(extensionArtifact, "extension runner"),
    executionGate: extensionExecutionGate,
  }),
  "extension admission",
);
assert.equal(packedValue(await extension.start(), "extension start").generation, "1");
packedFailure(
  await extension.dispatch({
    instanceId: "packed.instance",
    generation: "1",
    expectedRevision: null,
    payload: { command: "turn" },
  }),
  "extension turn",
);
assert.equal(packedValue(await extension.close(), "extension close").alreadyClosed, false);
packedFailure(
  await extension.dispatch({
    instanceId: "packed.instance",
    generation: "1",
    expectedRevision: null,
    payload: { command: "late" },
  }),
  "extension after close",
);

const unavailableAuth = takeoverFacade.createSytuiAuthAdapter();
packedFailure(
  await unavailableAuth.dispatch({ type: "login", requestId: "missing-handler" }),
  "auth without an application handler",
);
unavailableAuth.dispose();

const authEvents = [];
const auth = takeoverFacade.createSytuiAuthAdapter({
  onAction(action, snapshot) {
    const signedIn = action.type === "login";
    return {
      outcome: "completed",
      snapshot: {
        status: signedIn ? "signed-in" : "signed-out",
        principal: signedIn ? { id: "packed-user", label: "Packed User", provider: "local" } : null,
        revision: snapshot.revision + 1,
        error: null,
      },
    };
  },
});
const unsubscribeAuth = auth.subscribe((snapshot) => authEvents.push(snapshot));
assert.equal(packedValue(await auth.dispatch({ type: "login", requestId: "login-1" }), "auth login").outcome, "completed");
assert.equal(auth.snapshot.status, "signed-in");
assert.equal(authEvents.length, 1);
assert.equal(packedValue(await auth.dispatch({ type: "logout" }), "auth logout").outcome, "completed");
assert.equal(auth.snapshot.status, "signed-out");
unsubscribeAuth();
auth.dispose();
packedFailure(await auth.dispatch({ type: "login" }), "auth after teardown");

const settingsError = () => ({
  ok: false,
  error: {
    code: "PACKED_SETTINGS_INVALID",
    message: "settings value is invalid",
    remedy: "provide a boolean compact setting",
    redacted: true,
  },
});
const settings = takeoverFacade.createSytuiSettingsSource({
  codec: {
    parse(value) {
      if (typeof value !== "object" || value === null || typeof value.compact !== "boolean") {
        return settingsError();
      }
      return { ok: true, value: Object.freeze({ compact: value.compact }) };
    },
  },
  initialValues: { compact: false },
});
const settingRevisions = [];
const unsubscribeSettings = settings.subscribe((snapshot) => settingRevisions.push(snapshot.revision));
assert.equal(packedValue(settings.setValues({ compact: true }), "settings update").values.compact, true);
packedFailure(settings.setValues({ compact: "invalid" }), "settings malformed input");
const settingsForm = takeoverFacade.createSytuiSettingsForm({
  fields: [{
    key: "compact",
    kind: "boolean",
    label: "compact",
    parse: (input) => ({ ok: true, value: input === "true" }),
  }],
  onSubmit: async () => undefined,
  source: settings,
});
assert.equal(packedValue(settingsForm.setField("compact", "false"), "settings form field").values.compact, false);
assert.equal(packedValue(await settingsForm.submit(), "settings form submit").outcome, "completed");
assert.deepEqual(settingRevisions, [1, 2]);
unsubscribeSettings();
settings.dispose();
packedFailure(settings.setValues({ compact: true }), "settings after teardown");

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
const mediaHandoff = takeoverUi.createMediaCapabilityHandoff({
  capabilities: { images: true },
  acquire: (request) => ({
    id: "packed-media-1",
    protocol: request.protocol,
    release: () => {
      mediaReleaseCount += 1;
    },
  }),
});
let mediaReleaseCount = 0;
const mediaBounds = { columns: 8, rows: 3 };
const mediaLease = mediaHandoff.acquire(mediaSource, mediaBounds, "1");
assert.ok(mediaLease, "media host lease was not issued");
const nativeMedia = takeoverUi.Media({
  alt: "packed preview",
  bounds: mediaBounds,
  capabilities: mediaHandoff.capabilities,
  generation: "1",
  lease: mediaLease,
  source: mediaSource,
});
assert.equal(nativeMedia.children[0]?.kind, "custom-surface");
mediaLease.release();
assert.equal(mediaReleaseCount, 1);
const fallbackMedia = takeoverUi.Media({
  alt: "packed preview",
  bounds: mediaBounds,
  capabilities: mediaHandoff.capabilities,
  generation: "1",
  lease: mediaLease,
  source: mediaSource,
});
assert.equal(fallbackMedia.children[0]?.kind, "text");
const renderMediaLease = mediaHandoff.acquire(mediaSource, mediaBounds, "1");
assert.ok(renderMediaLease, "media render lease was not issued");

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
const takeoverSource = takeoverFacade.createAppSource({
  initialState: lifecycleState,
  render: (state) => {
    lastRenderedState = state;
    return takeoverUi.Panel({
      label: "sytui packed consumer",
      children: [
        takeoverUi.Text({ text: "packed consumer " + state }),
        takeoverUi.Text({ text: "auth " + auth.snapshot.status + " compact " + String(settings.snapshot.values.compact) }),
        takeoverUi.Editor({ id: 1n, controller: inputController, label: "message" }),
        takeoverUi.Transcript({ controller: transcriptController }),
        takeoverUi.Markdown({ source: "**markdown**" }),
        takeoverUi.AgentStream({ controller: streamController }),
        takeoverUi.StructuredToolParts({ entries: [{ id: "tool-1", kind: "tool", status: "running", content: "shell", tool: "shell" }] }),
        takeoverUi.ApprovalQueue({ controller: approvalController }),
        takeoverUi.QuestionQueue({ controller: questionController, columns: 80 }),
        takeoverUi.ToastStack({ items: packedNotifications, columns: 80 }),
        takeoverUi.StatusState({ kind: "loading", label: "loading", message: "loading state" }),
        takeoverUi.FailureState({ label: "failure", message: state === "failed" ? "recoverable failure" : "no failure" }),
        ...(state === "ready"
          ? []
          : [takeoverUi.Text({ id: 2n, text: "dynamic action", style: { interaction: { focusable: true } } })]),
        takeoverUi.Media({
          alt: "packed preview",
          bounds: mediaBounds,
          source: mediaSource,
          capabilities: mediaHandoff.capabilities,
          generation: "1",
          lease: renderMediaLease,
        }),
      ],
    });
  },
});
const takeoverApp = takeoverFacade.createApp({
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
  inputBinding: { controller: inputController, nodeId: 1n },
  render: { defaultViewport: { columns: 80, rows: 24 } },
  source: takeoverSource,
});
const startedTakeover = await takeoverApp.start();
assert.equal(startedTakeover.state, "active");
assert.equal(startedTakeover.framesWritten, 1);
assert.ok(packedOutput.writes > 0, "packed takeover emitted no frame");
const initialArtifacts = takeoverApp.interaction.artifacts;
assert.ok(initialArtifacts?.accessibility.nodes.some((node) => node.name === "sytui packed consumer"));
assert.equal(initialArtifacts?.targets.some((target) => target.nodeId === 2n), false);
assert.equal(packedValue(transcriptController.append({ id: "transcript-2", content: "ready", role: "system" }), "transcript state").entries.length, 2);
assert.equal(packedValue(streamController.update("stream-1", { status: "completed" }), "agent stream state").activeId, null);
const approvalToken = approvalController.snapshot.pending[0]?.instanceToken;
assert.equal(packedValue(approvalController.approve("approval-1", approvalToken), "approval state").pending.length, 0);
const questionToken = questionController.snapshot.pending[0]?.instanceToken;
assert.equal(packedValue(questionController.reply("question-1", questionToken, [["safe"]]), "question state").pending.length, 0);
assert.equal(packedValue(inputController.dispatch({ kind: "command", commandId: "input.insert", text: " + state" }), "editor state").snapshot.value, "draft + state");
await takeoverApp.invalidate();
const textInput = await takeoverApp.interaction.dispatchAsync({ routeGeneration: "1", text: "!", type: "text" });
assert.equal(textInput.ok, true);
assert.equal(textInput.value.handled, true);
await takeoverApp.whenIdle();
assert.equal(inputController.snapshot.value, "draft + state!");
const resizeInput = await takeoverApp.interaction.dispatchAsync({ columns: 40, rows: 16, routeGeneration: "1", type: "resize" });
assert.equal(resizeInput.ok, true);
assert.equal(takeoverApp.interaction.snapshot.viewport?.columns, 40);
lifecycleState = "failed";
takeoverSource.setState(lifecycleState);
await takeoverApp.invalidate();
assert.equal(lastRenderedState, "failed");
assert.equal(takeoverApp.interaction.artifacts?.targets.some((target) => target.nodeId === 2n), true);
lifecycleState = "recovered";
packedNotifications = [];
takeoverSource.setState(lifecycleState);
await takeoverApp.invalidate();
assert.equal(lastRenderedState, "recovered");
assert.equal(takeoverApp.snapshot.state, "active");
const takeoverClose = await takeoverApp.close();
assert.equal(takeoverClose.outcome, "closed");
assert.equal(takeoverApp.snapshot.state, "closed");

const firstFormController = new takeoverUi.TextInputController();
const secondFormController = new takeoverUi.TextInputController();
const firstFormRef = takeoverFacade.createInputRef(firstFormController);
const secondFormRef = takeoverFacade.createInputRef(secondFormController);
const formInput = new PackedInput();
const formOutput = new PackedOutput();
let formRenders = 0;
const formSource = takeoverFacade.createAppSource({
  initialState: null,
  render: () => {
    formRenders += 1;
    return takeoverUi.FormField({
      label: "packed fields",
      children: [
        firstFormRef.attach(takeoverUi.Input({ controller: firstFormController, label: "first" })),
        secondFormRef.attach(takeoverUi.Input({ controller: secondFormController, label: "second" })),
      ],
    });
  },
});
const formApp = takeoverFacade.createApp({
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
  source: formSource,
});
assert.equal((await formApp.start()).state, "active");
assert.equal(firstFormController.snapshot.focused, true);
assert.equal(secondFormController.snapshot.focused, false);
const formRendersBeforeEdit = formRenders;
const firstFormText = await formApp.interaction.dispatchAsync({ routeGeneration: "1", text: "a", type: "text" });
assert.equal(firstFormText.ok, true);
assert.equal(firstFormText.value.handled, true);
await formApp.whenIdle();
assert.equal(firstFormController.snapshot.value, "a");
assert.equal(secondFormController.snapshot.value, "");
assert.ok(formRenders > formRendersBeforeEdit, "attached FormField callback did not rerender");
const formTab = await formApp.interaction.dispatchAsync({ key: "tab", modifiers: [], routeGeneration: "1", type: "key" });
assert.equal(formTab.ok, true);
assert.equal(formTab.value.handled, true);
await formApp.invalidate();
assert.equal(firstFormController.snapshot.focused, false);
assert.equal(secondFormController.snapshot.focused, true);
const secondFormText = await formApp.interaction.dispatchAsync({ routeGeneration: "1", text: "b", type: "text" });
assert.equal(secondFormText.ok, true);
assert.equal(secondFormText.value.handled, true);
await formApp.whenIdle();
assert.equal(firstFormController.snapshot.value, "a");
assert.equal(secondFormController.snapshot.value, "b");
assert.equal((await formApp.close()).outcome, "closed");
assert.equal(firstFormController.dispose().ok, true);
assert.equal(secondFormController.dispose().ok, true);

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
  const source = takeoverFacade.createAppSource({
    initialState: "viewport",
    render: (_state, context) => {
      renders += 1;
      firstViewport = context?.viewport;
      return takeoverUi.Text({ text: String(firstViewport?.columns) });
    },
  });
  const app = takeoverFacade.createApp({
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
    source,
  });
  output.columns = viewport.columns;
  output.rows = viewport.rows;
  assert.equal((await app.start()).state, "active");
  assert.deepEqual(firstViewport, viewport);
  assert.equal(renders, 1);
  assert.equal((await app.close()).outcome, "closed");
}

assert.deepEqual(packedInput.rawModes, [true, false]);
renderMediaLease.release();
assert.equal(mediaReleaseCount, 2);
mediaHandoff.dispose();
assert.equal(inputController.dispose().ok, true);
assert.equal(inputController.dispatch({ kind: "command", commandId: "input.insert", text: "late" }).ok, false);

const recoveryInput = new PackedInput();
const recoveryOutput = new PackedOutput();
const recoverySource = takeoverFacade.createAppSource({
  initialState: "recovered",
  render: (state) => takeoverUi.Text({ text: state }),
});
const recoveryApp = takeoverFacade.createApp({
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
  source: recoverySource,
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
