import type { AbsoluteArtifactSnapshot } from "../src/host/absolute-artifacts.ts";
import { UNAVAILABLE_TERMINAL_PROGRESS } from "../src/terminal-services/progress.ts";
import { UNAVAILABLE_NOTIFY } from "../src/terminal-services/notify.ts";
import { UNAVAILABLE_PROGRAM_STATUS_SUPPORT } from "../src/terminal-services/program-status.ts";
import { UNAVAILABLE_TERMINAL_TITLE } from "../src/terminal-services/title.ts";
import { UNAVAILABLE_WRITE_SEQUENCE } from "../src/terminal-services/write-sequence.ts";
import { UNAVAILABLE_TERMINAL_COLORS } from "../src/terminal-services/terminal-colors.ts";
import { expect, vi } from "vitest";
import {
  CapabilityLedger,
  InputInteractionHost,
  TerminalInputDecoder,
  ModeLeaseManager,
  NodeTerminalHost,
  PLAIN_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  TerminalSession,
  type NodeHostWriteReceipt,
  type NodeHostTeardownScheduler,
  type NativeCommitContext,
  type NativeInteractionEvidence,
  type NativeInputRecord,
  type NativeOutputChunk,
  type SemanticEvent,
  type NodeTerminalHandle,
  type PlainRouteConfiguration,
  type WriterSink,
} from "../src/host/index.ts";
import type { RouteEvidence } from "../src/spec/index.ts";
import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { createAccessibilitySnapshot } from "../src/core/accessibility.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import { createElement, type ReactNode } from "react";
import { createNativeFacadeBridge, trackNativeRoot } from "../src/native-facade.ts";
import { createDirectAppAssembly } from "../src/direct-app-assembly.ts";
import type {
  SytuiApp,
  SytuiAppSnapshot,
  SytuiCloseReport,
  SytuiInteraction,
  SytuiInteractionReceipt,
  SytuiRunReceipt,
  SytuiRenderContext,
  SytuiFramedRenderOutput,
  SytuiRenderOutput,
  SytuiStepReceipt,
} from "../src/facade-types.ts";
import type { SytuiCellFrame, UIViewport } from "../src/public-types.ts";
import { createCapabilityInspection } from "../src/capabilities.ts";
import { UNAVAILABLE_CLIPBOARD } from "../src/terminal-services/clipboard.ts";
import type { FrameSource } from "../src/host-source.ts";
import { element, NEVER, FakeNativeSession } from "./native-facade-fake-session.ts";

function nativeOutputReceipt(
  bytes: Uint8Array,
  sequence: number,
  frameId = `native-${sequence}`,
): NodeHostWriteReceipt {
  return {
    probeError: null,
    probeReadiness: "not-requested",
    session: {
      transactionId: frameId,
      targetFrameId: frameId,
      outcome: "completed",
      acceptedByteOffset: bytes.byteLength,
      baselineFrameId: frameId,
      recoveryState: "none",
      state: "active",
      writer: {
        transactionId: frameId,
        outcome: "completed",
        acceptedByteOffset: bytes.byteLength,
        writerState: "idle",
        error: null,
      },
    },
  };
}

function throwForCommitPhase(phase: string, expected: string, error: Error): void {
  if (phase === expected) throw error;
}

function nativeFrameForRootKey(
  key: string | null,
  first: SytuiCellFrame,
  second: SytuiCellFrame,
): SytuiCellFrame {
  return key === "second" ? second : first;
}

export interface NativeOutputHostFixture {
  readonly host: NodeTerminalHost;
  readonly receipts: string[];
  readonly writes: number[];
}

function nativeOutputRoute(): RouteEvidence {
  return {
    routeId: "native-output-test",
    routeGeneration: "1",
    observedAt: "1",
    topology: [
      {
        kind: "terminal",
        name: "native-output-test",
        version: "0.1",
        configurationHash: "a".repeat(64),
      },
    ],
  };
}

function nativeOutputRouteConfiguration(route: RouteEvidence): PlainRouteConfiguration {
  return {
    kind: "plain",
    adapterVersion: "0.1",
    configurationRevision: "0.1",
    route,
    profile: { kind: "plain", revision: "0.1" },
  };
}

function createNativeOutputHost(): NativeOutputHostFixture {
  const route = nativeOutputRoute();
  const writes: number[] = [];
  const receipts: string[] = [];
  const sink: WriterSink = {
    write(bytes, offset) {
      writes.push(...bytes.subarray(offset));
      return { status: "accepted", acceptedBytes: bytes.byteLength - offset };
    },
  };
  const parser = new TerminalInputDecoder({ routeGeneration: route.routeGeneration });
  const session = new TerminalSession({
    parser,
    writer: new SerializedWriter(sink),
    modes: new ModeLeaseManager(),
    routeGeneration: route.routeGeneration,
    surfaceId: "native-output-test",
  });
  const capabilities = new CapabilityLedger({
    route: route.routeId,
    routeGeneration: route.routeGeneration,
  });
  const probes = new ProbeBroker({
    ledger: capabilities,
    parserLeases: {
      acquire(context) {
        return Object.freeze({ ...context, release: () => undefined });
      },
    },
    querySink: { send: () => undefined },
  });
  const handle: NodeTerminalHandle = {
    open: () => ({ outcome: "opened" }),
    read: () => ({ outcome: "eof" }),
    close: () => ({ outcome: "closed" }),
  };
  const scheduler: NodeHostTeardownScheduler = {
    schedule: () => ({ expired: NEVER, cancel: () => undefined }),
  };
  const host = new NodeTerminalHost({
    adapter: PLAIN_ADAPTER,
    route: nativeOutputRouteConfiguration(route),
    capabilities,
    probes,
    session,
    handle,
    clock: { now: () => 10 },
    teardown: { scheduler, timeoutMs: 100 },
  });
  return { host, receipts, writes };
}

function outputChunk(
  bytes: readonly number[],
  offset: number,
  total = 3,
  overrides: Readonly<Partial<NativeOutputChunk>> = {},
): NativeOutputChunk {
  return {
    bytes: Uint8Array.from(bytes),
    transaction: "1",
    frame: "public-1",
    rootEpoch: "7",
    offset,
    total,
    ...overrides,
  };
}

function nativeCommitContext(frame: string, rootEpoch: string): NativeCommitContext {
  return {
    sessionGeneration: "1",
    sceneRevision: frame,
    rootEpoch,
    columns: 80,
    rows: 24,
    frame,
  };
}

function nativeInteractionArtifacts(): AbsoluteArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: 1n,
    sessionGeneration: 1n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  const target = {
    nodeId: 1n,
    parentId: null,
    layer: "content" as const,
    visible: true,
    pointerEvents: "auto" as const,
    focusable: true,
    disabled: false,
  };
  return {
    accessibility: accessibility.value,
    bindings: [
      {
        id: "activate",
        title: "Activate",
        source: "focused-component",
        keyboardRoutes: [{ keys: [{ key: "Enter" }] }],
        pointerRoutes: [],
      },
    ],
    focusOrder: [1n],
    focusScopes: [{ id: "root", nodeIds: [1n] }],
    hitRegions: [
      {
        targetId: 1n,
        ownerId: 1n,
        rect: { column: 0, row: 0, width: 4, height: 2 },
        layer: "content",
        paintOrder: 0,
        visible: true,
        pointerEvents: "auto",
      },
    ],
    parents: [{ childId: 1n, parentId: null }],
    sceneRevision: "1",
    sessionGeneration: "1",
    targets: [target],
  };
}

function nativeInputEvidence(): NativeInteractionEvidence {
  return {
    sessionGeneration: "1",
    sceneRevision: "1",
    commit: {
      acknowledged: true,
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      viewport: { columns: 80, rows: 24 },
    },
    targets: [{ session: 1n, node: 1n, generation: 1n }],
  };
}

function nativeInputKey(sequence: bigint): Extract<SemanticEvent, { readonly kind: "key" }> {
  return {
    kind: "key",
    sequence,
    target: null,
    token: null,
    key: "Enter",
    text: null,
    modifiers: [],
    modifierBits: 0,
    phase: "press",
  };
}

type NativeInputKeyRecordEvent = Extract<NativeInputRecord["event"], { readonly type: "key" }>;

function nativeInputKeyRecord(
  sequence: string,
  overrides: Partial<NativeInputKeyRecordEvent> = {},
): NativeInputRecord {
  return {
    sequence,
    routeGeneration: "native-source",
    event: {
      type: "key",
      key: "a",
      modifiers: ["ctrl"],
      eventType: "press",
      baseLayoutKey: "C",
      routeGeneration: "native-source",
      ...overrides,
    },
    target: null,
  };
}

function encodedNativeKey(): Uint8Array {
  const text = new TextEncoder().encode("Enter");
  const bytes = new Uint8Array(10 + 1 + 8 + 1 + 1 + 8 + 4 + text.length + 1 + 2 + 1);
  const view = new DataView(bytes.buffer);
  bytes.set([0x53, 0x59, 0x54, 0x45]);
  view.setUint16(6, 1, true);
  view.setUint16(8, 1, true);
  let offset = 10;
  bytes[offset] = 1;
  offset += 1;
  view.setBigUint64(offset, 1n, true);
  offset += 8;
  bytes[offset] = 0;
  offset += 1;
  bytes[offset] = 1;
  offset += 1;
  view.setBigUint64(offset, 1n, true);
  offset += 8;
  view.setUint32(offset, text.length, true);
  offset += 4;
  bytes.set(text, offset);
  offset += text.length;
  bytes[offset] = 0;
  offset += 1;
  view.setUint16(offset, 0, true);
  offset += 2;
  bytes[offset] = 0;
  return bytes;
}

/** A real direct React source: its frames carry real native mutations and interaction artifacts. */
interface DirectSourceFixture {
  readonly source: FrameSource<null>;
  readonly rootCommitSource: ReturnType<typeof trackNativeRoot>;
  /** Settles once the application compiler exists: trees rendered before it mount after it. */
  readonly ready: Promise<void>;
  /** Renders `tree` (when given) into a frame left unprepared, for callers that stage publication themselves. */
  readonly render: (tree?: ReactNode, viewport?: UIViewport) => SytuiRenderOutput;
  /** Renders `tree` (when given) and runs one frame through prepare and commit. */
  readonly commit: (tree?: ReactNode, viewport?: UIViewport) => SytuiRenderOutput;
}

const FIXTURE_VIEWPORT: UIViewport = Object.freeze({ columns: 80, rows: 24 });
const FIXTURE_STYLE = Object.freeze({ theme: undefined, styleEnvironment: undefined });

function directSource(
  listener: { current: (() => void) | null },
  initial: ReactNode = createElement("text", null, "ready"),
  fixtureViewport: UIViewport = FIXTURE_VIEWPORT,
): DirectSourceFixture {
  const assembly = createDirectAppAssembly({});
  assembly.source.direct.bind({
    focusedNode: () => null,
    defaultFocusTarget: () => null,
    isInputBound: () => false,
    blur: () => undefined,
    focus: () => undefined,
    caretAt: () => null,
    nodeAt: () => null,
    style: () => FIXTURE_STYLE,
  });
  const tracked = trackNativeRoot(assembly.renderRoot);
  let started = false;
  const render = (tree?: ReactNode, viewport: UIViewport = fixtureViewport): SytuiRenderOutput => {
    const context: SytuiRenderContext = {
      ...renderContext,
      interaction: { ...renderContext.interaction, viewport },
    };
    if (tree !== undefined) assembly.render(tree);
    assembly.source.render(null, { viewport });
    return tracked.renderRoot(element, context);
  };
  const commit = (tree?: ReactNode, viewport?: UIViewport): SytuiRenderOutput => {
    const output = render(tree, viewport);
    output.onPrepare?.();
    output.onCommit?.();
    return output;
  };
  assembly.render(initial);
  const source: FrameSource<null> = {
    ...assembly.source,
    subscribe: (next) => {
      const unsubscribe = assembly.source.subscribe(next);
      listener.current = () => void commit();
      return () => {
        listener.current = null;
        unsubscribe();
      };
    },
    dispose: () => assembly.source.dispose(),
  };
  const rootCommitSource = Object.freeze({
    ...tracked,
    subscribe: (next: Parameters<typeof tracked.subscribe>[0]) => {
      const unsubscribe = tracked.subscribe(next);
      // The first frame exists once a facade listens, as a running host renders before it starts.
      if (!started) {
        started = true;
        commit();
      }
      return unsubscribe;
    },
  });
  return { source, rootCommitSource, ready: assembly.ready, render, commit };
}

function sourceFixture(listener: { current: (() => void) | null }): FrameSource<null> {
  return directSource(listener).source;
}

function sourceWithSubscribeFailure(error: Error): FrameSource<null> {
  const { source } = directSource({ current: null });
  return {
    ...source,
    subscribe: () => {
      throw error;
    },
    dispose: () => undefined,
  };
}

let fakeOutputSource: DirectSourceFixture | undefined;

/** One source allocates every fake root's transaction, so no two roots share one; ids start clear of host frame ids. */
function fakeOutputSourceFixture(): DirectSourceFixture {
  const fixture = directSource({ current: null });
  for (let skipped = 0; skipped < 1000; skipped += 1) {
    fixture.source.direct.transactionAllocator.allocate();
  }
  return fixture;
}

function fakeDirectOutput(
  extra: Omit<Partial<SytuiFramedRenderOutput>, "nativeOnly"> & {
    readonly nativeFrameId?: string;
  } = {},
): SytuiRenderOutput {
  const { source } = (fakeOutputSource ??= fakeOutputSourceFixture());
  const base = {
    artifacts: nativeInteractionArtifacts(),
    direct: {
      encoded: source.direct.emptyCommit(),
      changed: false,
      submitted: false,
      overlayPlan: () => null,
      restore: () => undefined,
    },
  };
  // A framed output carries its frame; a native-only one carries a frame id.
  const { frame, nativeFrameId, ...lifecycle } = extra;
  if (frame !== undefined) return { ...base, ...lifecycle, frame };
  return { ...base, ...lifecycle, nativeFrameId: nativeFrameId ?? "fixture", nativeOnly: true };
}

function recoveryFacadeFixture(recoveryAdmission: FakeNativeSession["recoveryAdmission"]) {
  const listener = { current: null as (() => void) | null };
  const interaction = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus: new FocusManager(),
    hitTester: new HitTester(),
  });
  expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
    ok: true,
    value: true,
  });
  const cancelPendingDispatches = vi.spyOn(interaction, "cancelPendingDispatches");
  const session = new FakeNativeSession();
  session.recoveryAdmission = recoveryAdmission;
  const ingressEvents: string[] = [];
  const bridge = createNativeFacadeBridge({
    ...directSource(listener),
    viewport: { columns: 80, rows: 24 },
    interaction,
    routeGeneration: "native-1",
    sessionFactory: () => session,
    inputIngressHost: {
      attachNativeInputIngress: (): (() => void) => {
        ingressEvents.push("attach");
        return (): void => {
          ingressEvents.push("remove");
        };
      },
      stopNativeInputAdmissions: (): Promise<void> => {
        ingressEvents.push("stop");
        return Promise.resolve();
      },
    },
  });
  return { bridge, cancelPendingDispatches, ingressEvents, interaction, listener, session };
}

const renderContext: SytuiRenderContext = {
  events: Object.freeze([]),
  interaction: {
    focusedNodeId: null,
    terminalFocused: true,
    viewport: null,
  },
  previousFrame: null,
  reason: "initial",
};

function nativeFrame(frameId: string): SytuiCellFrame {
  return {
    spec: { contractId: "CellFrame", revision: "0.6" },
    frameId,
    sceneRevision: frameId,
    columns: 1,
    rows: 1,
    unicodeProfileHash: "1",
    themeProfileHash: "1",
    cursor: null,
    styles: [],
    links: [],
    spans: [],
    cells: [],
    frameHash: frameId,
  };
}

function appFixture(
  runMode: "blocking" | "closed",
  runStarted?: () => void,
): {
  readonly app: SytuiApp<null>;
  readonly disposeCalls: () => number;
  readonly state: () => SytuiAppSnapshot["state"];
} {
  let state: SytuiAppSnapshot["state"] = "new";
  let disposals = 0;
  const closeReport: SytuiCloseReport = {
    finishedAtMs: null,
    issues: [],
    outcome: "closed",
    startedAtMs: null,
    steps: [],
  };
  const interactionReceipt: SytuiInteractionReceipt = {
    command: null,
    event: { type: "eof", routeGeneration: "1" },
    handled: false,
    keyboard: null,
    pointer: null,
    route: "ignored",
    targetId: null,
    terminalFocused: true,
    viewport: null,
  };
  const interaction: SytuiInteraction = {
    artifacts: null,
    snapshot: { focusedNodeId: null, terminalFocused: true, viewport: null },
    dispatch: () => ({ ok: true, value: interactionReceipt }),
    dispatchAsync: () => Promise.resolve({ ok: true, value: interactionReceipt }),
    dispatchBatchAsync: () => Promise.resolve([]),
    focus: () => ({ ok: true, value: null }),
    focusOnPublish: () => undefined,
  };
  const capabilities = createCapabilityInspection(
    new CapabilityLedger({ route: "direct", routeGeneration: "1", epoch: "1" }),
  );
  const snapshot = (): SytuiAppSnapshot => ({
    frameId: null,
    framesWritten: 0,
    inputEvents: 0,
    state,
  });
  const app = {
    get snapshot(): SytuiAppSnapshot {
      return snapshot();
    },
    interaction,
    capabilities,
    notify: UNAVAILABLE_NOTIFY,
    terminalTitle: UNAVAILABLE_TERMINAL_TITLE,
    writeSequence: UNAVAILABLE_WRITE_SEQUENCE,
    terminalProgress: UNAVAILABLE_TERMINAL_PROGRESS,
    programStatusSupport: UNAVAILABLE_PROGRAM_STATUS_SUPPORT,
    terminalColors: UNAVAILABLE_TERMINAL_COLORS,
    clipboard: {
      ...UNAVAILABLE_CLIPBOARD,
      write: () =>
        Promise.resolve({
          ok: false as const,
          code: "SYTUI_CLIPBOARD_UNAVAILABLE" as const,
          message: "test app has no terminal",
        }),
    },
    keymap: null,
    setKeymap: () => undefined,
    styleEnvironment: Object.freeze({}),
    get lastError(): unknown {
      return null;
    },
    start: (): Promise<SytuiAppSnapshot> => {
      state = "active";
      return Promise.resolve(snapshot());
    },
    step: (): Promise<SytuiStepReceipt> =>
      Promise.resolve({
        events: [],
        input: { error: null, events: [], outcome: "eof" },
        output: null,
        outcome: "eof",
      }),
    run: (): Promise<SytuiRunReceipt> => {
      if (runMode === "blocking") {
        runStarted?.();
        return new Promise<SytuiRunReceipt>(() => undefined);
      }
      state = "closed";
      return Promise.resolve({
        close: closeReport,
        error: null,
        framesWritten: 0,
        inputEvents: 0,
        outcome: "closed",
        signal: null,
        steps: 0,
      });
    },
    close: (): Promise<SytuiCloseReport> => {
      state = "closed";
      return Promise.resolve(closeReport);
    },
    invalidate: () => Promise.resolve(null),
    suspend: () => undefined,
    repaint: () => undefined,
    withTerminal: async (work) => work(),
    setMouseReporting: () => undefined,
    whenIdle: () => Promise.resolve(),
    dispose: (): Promise<SytuiCloseReport> => {
      disposals += 1;
      state = "closed";
      return Promise.resolve(closeReport);
    },
  } satisfies SytuiApp<null>;
  return {
    app,
    disposeCalls: () => disposals,
    state: () => state,
  };
}

export {
  appFixture,
  createNativeOutputHost,
  encodedNativeKey,
  nativeCommitContext,
  nativeFrame,
  nativeFrameForRootKey,
  nativeInputEvidence,
  nativeInputKey,
  nativeInputKeyRecord,
  nativeInteractionArtifacts,
  nativeOutputReceipt,
  outputChunk,
  recoveryFacadeFixture,
  renderContext,
  directSource,
  fakeDirectOutput,
  sourceFixture,
  sourceWithSubscribeFailure,
  throwForCommitPhase,
};
