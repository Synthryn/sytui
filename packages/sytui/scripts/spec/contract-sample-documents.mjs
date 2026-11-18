export function capabilitySnapshot() {
  return {
    routeGeneration: "1",
    evidence: [
      {
        feature: "mouse",
        state: "observed",
        source: "route-observation",
        routeGeneration: "1",
        recognition: "confirmed",
        conflict: false,
      },
    ],
  };
}

function style() {
  return {
    layout: {
      direction: "column",
      width: { kind: "auto" },
      height: { kind: "auto" },
      gap: 0,
      padding: 0,
      overflow: "visible",
      overflowX: "visible",
      overflowY: "visible",
      scrollbarWidth: 0,
    },
    paint: { foreground: "text", background: "canvas", emphasis: [] },
    interaction: { disabled: false, focusable: false, pointerEvents: "auto" },
  };
}

export function semantic(role, name, relationships = [], checked = null) {
  return {
    role,
    name,
    description: null,
    value: null,
    state: { checked, disabled: false, expanded: null, selected: false },
    relationships,
    live: "off",
    sensitive: false,
  };
}

export function sceneSnapshot() {
  return {
    spec: { contractId: "sytui.core", revision: "0.15" },
    sessionGeneration: "1",
    baseRevision: null,
    revision: "1",
    surfaces: [
      {
        id: "1",
        kind: "fullscreen",
        columns: 80,
        rows: 24,
        ownership: "entire-viewport",
      },
      { id: "2", kind: "virtual", columns: 40, rows: 10, ownership: "owned-region" },
    ],
    roots: [
      { surfaceId: "1", nodeId: "1" },
      { surfaceId: "2", nodeId: "5" },
    ],
    nodes: [
      {
        id: "1",
        kind: "View",
        children: ["2", "3"],
        props: { kind: "view", label: "main" },
        style: style(),
        semantics: semantic("application", "example application"),
        bindings: [],
        portalTarget: null,
      },
      {
        id: "2",
        kind: "Text",
        children: [],
        props: { kind: "text", text: "[x] Use cache", selectable: false },
        style: style(),
        semantics: semantic("checkbox", "Use cache", ["4"], true),
        bindings: [
          {
            actionId: "10",
            commandId: "cache.toggle",
            title: "toggle Use cache",
            disabled: false,
            keyboardRoutes: [{ keys: ["Enter"] }],
            pointerRoutes: [{ gesture: "activate", button: "primary" }],
          },
        ],
        portalTarget: null,
      },
      {
        id: "3",
        kind: "Portal",
        children: ["4"],
        props: { kind: "portal" },
        style: style(),
        semantics: null,
        bindings: [],
        portalTarget: "2",
      },
      {
        id: "4",
        kind: "Overlay",
        children: [],
        props: { kind: "overlay", layer: "modal" },
        style: style(),
        semantics: semantic("dialog", "Example dialog"),
        bindings: [],
        portalTarget: null,
      },
      {
        id: "5",
        kind: "View",
        children: [],
        props: { kind: "view", label: "overlay surface" },
        style: style(),
        semantics: semantic("region", "Overlay surface"),
        bindings: [],
        portalTarget: null,
      },
    ],
  };
}
const shaA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const shaB = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const shaC = "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc";

function resourceProfile() {
  return {
    profileId: "default",
    revision: "0.1",
    memoryBytes: 67108864,
    stackBytes: 1048576,
    executionMicros: 100000,
    hostCallMicros: 10000,
    messageBytes: 1048576,
    sceneNodes: 4096,
    sceneDepth: 128,
    pendingTasks: 32,
    eventsPerSecond: 1000,
    outputBytes: 1048576,
    terminalOperations: 4096,
    writeBoundaries: 65536,
    persistentStateBytes: 0,
    restartsPerMinute: 3,
  };
}

function routeEvidence() {
  return {
    routeId: "direct-test-route",
    routeGeneration: "1",
    observedAt: "10",
    topology: [
      {
        kind: "terminal",
        name: "memory-terminal",
        version: "0.1",
        configurationHash: shaA,
      },
    ],
  };
}

function semanticSnapshot() {
  return {
    spec: { contractId: "events", revision: "0.9" },
    sessionGeneration: "1",
    revision: "1",
    focusedNodeId: "1",
    selectedNodeIds: [],
    nodes: [
      {
        id: "1",
        parentId: null,
        semantics: semantic("button", "Open"),
        actionIds: ["10"],
      },
    ],
    trace: [
      {
        kind: "keyboard",
        sequence: "1",
        targetId: "1",
        key: "Enter",
        modifiers: ["super", "hyper"],
      },
      {
        kind: "action",
        sequence: "2",
        targetId: "1",
        actionId: "10",
        commandId: "dialog.open",
        inputRoute: "keyboard",
        outcome: "completed",
      },
      { kind: "pointer", sequence: "3", targetId: "1", gesture: "activate", column: 2, row: 1 },
      {
        kind: "action",
        sequence: "4",
        targetId: "1",
        actionId: "10",
        commandId: "dialog.open",
        inputRoute: "pointer",
        outcome: "completed",
      },
    ],
  };
}

function cellFrame() {
  return {
    spec: { contractId: "CellFrame", revision: "0.6" },
    frameId: "1",
    sceneRevision: "1",
    columns: 4,
    rows: 1,
    unicodeProfileHash: shaA,
    themeProfileHash: shaB,
    cursor: { column: 3, row: 0, visible: true, shape: "block" },
    styles: [{ id: "1", foreground: "text", background: "canvas", attributes: [] }],
    links: [],
    spans: [
      {
        id: "1",
        row: 0,
        startColumn: 0,
        width: 2,
        text: "\u754c",
        styleId: "1",
        linkId: null,
        semanticOwner: "2",
        hitOwner: "2",
        sourceStart: 0,
        sourceEnd: 1,
      },
      {
        id: "2",
        row: 0,
        startColumn: 3,
        width: 1,
        text: "!",
        styleId: "1",
        linkId: null,
        semanticOwner: "2",
        hitOwner: "2",
        sourceStart: 1,
        sourceEnd: 2,
      },
    ],
    cells: [
      { kind: "head", spanId: "1" },
      { kind: "continuation", spanId: "1", headOffset: 1 },
      { kind: "empty", styleId: "1", linkId: null },
      { kind: "head", spanId: "2" },
    ],
    frameHash: shaC,
  };
}

function terminalTransaction() {
  return {
    spec: { contractId: "TerminalTransaction", revision: "0.6" },
    transactionId: "1",
    baselineFrameId: null,
    targetFrameId: "1",
    routeEvidence: routeEvidence(),
    capabilitySnapshot: capabilitySnapshot(),
    resourceProfile: resourceProfile(),
    modeEpoch: "1",
    operations: [
      { kind: "cursor", column: 0, row: 0 },
      { kind: "text", text: "Hi" },
    ],
    encodedBase64: "SGk=",
    writeBoundaries: [1, 2],
    acceptedByteOffset: 2,
    writerState: "writerAccepted",
    recoveryState: "none",
    modeLeases: [
      { mode: "raw", count: 1, priorState: "disabled", targetState: "enabled", state: "acquired" },
    ],
    outcome: "completed",
  };
}

function accessibilitySnapshot() {
  return {
    spec: { contractId: "accessibility", revision: "0.8" },
    sessionGeneration: "1",
    revision: "1",
    focusedNodeId: "1",
    nodes: [
      {
        id: "1",
        parentId: null,
        role: "checkbox",
        name: "Use cache",
        description: null,
        value: null,
        state: { checked: true, disabled: false, expanded: null, selected: false },
        relationships: [],
        actions: ["activate", "focus"],
        textRange: null,
        bounds: { column: 0, row: 0, width: 4, height: 1, coordinateSpace: "surface-cells" },
        redacted: false,
      },
    ],
    textualProjection: [{ nodeId: "1", order: 0, text: "Use cache, checkbox" }],
    liveUpdates: [],
    fullResync: true,
  };
}

function accessibilityExtendedStateSnapshot() {
  const snapshot = accessibilitySnapshot();
  const [node] = snapshot.nodes;
  node.name = "Select all";
  node.state = {
    checked: "mixed",
    disabled: false,
    expanded: null,
    invalid: true,
    pressed: null,
    readOnly: false,
    required: true,
    selected: false,
  };
  snapshot.textualProjection[0].text = "Select all, checkbox";
  return snapshot;
}

function failureRecord() {
  return {
    code: "SYTUI_TASK_FAILED",
    class: "host-failure",
    operation: "task.run",
    severity: "error",
    retryability: "bounded",
    remedy: "retry the task after checking the extension state",
    terminalOutcome: "failed",
    contractId: "sytui.core",
    contractRevision: "0.15",
    instanceId: "1",
    correlationId: "1",
    generation: "1",
    traceId: "1",
    committedRevision: "1",
    cause: { kind: "error", name: "Error", messageLength: 19, redacted: true },
    redacted: true,
  };
}

function extensionManifest() {
  return {
    manifestRevision: "0.1",
    packageId: "@example/extension",
    artifactVersion: "1.0.0",
    artifactDigest: shaA,
    contractId: "sytui.core",
    contractRevision: "0.15",
    semanticHash: shaB,
    contributionId: "example.extension",
    displayName: "Example extension",
    extensionClass: "component",
    capabilityRequests: [{ capability: "task.timer", required: false, scope: "instance" }],
    resourceProfile: resourceProfile(),
    stateSchemaRevision: "0",
    platforms: ["any"],
    licenseExpression: "MIT",
    publisher: { name: "Example", source: "https://example.invalid/source" },
    provenanceDigest: null,
  };
}

function scenario() {
  return {
    spec: { contractId: "scenarios", revision: "0.6" },
    scenarioId: "keyboard-pointer-parity",
    contractHash: shaA,
    seed: "7",
    initialViewport: { columns: 80, rows: 24 },
    unicodeProfileHash: shaB,
    themeHash: shaC,
    routeEvidence: routeEvidence(),
    capabilitySnapshot: capabilitySnapshot(),
    events: [
      {
        kind: "input",
        sequence: "1",
        virtualTimeMicros: "0",
        inputId: "keyboard-activate",
        route: "keyboard",
        commandId: "dialog.open",
      },
      {
        kind: "input",
        sequence: "2",
        virtualTimeMicros: "1",
        inputId: "pointer-activate",
        route: "pointer",
        commandId: "dialog.open",
      },
      { kind: "close", sequence: "3", virtualTimeMicros: "2", reason: "normal" },
    ],
    expectedOutcome: "closed",
  };
}

function traceRecord() {
  return {
    spec: { contractId: "traces", revision: "0.6" },
    traceSchema: "0.1",
    contractHash: shaA,
    buildHash: shaB,
    sessionId: "1",
    runId: "1",
    sequence: "1",
    monotonicMicros: "10",
    semanticRevision: "1",
    frameId: "1",
    routeGeneration: "1",
    boundary: "writer",
    direction: "out",
    eventKind: "transaction",
    phase: "write",
    result: "completed",
    errorCode: null,
    viewport: { columns: 80, rows: 24 },
    capabilityProfileHash: shaA,
    unicodeProfileHash: shaB,
    themeHash: shaC,
    queueDepth: 0,
    bytesAttempted: 2,
    bytesAccepted: 2,
    droppedTraceRecords: 0,
  };
}

function benchmarkEnvironment() {
  return {
    environmentId: "linux-x64-reference",
    os: "Linux 6",
    architecture: "x64",
    cpu: "Reference CPU",
    memoryBytes: 17179869184,
    runtime: "Node 24",
    compiler: "TypeScript 7",
    powerPolicy: "performance",
    routeHash: shaA,
    artifactHash: shaB,
    clock: "monotonic",
  };
}

function benchmarkResult() {
  return {
    benchmarkRevision: "0.1",
    workloadId: "W00",
    environmentId: "linux-x64-reference",
    artifactHash: shaB,
    correctnessHash: shaC,
    status: "available",
    samples: 100,
    p50Micros: 1000,
    p95Micros: 2000,
    p99Micros: 3000,
    maxMicros: 4000,
    cpuMicros: 50000,
    allocations: 1000,
    rssBytes: 67108864,
    queuePeak: 1,
    bytes: 2,
    writeCalls: 1,
    changedCells: 2,
  };
}

export {
  accessibilityExtendedStateSnapshot,
  accessibilitySnapshot,
  benchmarkEnvironment,
  benchmarkResult,
  cellFrame,
  extensionManifest,
  failureRecord,
  resourceProfile,
  routeEvidence,
  scenario,
  semanticSnapshot,
  terminalTransaction,
  traceRecord,
};
