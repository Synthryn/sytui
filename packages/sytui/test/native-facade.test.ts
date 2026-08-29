import { describe, expect, it, vi } from "vitest";

import {
  CapabilityLedger,
  decodeSemanticEventBatch,
  InputInteractionHost,
  InputParser,
  ModeLeaseManager,
  NodeTerminalHost,
  PLAIN_ADAPTER,
  ProbeBroker,
  SerializedWriter,
  TerminalSession,
  type NodeTerminalNativeInputIngress,
  type NodeHostWriteReceipt,
  type NodeHostTeardownScheduler,
  type InputInteractionArtifactSnapshot,
  type NativeAppliedCommit,
  type NativeCommitContext,
  type NativeInteractionGeometry,
  type NativeInputRecord,
  type NativeOutputWatermark,
  type NativeOutputChunk,
  type NativeSemanticEvent,
  type NativeSessionHandle,
  createNativeInteractionRouteBridge,
  type NativeCommitEvidence,
  type NativeCapabilitySnapshot,
  type NativeInteractionEvidence,
  type NativeInputAdmission,
  type SemanticEvent,
  type NodeTerminalHandle,
  type PlainRouteConfiguration,
  type WriterSink,
  type NativeOutputProfile,
  type NativeTerminalModes,
} from "@sytui/host-node";
import type { RouteEvidence } from "@sytui/spec";
import {
  CommandRegistry,
  createAccessibilitySnapshot,
  EventDispatcher,
  FocusManager,
  HitTester,
} from "@sytui/core";
import {
  attachNativeFacade,
  createNativeFacadeBridge,
  trackNativeRoot,
} from "../src/native-facade.ts";
import {
  admitNativeInput,
  feedNativeInput,
  routeNativeInput,
  routeNativeInputRecords,
  type PendingNativeInput,
} from "../src/native-facade-input.ts";
import { drainNativeFacadeOutput } from "../src/native-facade-output.ts";
import type {
  SytuiApp,
  SytuiAppSnapshot,
  SytuiCloseReport,
  SytuiInteraction,
  SytuiInteractionReceipt,
  SytuiRunReceipt,
  SytuiRenderContext,
  SytuiRenderRoot,
  SytuiStepReceipt,
} from "../src/facade-types.ts";
import type { AppSource, SytuiCellFrame, UIElement } from "../src/public-types.ts";
import { createCapabilityInspection } from "../src/capabilities.ts";

const element: UIElement = Object.freeze({
  kind: "view",
  key: null,
  props: Object.freeze({}),
  children: Object.freeze([]),
});
const NEVER = new Promise<void>(() => undefined);

function requireNativeIngress(
  ingress: NodeTerminalNativeInputIngress | null,
): NodeTerminalNativeInputIngress {
  if (ingress === null) throw new Error("native input ingress was not attached");
  return ingress;
}

function requireNativeOutputWatermark(
  watermark: NativeOutputWatermark | undefined,
): NativeOutputWatermark {
  if (watermark === undefined) throw new Error("native output watermark missing");
  return watermark;
}

class FakeNativeSession implements NativeSessionHandle {
  readonly commits: Uint8Array[] = [];
  readonly contexts: NativeCommitContext[] = [];
  readonly fedInput: Uint8Array[] = [];
  readonly resizes: Array<readonly [number, number]> = [];
  readonly output: Uint8Array[] = [];
  throwOnCommit = false;
  recoveryAdmission: "accept" | "throw" | "reject" = "accept";
  emitAppliedCommit = true;
  reuseCommitTransactions = false;
  delayNextCommit = false;
  failNextDrainWithRecovery = false;
  disposeError: Error | null = null;
  feedAdmission: { readonly count: number; readonly admissionId: string | null } | null = null;
  #events: NativeSemanticEvent[] = [];
  #wake: (() => void) | null = null;
  #input: Uint8Array[] = [];
  #delayedCommit: { readonly event: NativeSemanticEvent; readonly output: Uint8Array } | null =
    null;
  #disposed = false;
  #revision = 0;
  #lastApplied: NativeAppliedCommit | null = null;
  #failedCommitTransaction: string | null = null;
  #failedCommitRequiresRecovery = false;
  #disposeCalls = 0;

  dispose(): void {
    this.#disposeCalls += 1;
    this.#disposed = true;
    this.#wake = null;
    this.#delayedCommit = null;
    if (this.disposeError !== null) throw this.disposeError;
  }

  close(): void {
    this.dispose();
  }

  isDisposed(): boolean {
    return this.#disposed;
  }

  disposeCalls(): number {
    return this.#disposeCalls;
  }

  commit(bytes: Uint8Array) {
    return this.#commit(bytes);
  }

  commitWithContext(bytes: Uint8Array, context: NativeCommitContext) {
    return this.#commit(bytes, context);
  }

  #commit(bytes: Uint8Array, context?: NativeCommitContext) {
    if (this.throwOnCommit) throw new Error("native commit failed");
    if (context?.recoveryOfTransaction !== undefined) {
      if (this.recoveryAdmission === "throw") {
        throw new Error("native recovery admission failed");
      }
      if (this.recoveryAdmission === "reject") {
        return { accepted: false, transaction: "rejected", queued: 0, woke: false };
      }
    }
    this.commits.push(new Uint8Array(bytes));
    if (context !== undefined) this.contexts.push(context);
    this.#revision += 1;
    const transaction = this.reuseCommitTransactions ? "1" : String(this.#revision);
    const applied = this.emitAppliedCommit
      ? this.#appliedCommit(
          transaction,
          context ?? {
            sessionGeneration: "1",
            sceneRevision: "0",
            rootEpoch: "0",
            columns: 80,
            rows: 24,
          },
        )
      : undefined;
    if (applied !== undefined) this.#lastApplied = applied;
    const event: NativeSemanticEvent = {
      kind: "commit",
      transaction,
      nodeCount: 1,
      ...(applied === undefined ? {} : { applied }),
    };
    const output = Uint8Array.from([this.#revision]);
    if (this.delayNextCommit) {
      this.delayNextCommit = false;
      this.#delayedCommit = { event, output };
    } else {
      this.#events.push(event);
      this.output.push(output);
      this.#wake?.();
    }
    return { accepted: true, transaction, queued: 1, woke: true };
  }

  #appliedCommit(transaction: string, context: NativeCommitContext): NativeAppliedCommit {
    const bindings = context.targetBindings ?? [];
    const placements = bindings.map((binding, index) => {
      const rect = { column: 0, row: index, width: 1, height: 1 };
      return {
        node: binding.nativeNode,
        generation: binding.generation,
        owner: null,
        nativeNode: binding.nativeNode,
        nativeOwner: null,
        rect,
        contentRect: rect,
        clippedRect: rect,
        scrollExtent: { width: 1, height: 1 },
        scrollOffset: { columns: 0, rows: 0 },
        visible: true,
        isOverlay: false,
        zIndex: 0,
        sourceOrder: index,
      };
    });
    const geometry: NativeInteractionGeometry = {
      geometryHash: transaction,
      witness: { transaction, ...context },
      placements,
    };
    return {
      transaction,
      ...context,
      frame: context.frame ?? `native-${transaction}`,
      geometry,
    };
  }

  drainEvents(maximum: number) {
    if (this.failNextDrainWithRecovery) {
      this.failNextDrainWithRecovery = false;
      this.#failedCommitTransaction = this.#events[0]?.transaction ?? null;
      this.#failedCommitRequiresRecovery = this.#failedCommitTransaction !== null;
      this.#events.length = 0;
      this.output.length = 0;
      throw new Error("native output failed");
    }
    return this.#events.splice(0, maximum);
  }

  failedCommitTransaction(): string | null {
    const transaction = this.#failedCommitTransaction;
    this.#failedCommitTransaction = null;
    this.#failedCommitRequiresRecovery = false;
    return transaction;
  }

  failedCommitRequiresRecovery(): boolean {
    return this.#failedCommitRequiresRecovery;
  }

  pendingEvents(): number {
    return this.#events.length + (this.#delayedCommit === null ? 0 : 1);
  }

  pendingReadyEvents(): number {
    return this.#events.length;
  }

  feedInput(bytes: Uint8Array): number {
    this.fedInput.push(new Uint8Array(bytes));
    return 0;
  }

  feedInputWithAdmission(bytes: Uint8Array) {
    this.fedInput.push(new Uint8Array(bytes));
    return this.feedAdmission ?? { count: 0, admissionId: null };
  }

  drainInputEvents(maximum: number): Uint8Array {
    return this.#input.splice(0, maximum)[0] ?? new Uint8Array();
  }

  drainInputEventsWithProvenance(maximum: number) {
    const bytes = this.drainInputEvents(maximum);
    if (bytes.byteLength === 0) return { bytes, admissions: [] as readonly NativeInputAdmission[] };
    const batch = decodeSemanticEventBatch(bytes);
    const applied = this.#lastApplied;
    const context = applied ?? {
      transaction: "0",
      sceneRevision: "0",
      rootEpoch: "0",
    };
    return {
      bytes,
      admissions: batch.events.map((event, index) => ({
        sequence: event.sequence.toString(10),
        admissionId: `fixture-${index + 1}`,
        transaction: context.transaction,
        sceneRevision: context.sceneRevision,
        rootEpoch: context.rootEpoch,
      })),
    };
  }

  pendingInputEvents(): number {
    return this.#input.length;
  }

  resize(columns: number, rows: number) {
    this.resizes.push([columns, rows]);
    return { columns, rows, sequence: String(this.#revision + 1), woke: false };
  }

  drainOutput(_maximum: number): Uint8Array {
    return this.output.shift() ?? new Uint8Array();
  }

  pendingOutput(): number {
    return this.output.length;
  }

  lastFrameRevision(): string | null {
    return this.#revision === 0 ? null : String(this.#revision);
  }

  lastAppliedCommit(): NativeAppliedCommit | null {
    return this.#lastApplied;
  }

  diagnostics() {
    return {
      disposed: this.#disposed,
      pendingEvents: this.pendingEvents(),
      pendingInputEvents: this.#input.length,
      pendingOutputBytes: this.output.length,
      wakeCount: this.#revision,
      lastFrameRevision: this.lastFrameRevision(),
    };
  }

  setWakeHandler(handler: (() => void) | null): void {
    this.#wake = handler;
  }

  wakeCount(): number {
    return this.#revision;
  }

  enqueueInput(bytes: Uint8Array): void {
    this.#input.push(new Uint8Array(bytes));
    this.#wake?.();
  }

  releaseDelayedCommit(): void {
    const delayed = this.#delayedCommit;
    if (delayed === null) return;
    this.#delayedCommit = null;
    this.#events.push(delayed.event);
    this.output.push(delayed.output);
    this.#wake?.();
  }
}

interface MutableNativeOutputChunk {
  readonly bytes: Uint8Array;
  readonly transaction: string;
  readonly frame: string;
  readonly rootEpoch: string;
  offset: number;
}

class FramedFakeNativeSession extends FakeNativeSession {
  readonly #records: MutableNativeOutputChunk[] = [];

  override commit(bytes: Uint8Array) {
    return this.capture(() => super.commit(bytes));
  }

  override commitWithContext(bytes: Uint8Array, context: NativeCommitContext) {
    return this.capture(() => super.commitWithContext(bytes, context));
  }

  override dispose(): void {
    this.#records.length = 0;
    super.dispose();
  }

  override pendingOutput(): number {
    return this.#records.reduce(
      (total, record) => total + record.bytes.byteLength - record.offset,
      super.pendingOutput(),
    );
  }

  peekOutputWithProvenance(): NativeOutputChunk | null {
    const record = this.#records[0];
    if (record === undefined) return null;
    return {
      bytes: record.bytes.slice(record.offset),
      transaction: record.transaction,
      frame: record.frame,
      rootEpoch: record.rootEpoch,
      offset: record.offset,
      total: record.bytes.byteLength,
    };
  }

  drainOutputWithProvenance(maximum: number): NativeOutputChunk | null {
    const record = this.#records[0];
    if (record === undefined || maximum <= 0) return null;
    const count = Math.min(maximum, record.bytes.byteLength - record.offset);
    const chunk = {
      bytes: record.bytes.slice(record.offset, record.offset + count),
      transaction: record.transaction,
      frame: record.frame,
      rootEpoch: record.rootEpoch,
      offset: record.offset,
      total: record.bytes.byteLength,
    };
    record.offset += count;
    if (record.offset === record.bytes.byteLength) this.#records.shift();
    return chunk;
  }

  private capture<Return>(operation: () => Return): Return {
    const result = operation();
    const applied = this.lastAppliedCommit();
    const output = this.output.splice(0);
    if (applied === null) {
      this.output.push(...output);
      return result;
    }
    for (const bytes of output) {
      this.#records.push({
        bytes,
        transaction: applied.transaction,
        frame: applied.frame ?? `native-${applied.transaction}`,
        rootEpoch: applied.rootEpoch,
        offset: 0,
      });
    }
    return result;
  }
}

class AbortAfterNativeAdmissionSession extends FramedFakeNativeSession {
  onAdmission: (() => void) | null = null;

  override commit(bytes: Uint8Array) {
    const acknowledgement = super.commit(bytes);
    this.onAdmission?.();
    return acknowledgement;
  }

  override commitWithContext(bytes: Uint8Array, context: NativeCommitContext) {
    const acknowledgement = super.commitWithContext(bytes, context);
    this.onAdmission?.();
    return acknowledgement;
  }
}

interface ScriptedOutputStep {
  readonly peek: NativeOutputChunk;
  readonly drain: NativeOutputChunk | null;
}

class ScriptedFramedNativeSession extends FakeNativeSession {
  readonly #steps: readonly ScriptedOutputStep[];
  #step = 0;

  constructor(steps: readonly ScriptedOutputStep[]) {
    super();
    this.#steps = steps;
  }

  override pendingOutput(): number {
    return this.#steps
      .slice(this.#step)
      .reduce((total, step) => total + (step.peek.total - step.peek.offset), 0);
  }

  peekOutputWithProvenance(): NativeOutputChunk | null {
    return this.#steps[this.#step]?.peek ?? null;
  }

  drainOutputWithProvenance(_maximum: number): NativeOutputChunk | null {
    const step = this.#steps[this.#step];
    if (step === undefined) return null;
    this.#step += 1;
    return step.drain;
  }
}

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

interface NativeOutputHostFixture {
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
  const parser = new InputParser({ routeGeneration: route.routeGeneration });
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

function nativeInteractionArtifacts(): InputInteractionArtifactSnapshot {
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

function sourceFixture(listener: { current: (() => void) | null }): AppSource<null> {
  return {
    getSnapshot: () => null,
    subscribe: (next) => {
      listener.current = next;
      return () => {
        listener.current = null;
      };
    },
    render: () => element,
    dispose: () => {
      listener.current = null;
    },
  };
}

function sourceWithSubscribeFailure(error: Error): AppSource<null> {
  return {
    getSnapshot: () => null,
    subscribe: () => {
      throw error;
    },
    render: () => element,
    dispose: () => undefined,
  };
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
    source: sourceFixture(listener),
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
    spec: { contractId: "CellFrame", revision: "0.2" },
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
    keymap: null,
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

async function withTimeout<Value>(operation: Promise<Value>): Promise<Value> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("native run did not fail")), 100);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

describe("native public facade bridge", () => {
  it("commits source updates through one native session and closes cleanly", async () => {
    const listener = { current: null as (() => void) | null };
    const source = sourceFixture(listener);
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source,
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    expect(session.commits).toHaveLength(1);
    listener.current?.();
    await bridge.flush();
    expect(session.commits).toHaveLength(2);

    bridge.resize(40, 20);
    await bridge.flush();
    expect(session.resizes).toEqual([
      [80, 24],
      [40, 20],
    ]);
    expect(session.isDisposed()).toBe(false);
    await bridge.dispose();
    expect(session.isDisposed()).toBe(true);
    expect(bridge.disposed).toBe(true);
  });

  it("passes the negotiated native color profile without interaction artifacts", async () => {
    const session = new FakeNativeSession();
    const profile: NativeOutputProfile = {
      kind: "terminfo",
      name: "xterm-256color",
      colorDepth: "ansi256",
      noColor: false,
      osc8: true,
    };
    const capabilities: NativeCapabilitySnapshot = {
      routeGeneration: "1",
      evidence: [
        {
          feature: "sync-output",
          state: "observed",
          source: "probe",
          routeGeneration: "1",
          recognition: "confirmed",
          conflict: false,
        },
      ],
    };
    const modes: NativeTerminalModes = {
      alternateScreen: true,
      bracketedPaste: false,
      cursor: true,
      mouse: false,
    };
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      styleEnvironment: { colorDepth: "ansi16", noColor: true },
      profile,
      capabilitySnapshot: () => capabilities,
      modes,
    });

    await bridge.start();

    expect(session.contexts).toHaveLength(1);
    expect(session.contexts[0]).toMatchObject({
      sessionGeneration: "1",
      sceneRevision: "0",
      rootEpoch: "0",
      columns: 80,
      rows: 24,
      colorDepth: "ansi16",
      noColor: true,
      profile,
      capabilitySnapshot: capabilities,
      modes,
    });
    await bridge.dispose();
  });

  it("replays an artifact-less commit after uncertain native output", async () => {
    const listener = { current: null as (() => void) | null };
    const errors: unknown[] = [];
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onError: (error) => {
        errors.push(error);
      },
    });

    await bridge.start();
    session.failNextDrainWithRecovery = true;
    listener.current?.();
    await bridge.whenIdle();

    expect(session.commits).toHaveLength(3);
    expect(session.commits[2]).not.toEqual(session.commits[1]);
    expect(session.contexts[2]).toMatchObject({
      fullFrame: true,
      recoveryOfTransaction: "2",
    });
    expect(errors).toHaveLength(1);
    expect(bridge.lastError).toBe(null);
    expect(session.isDisposed()).toBe(false);
    await bridge.dispose();
  });

  it("preserves an output observer failure cause through facade startup", async () => {
    const observerFailure = new Error("native output correlation observer failed");
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onNativeOutputCorrelation: () => {
        throw observerFailure;
      },
    });

    const failure = await bridge.start().catch((error: unknown) => error);
    expect(failure).toMatchObject({
      cause: observerFailure,
      message: "native commit admission observer failed: native output correlation observer failed",
      name: "NativeCommitAdmissionObserverError",
    });
    expect(bridge.lastError).toBe(failure);
    await expect(bridge.waitForFailure()).rejects.toBe(failure);
    await bridge.dispose();
  });

  it.each(["throw", "reject"] as const)(
    "disposes every native facade resource after recovery admission %s",
    async (recoveryAdmission) => {
      const fixture = recoveryFacadeFixture(recoveryAdmission);

      await fixture.bridge.start();
      fixture.session.failNextDrainWithRecovery = true;
      fixture.listener.current?.();

      await expect(fixture.bridge.whenIdle()).rejects.toThrow(/recovery/iu);
      await Promise.allSettled([fixture.bridge.dispose(), fixture.bridge.dispose()]);

      expect(fixture.bridge.started).toBe(false);
      expect(fixture.bridge.disposed).toBe(true);
      expect(fixture.bridge.session).toBe(null);
      expect(fixture.session.isDisposed()).toBe(true);
      expect(fixture.session.disposeCalls()).toBe(1);
      expect(fixture.cancelPendingDispatches).toHaveBeenCalledTimes(1);
      expect(fixture.ingressEvents).toEqual(["attach", "stop", "remove"]);
      expect(fixture.listener.current).toBe(null);
    },
  );

  it("disposes every native facade resource after recovery publication fails", async () => {
    const fixture = recoveryFacadeFixture("accept");

    await fixture.bridge.start();
    const artifacts = fixture.interaction.artifacts;
    vi.spyOn(fixture.interaction, "artifacts", "get")
      .mockReturnValueOnce(artifacts)
      .mockReturnValueOnce(artifacts)
      .mockReturnValue(null);
    fixture.session.failNextDrainWithRecovery = true;
    fixture.listener.current?.();

    await expect(fixture.bridge.whenIdle()).rejects.toThrow(/publication|native target/iu);
    await Promise.allSettled([fixture.bridge.dispose(), fixture.bridge.dispose()]);

    expect(fixture.bridge.started).toBe(false);
    expect(fixture.bridge.disposed).toBe(true);
    expect(fixture.bridge.session).toBe(null);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(fixture.session.disposeCalls()).toBe(1);
    expect(fixture.cancelPendingDispatches).toHaveBeenCalledTimes(1);
    expect(fixture.ingressEvents).toEqual(["attach", "stop", "remove"]);
    expect(fixture.listener.current).toBe(null);
  });

  it("waits for native startup before disposing a pre-close bridge", async () => {
    const outputStarted = Promise.withResolvers<void>();
    const releaseOutput = Promise.withResolvers<void>();
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onOutput: async (bytes) => {
        outputStarted.resolve();
        await releaseOutput.promise;
        return nativeOutputReceipt(bytes, 1);
      },
    });

    const starting = bridge.start();
    await outputStarted.promise;
    const disposing = bridge.dispose();
    expect(session.isDisposed()).toBe(false);
    releaseOutput.resolve();

    await expect(starting).resolves.toBeUndefined();
    await expect(disposing).resolves.toBeUndefined();
    expect(session.isDisposed()).toBe(true);
  });

  it("rolls back every native resource when source subscription fails", async () => {
    const session = new FakeNativeSession();
    const failure = new Error("source subscription failed");
    const bridge = createNativeFacadeBridge({
      source: sourceWithSubscribeFailure(failure),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await expect(bridge.start()).rejects.toBe(failure);
    expect(session.isDisposed()).toBe(true);
    expect(bridge.session).toBe(null);
    expect(bridge.disposed).toBe(true);
  });

  it("drains output produced by a source-triggered native reconcile before idle", async () => {
    const listener = { current: null as (() => void) | null };
    const output: number[] = [];
    const watermarks: NativeOutputWatermark[] = [];
    const session = new FakeNativeSession();
    let outputSequence = 0;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onOutput: (bytes, watermark): NodeHostWriteReceipt => {
        const applied = requireNativeOutputWatermark(watermark);
        watermarks.push(applied);
        output.push(bytes.byteLength);
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
    });

    await bridge.start();
    listener.current?.();
    await bridge.whenIdle();

    expect(output).toEqual([1, 1]);
    expect(watermarks).toEqual([
      { transaction: "1", frame: "native-1", rootEpoch: "0" },
      { transaction: "2", frame: "native-2", rootEpoch: "0" },
    ]);
    expect(session.pendingOutput()).toBe(0);
  });

  it("does not resolve public idle before a delayed native commit completes", async () => {
    const listener = { current: null as (() => void) | null };
    const output: number[] = [];
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onOutput: (bytes, _watermark): NodeHostWriteReceipt => {
        output.push(...bytes.subarray(0, 1));
        return nativeOutputReceipt(bytes, output.length);
      },
    });

    await bridge.start();
    session.delayNextCommit = true;
    listener.current?.();
    const idle = bridge.whenIdle();
    let settled = false;
    void idle.then(
      () => {
        settled = true;
        return undefined;
      },
      () => {
        settled = true;
        return undefined;
      },
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(session.commits).toHaveLength(2);
    expect(session.pendingEvents()).toBe(1);
    expect(settled).toBe(false);

    session.releaseDelayedCommit();
    await idle;
    expect(output).toEqual([1, 2]);
    expect(session.pendingEvents()).toBe(0);
    await bridge.dispose();
  });

  it("refuses a legacy session when native output owns the physical writer", async () => {
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      nativeOutputAuthority: true,
      onOutput: (bytes, _watermark) => nativeOutputReceipt(bytes, 1),
    });

    await expect(bridge.start()).rejects.toMatchObject({
      code: "SYTUI_NATIVE_API_UNSUPPORTED",
    });
    expect(String(bridge.lastError)).toContain("framed native session API");
    expect(session.isDisposed()).toBe(true);
  });

  it("accumulates short framed output chunks before one physical write", async () => {
    const session = new ScriptedFramedNativeSession([
      {
        peek: outputChunk([0x41, 0x42, 0x43], 0),
        drain: outputChunk([0x41], 0),
      },
      {
        peek: outputChunk([0x42, 0x43], 1),
        drain: outputChunk([0x42], 1),
      },
      {
        peek: outputChunk([0x43], 2),
        drain: outputChunk([0x43], 2),
      },
    ]);
    const writes: Uint8Array[] = [];
    const watermarks: NativeOutputWatermark[] = [];

    await drainNativeFacadeOutput({
      onOutput: (bytes, watermark) => {
        writes.push(bytes);
        watermarks.push(requireNativeOutputWatermark(watermark));
        return nativeOutputReceipt(bytes, writes.length);
      },
      outputSequence: 0,
      session,
      setOutputSequence: () => undefined,
    });

    expect(writes).toEqual([Uint8Array.from([0x41, 0x42, 0x43])]);
    expect(watermarks).toEqual([{ transaction: "1", frame: "public-1", rootEpoch: "7" }]);
    expect(session.pendingOutput()).toBe(0);
  });

  it("does not physically write malformed framed output fragments", async () => {
    const malformed: readonly (readonly ScriptedOutputStep[])[] = [
      [
        {
          peek: outputChunk([0x41, 0x42], 0, 2),
          drain: outputChunk([0x41], 1, 2),
        },
      ],
      [
        {
          peek: outputChunk([0x41], 0, 2),
          drain: outputChunk([0x41], 0, 2),
        },
        {
          peek: outputChunk([0x42], 0, 2),
          drain: outputChunk([0x42], 0, 2),
        },
      ],
      [
        {
          peek: outputChunk([0x41], 0, 1),
          drain: outputChunk([0x42], 0, 1),
        },
      ],
    ];
    for (const steps of malformed) {
      const session = new ScriptedFramedNativeSession(steps);
      const writes: Uint8Array[] = [];
      await expect(
        drainNativeFacadeOutput({
          onOutput: (bytes, _watermark) => {
            writes.push(bytes);
            return nativeOutputReceipt(bytes, writes.length);
          },
          outputSequence: 0,
          session,
          setOutputSequence: () => undefined,
        }),
      ).rejects.toThrow(/framed output (?:chunk|record)/u);
      expect(writes).toEqual([]);
    }
  });

  it("keeps a later commit-framed output record behind its own watermark", async () => {
    const session = new FramedFakeNativeSession();
    session.commitWithContext(new Uint8Array(), nativeCommitContext("public-1", "7"));
    session.commitWithContext(new Uint8Array(), nativeCommitContext("public-2", "7"));
    const seen: NativeOutputWatermark[] = [];
    let sequence = 0;
    const drain = (watermark: NativeOutputWatermark): Promise<void> =>
      drainNativeFacadeOutput({
        onOutput: (bytes, outputWatermark) => {
          const applied = requireNativeOutputWatermark(outputWatermark);
          seen.push(applied);
          return nativeOutputReceipt(bytes, ++sequence);
        },
        outputSequence: sequence,
        session,
        setOutputSequence: (next) => {
          sequence = next;
        },
        watermark,
      });

    await drain({ transaction: "1", frame: "public-1", rootEpoch: "7" });
    expect(seen).toEqual([{ transaction: "1", frame: "public-1", rootEpoch: "7" }]);
    expect(session.pendingOutput()).toBe(1);

    await drain({ transaction: "2", frame: "public-2", rootEpoch: "7" });
    expect(seen).toEqual([
      { transaction: "1", frame: "public-1", rootEpoch: "7" },
      { transaction: "2", frame: "public-2", rootEpoch: "7" },
    ]);
    expect(session.pendingOutput()).toBe(0);
  });

  it("reports an unsettled watermark when a later output record is queued", async () => {
    const session = new ScriptedFramedNativeSession([
      {
        peek: outputChunk([0x42], 0, 1, {
          transaction: "2",
          frame: "public-2",
        }),
        drain: outputChunk([0x42], 0, 1, {
          transaction: "2",
          frame: "public-2",
        }),
      },
    ]);

    const earlier = await drainNativeFacadeOutput({
      onOutput: () => nativeOutputReceipt(Uint8Array.of(0x41), 1),
      outputSequence: 0,
      session,
      setOutputSequence: () => undefined,
      watermark: { transaction: "1", frame: "public-1", rootEpoch: "7" },
    });
    expect(earlier.watermarkSettled).toBe(false);

    const later = await drainNativeFacadeOutput({
      onOutput: (bytes) => nativeOutputReceipt(bytes, 1),
      outputSequence: 0,
      session,
      setOutputSequence: () => undefined,
      watermark: { transaction: "2", frame: "public-2", rootEpoch: "7" },
    });
    expect(later.watermarkSettled).toBe(true);
  });

  it("reuses the committed public root for source-triggered native reconciliation", async () => {
    const listener = { current: null as (() => void) | null };
    let renders = 0;
    const source = sourceFixture(listener);
    const renderingSource: AppSource<null> = {
      ...source,
      render: (): UIElement => {
        renders += 1;
        return element;
      },
    };
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: renderingSource,
      viewport: { columns: 80, rows: 24 },
      rootProvider: () => element,
      sessionFactory: () => session,
    });

    await bridge.start();
    listener.current?.();
    await bridge.whenIdle();

    expect(renders).toBe(0);
    await bridge.dispose();
  });

  it("waits for a committed root before applying delayed source and viewport work", async () => {
    const listener = { current: null as (() => void) | null };
    const source = sourceFixture(listener);
    const firstRoot = element;
    const secondRoot: UIElement = Object.freeze({ ...element, key: "second" });
    const frame: SytuiCellFrame = {
      spec: { contractId: "CellFrame", revision: "0.2" },
      frameId: "1",
      sceneRevision: "1",
      columns: 1,
      rows: 1,
      unicodeProfileHash: "1",
      themeProfileHash: "1",
      cursor: null,
      styles: [],
      links: [],
      spans: [],
      cells: [],
      frameHash: "1",
    };
    const tracked = trackNativeRoot(() => ({ frame }));
    const firstOutput = tracked.renderRoot(firstRoot, {
      ...renderContext,
      interaction: {
        ...renderContext.interaction,
        viewport: { columns: 80, rows: 24 },
      },
    });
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
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source,
      viewport: { columns: 80, rows: 24 },
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      interaction,
      sessionFactory: () => session,
    });
    firstOutput.onCommit?.();

    await bridge.start();
    expect(session.commits).toHaveLength(1);
    expect(session.lastAppliedCommit()?.frame).toBe("1");
    bridge.resize(40, 20);
    listener.current?.();
    await bridge.whenIdle();
    expect(session.commits).toHaveLength(1);
    expect(session.resizes).toEqual([[80, 24]]);

    const secondOutput = tracked.renderRoot(secondRoot, {
      ...renderContext,
      interaction: {
        ...renderContext.interaction,
        viewport: { columns: 40, rows: 20 },
      },
    });
    await bridge.whenIdle();
    expect(session.commits).toHaveLength(1);
    expect(session.resizes).toEqual([[80, 24]]);

    secondOutput.onCommit?.();
    await bridge.whenIdle();
    expect(session.commits).toHaveLength(2);
    expect(session.resizes).toEqual([
      [80, 24],
      [40, 20],
    ]);
    await bridge.dispose();
  });

  it("routes native input through the public interaction host", async () => {
    const commands = new CommandRegistry();
    const dispatcher = new EventDispatcher();
    const focus = new FocusManager();
    const hitTester = new HitTester();
    const commandsSeen: string[] = [];
    const interaction = new InputInteractionHost({
      commands,
      dispatcher,
      focus,
      hitTester,
      onCommand: (invocation) => {
        commandsSeen.push(invocation.commandId);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      interaction,
      routeGeneration: "native-1",
      sessionFactory: () => session,
    });

    await bridge.start();
    session.enqueueInput(encodedNativeKey());
    await bridge.flush();

    expect(commandsSeen).toEqual(["activate"]);
    await bridge.dispose();
    expect(session.isDisposed()).toBe(true);
  });

  it("does not publish interaction evidence when native application is unreported", async () => {
    const commandsSeen: string[] = [];
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onCommand: (invocation) => {
        commandsSeen.push(invocation.commandId);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const replaceArtifacts = vi.spyOn(interaction, "replaceArtifacts");
    const session = new FakeNativeSession();
    session.emitAppliedCommit = false;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      interaction,
      routeGeneration: "native-1",
      sessionFactory: () => session,
    });

    await expect(bridge.start()).rejects.toThrow("native facade startup failed");
    expect(String(bridge.lastError)).toContain(
      "native commit event is missing its applied witness",
    );
    expect(bridge.started).toBe(false);
    expect(session.isDisposed()).toBe(true);
    expect(replaceArtifacts).not.toHaveBeenCalled();
    expect(commandsSeen).toEqual([]);
    expect(replaceArtifacts).not.toHaveBeenCalled();
  });

  it("does not publish a delayed acknowledgement after native failure", async () => {
    const listener = { current: null as (() => void) | null };
    const outputStarted = Promise.withResolvers<void>();
    const releaseOutput = Promise.withResolvers<void>();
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
    const replaceArtifacts = vi.spyOn(interaction, "replaceArtifacts");
    const session = new FakeNativeSession();
    session.reuseCommitTransactions = true;
    let outputSequence = 0;
    let outputCompletions = 0;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture(listener),
      viewport: { columns: 80, rows: 24 },
      interaction,
      routeGeneration: "native-1",
      sessionFactory: () => session,
      onOutput: async (bytes, _watermark): Promise<NodeHostWriteReceipt> => {
        outputStarted.resolve();
        await releaseOutput.promise;
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
      onNativeOutputComplete: () => {
        outputCompletions += 1;
      },
    });

    const starting = bridge.start();
    await outputStarted.promise;
    listener.current?.();
    await expect(bridge.waitForFailure()).rejects.toThrow("admission transaction collision");

    releaseOutput.resolve();
    await expect(starting).rejects.toThrow("admission transaction collision");
    expect(outputCompletions).toBe(0);
    expect(replaceArtifacts).not.toHaveBeenCalled();
    expect(session.isDisposed()).toBe(true);
    expect(bridge.started).toBe(false);
  });

  it("bounds facade close when a native route callback never settles", async () => {
    vi.useFakeTimers();
    try {
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const interaction = new InputInteractionHost({
        commands: new CommandRegistry(),
        dispatcher: new EventDispatcher(),
        focus: new FocusManager(),
        hitTester: new HitTester(),
        onCommandAsync: async () => {
          entered.resolve();
          await release.promise;
        },
      });
      expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
        ok: true,
        value: true,
      });
      const session = new FakeNativeSession();
      const bridge = createNativeFacadeBridge({
        source: sourceFixture({ current: null }),
        viewport: { columns: 80, rows: 24 },
        interaction,
        routeGeneration: "native-1",
        sessionFactory: () => session,
      });
      const fixture = appFixture("closed");
      const attached = attachNativeFacade(fixture.app, bridge);

      await attached.start();
      session.enqueueInput(encodedNativeKey());
      await entered.promise;

      const closing = attached.close().catch((cause: unknown) => cause);
      await vi.advanceTimersByTimeAsync(50);
      const cause = await closing;
      expect(cause).toBeInstanceOf(Error);
      expect(String(cause)).toMatch(/callback completion is uncertain/u);
      expect(fixture.state()).toBe("closed");
      expect(session.isDisposed()).toBe(true);
      expect(bridge.session).toBe(null);

      const repeatedClose = attached.close().catch((error: unknown) => error);
      await expect(repeatedClose).resolves.toBe(cause);

      release.resolve();
      expect(session.isDisposed()).toBe(true);
      expect(bridge.session).toBe(null);
      await interaction.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("settles a physical feed only on its native admission id", async () => {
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
    const routeBridge = createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    expect(routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    const session = new FakeNativeSession();
    session.feedAdmission = { count: 1, admissionId: "2" };
    let pending: PendingNativeInput | null = null;
    const setPending = (next: PendingNativeInput | null): void => {
      pending = next;
    };
    const commit: NativeCommitEvidence = {
      acknowledged: true,
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      viewport: { columns: 80, rows: 24 },
    };
    const result = feedNativeInput(
      {
        session,
        routeBridge,
        pending: null,
        lastNativeCommit: commit,
        inputAdmissions: [],
        maxAdmissions: 8,
        setPending,
        rejectPending: (error: unknown): void => {
          throw error;
        },
      },
      Uint8Array.of(0x1b, 0x5b, 0x41),
    );
    expect(result).toBeInstanceOf(Promise);
    const pendingResult = Promise.resolve(result);
    const routeState = {
      routeBridge,
      get pending() {
        return pending;
      },
      inputAdmissions: [],
      consumeInterrupts: false,
      suppressNativeResize: undefined,
      setPending,
    };
    const revision = { major: 0, minor: 1 } as const;
    await routeNativeInput(routeState, { revision, events: [nativeInputKey(1n)] }, [
      {
        sequence: "1",
        admissionId: "1",
        transaction: "1",
        sceneRevision: "1",
        rootEpoch: "1",
      },
    ]);
    await routeNativeInput(routeState, { revision, events: [nativeInputKey(2n)] }, [
      {
        sequence: "2",
        admissionId: "2",
        transaction: "1",
        sceneRevision: "1",
        rootEpoch: "1",
      },
    ]);
    await expect(pendingResult).resolves.toMatchObject({ events: [{ type: "key" }] });
    expect(pending).toBe(null);
  });

  it("consumes a native resize echo without dispatching a second public resize", async () => {
    const resizes: Array<readonly [number, number]> = [];
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onResize: (event) => {
        resizes.push([event.columns, event.rows]);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const routeBridge = createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    expect(routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    await routeNativeInput(
      {
        routeBridge,
        pending: null,
        inputAdmissions: [],
        consumeInterrupts: false,
        suppressNativeResize: undefined,
        setPending: () => undefined,
      },
      {
        revision: { major: 0, minor: 1 },
        events: [{ kind: "resize", sequence: 1n, columns: 100, rows: 30 }],
      },
      [
        {
          sequence: "1",
          admissionId: "1",
          transaction: "1",
          sceneRevision: "1",
          rootEpoch: "1",
        },
      ],
    );
    expect(resizes).toEqual([]);
  });

  it("rejects native input when admission witnesses are missing or mismatched", async () => {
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
    const routeBridge = createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    expect(routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    const state = {
      routeBridge,
      pending: null,
      inputAdmissions: [],
      consumeInterrupts: false,
      suppressNativeResize: undefined,
      setPending: () => undefined,
    };
    const batch = {
      revision: { major: 0, minor: 1 },
      events: [nativeInputKey(1n)],
    } as const;

    await expect(routeNativeInput(state, batch)).rejects.toThrow(
      "native input arrived without a complete admission watermark",
    );
    await expect(
      routeNativeInput(state, batch, [
        {
          sequence: "2",
          admissionId: "1",
          transaction: "1",
          sceneRevision: "1",
          rootEpoch: "1",
        },
      ]),
    ).rejects.toThrow("native input admission sequence does not match its event");
  });

  it("enforces the native input admission budget before routing", () => {
    const session = new FakeNativeSession();
    const state = {
      session,
      routeBridge: null,
      pending: null,
      lastNativeCommit: null,
      inputAdmissions: [],
      maxAdmissions: 2,
      setPending: () => undefined,
      rejectPending: () => undefined,
    };
    for (const count of [-1, 3, 1.5, Number.NaN]) {
      expect(() => admitNativeInput(state, () => count)).toThrow(
        "native input admission count must be within 0..2",
      );
    }
    expect(admitNativeInput(state, () => 0)).toBeUndefined();
  });

  it("routes interleaved resize and signal records by their admission identifiers", async () => {
    const signals: string[] = [];
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onSignal: (event) => {
        signals.push(event.signal);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const routeBridge = createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    expect(routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    const session = new FakeNativeSession();
    session.feedAdmission = { count: 1, admissionId: "2" };
    const commit: NativeCommitEvidence = {
      acknowledged: true,
      transaction: "1",
      sessionGeneration: "1",
      sceneRevision: "1",
      rootEpoch: "1",
      viewport: { columns: 80, rows: 24 },
    };
    let pending: PendingNativeInput | null = null;
    const setPending = (next: PendingNativeInput | null): void => {
      pending = next;
    };
    const feed = feedNativeInput(
      {
        session,
        routeBridge,
        pending: null,
        lastNativeCommit: commit,
        inputAdmissions: [],
        maxAdmissions: 8,
        setPending,
        rejectPending: (error: unknown): void => {
          throw error;
        },
      },
      Uint8Array.of(0x1b, 0x5b, 0x41),
    );
    const records: readonly NativeInputRecord[] = [
      {
        sequence: "1",
        routeGeneration: "native-source",
        event: { type: "resize", columns: 100, rows: 30, routeGeneration: "native-source" },
        target: null,
      },
      {
        sequence: "2",
        routeGeneration: "native-source",
        event: { type: "signal", signal: "interrupt", routeGeneration: "native-source" },
        target: null,
      },
    ];
    const admissions = records.map((record, index) => ({
      sequence: record.sequence,
      admissionId: String(index + 1),
      transaction: "1",
      sceneRevision: "1",
      rootEpoch: "1",
    }));
    await routeNativeInputRecords(
      {
        routeBridge,
        get pending() {
          return pending;
        },
        inputAdmissions: [],
        consumeInterrupts: false,
        suppressNativeResize: undefined,
        setPending,
      },
      records,
      admissions,
    );

    await expect(feed).resolves.toMatchObject({ events: [{ type: "signal" }] });
    expect(signals).toEqual(["interrupt"]);
    expect(pending).toBe(null);
  });

  it("consumes alternate-layout Ctrl-C records before the key handler", async () => {
    const keys: string[] = [];
    const interaction = new InputInteractionHost({
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
      onKey: (event) => {
        keys.push(event.key);
      },
    });
    expect(interaction.replaceArtifacts(nativeInteractionArtifacts())).toEqual({
      ok: true,
      value: true,
    });
    const routeBridge = createNativeInteractionRouteBridge({
      interaction,
      sessionGeneration: "1",
      routeGeneration: "native-1",
    });
    expect(routeBridge.publish(nativeInputEvidence())).toEqual({ ok: true, value: true });
    const records = [
      nativeInputKeyRecord("1"),
      nativeInputKeyRecord("2", { key: "C", baseLayoutKey: undefined }),
      nativeInputKeyRecord("3", { key: "Control-c", modifiers: [] }),
      nativeInputKeyRecord("4", { modifiers: [] }),
      nativeInputKeyRecord("5", { eventType: "release" }),
      nativeInputKeyRecord("6", { baseLayoutKey: "d" }),
    ] as const;
    const admissions = records.map((record) => ({
      sequence: record.sequence,
      admissionId: `admission-${record.sequence}`,
      transaction: "1",
      sceneRevision: "1",
      rootEpoch: "1",
    }));

    await routeNativeInputRecords(
      {
        routeBridge,
        pending: null,
        inputAdmissions: [],
        consumeInterrupts: true,
        suppressNativeResize: undefined,
        setPending: () => undefined,
      },
      records,
      admissions,
    );

    expect(keys).toEqual(["a", "a"]);
  });

  it("attaches production host reads to native input admission", async () => {
    const session = new FakeNativeSession();
    let ingress: NodeTerminalNativeInputIngress | null = null;
    const ingressEvents: string[] = [];
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      inputIngressHost: {
        attachNativeInputIngress: (next: NodeTerminalNativeInputIngress): (() => void) => {
          ingress = next;
          ingressEvents.push("attach");
          return (): void => {
            ingressEvents.push("remove");
            ingress = null;
          };
        },
        stopNativeInputAdmissions: (): Promise<void> => {
          ingressEvents.push("stop");
          return Promise.resolve();
        },
      },
    });

    await bridge.start();
    const activeIngress = requireNativeIngress(ingress);
    const bytes = Uint8Array.of(0x1b, 0x5b, 0x41);
    await activeIngress.feedInput(bytes);
    await activeIngress.resize(100, 30);
    expect(session.fedInput).toEqual([bytes]);
    expect(session.resizes).toContainEqual([100, 30]);
    await bridge.dispose();
    expect(ingress).toBe(null);
    expect(ingressEvents).toEqual(["attach", "stop", "remove"]);
  });

  it("rejects idle and flush operations after a native commit failure", async () => {
    const listener = { current: null as (() => void) | null };
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    session.throwOnCommit = true;
    listener.current?.();
    await expect(bridge.whenIdle()).rejects.toThrow("native commit failed");
    await expect(bridge.flush()).rejects.toThrow("native commit failed");
  });

  it("closes the public app when native startup fails", async () => {
    const listener = { current: null as (() => void) | null };
    const session = new FakeNativeSession();
    session.throwOnCommit = true;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const fixture = appFixture("closed");

    const attached = attachNativeFacade(fixture.app, bridge);
    await expect(attached.start()).rejects.toThrow("native commit failed");
    expect(fixture.disposeCalls()).toBe(1);
    expect(fixture.state()).toBe("closed");
    expect(session.isDisposed()).toBe(true);
  });

  it("fails and closes a blocked public run after a background native failure", async () => {
    const listener = { current: null as (() => void) | null };
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture(listener),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const runStarted = Promise.withResolvers<void>();
    const fixture = appFixture("blocking", () => runStarted.resolve());
    const attached = attachNativeFacade(fixture.app, bridge);

    await attached.start();
    const running = attached.run();
    await runStarted.promise;
    session.throwOnCommit = true;
    listener.current?.();

    await expect(withTimeout(running)).rejects.toThrow("native commit failed");
    expect(fixture.disposeCalls()).toBe(1);
    expect(fixture.state()).toBe("closed");
    expect(session.isDisposed()).toBe(true);
  });

  it("surfaces native teardown failures instead of reporting disposal success", async () => {
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });

    await bridge.start();
    session.disposeError = new Error("native disposal failed");
    await expect(bridge.dispose()).rejects.toThrow("native disposal failed");
    expect(bridge.disposed).toBe(true);
  });

  it("joins native teardown before starting public cleanup", async () => {
    const order: string[] = [];
    const session = new FakeNativeSession();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
    });
    const fixture = appFixture("closed");
    const app: SytuiApp<null> = {
      ...fixture.app,
      close: async () => {
        order.push("app");
        return fixture.app.close();
      },
      dispose: async () => {
        order.push("app");
        return fixture.app.dispose();
      },
    };
    const originalDispose = bridge.dispose.bind(bridge);
    const dispose = vi.spyOn(bridge, "dispose").mockImplementation(async () => {
      order.push("bridge");
      await originalDispose();
    });

    await attachNativeFacade(app, bridge).close();

    expect(order).toEqual(["bridge", "app"]);
    dispose.mockRestore();
  });

  it("keeps the public host active while native disposal drains output", async () => {
    const session = new FakeNativeSession();
    const fixture = appFixture("closed");
    const outputStates: SytuiAppSnapshot["state"][] = [];
    let outputSequence = 0;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      sessionFactory: () => session,
      onOutput: (bytes, _watermark): NodeHostWriteReceipt => {
        outputStates.push(fixture.state());
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
    });
    const attached = attachNativeFacade(fixture.app, bridge);

    await attached.start();
    outputStates.length = 0;
    session.output.push(Uint8Array.of(0x5a));

    await attached.close();

    expect(outputStates).toEqual(["active"]);
    expect(fixture.state()).toBe("closed");
  });

  it("publishes a root only after the wrapped render commits", () => {
    const first = element;
    const second: UIElement = Object.freeze({ ...element, key: "second" });
    const frame: SytuiCellFrame = {
      spec: { contractId: "CellFrame", revision: "0.2" },
      frameId: "1",
      sceneRevision: "1",
      columns: 1,
      rows: 1,
      unicodeProfileHash: "1",
      themeProfileHash: "1",
      cursor: null,
      styles: [],
      links: [],
      spans: [],
      cells: [],
      frameHash: "1",
    };
    const renderFailure = new Error("render failed");
    let activeRenderRoot: SytuiRenderRoot = () => {
      return { frame };
    };
    const renderRoot: SytuiRenderRoot = (root, context) => activeRenderRoot(root, context);
    const tracked = trackNativeRoot(renderRoot);

    const firstOutput = tracked.renderRoot(first, renderContext);
    expect(tracked.rootProvider()).toBe(null);
    firstOutput.onCommit?.();
    expect(tracked.rootProvider()).toBe(first);

    activeRenderRoot = () => {
      throw renderFailure;
    };
    expect(() => tracked.renderRoot(second, renderContext)).toThrow("render failed");
    expect(tracked.rootProvider()).toBe(first);
  });

  it("cancels prepared correlations before a retry and does not restage on commit", () => {
    const first = element;
    const second: UIElement = Object.freeze({ ...element, key: "retry" });
    const frame: SytuiCellFrame = {
      spec: { contractId: "CellFrame", revision: "0.2" },
      frameId: "retry-frame",
      sceneRevision: "1",
      columns: 1,
      rows: 1,
      unicodeProfileHash: "1",
      themeProfileHash: "1",
      cursor: null,
      styles: [],
      links: [],
      spans: [],
      cells: [],
      frameHash: "1",
    };
    const tracked = trackNativeRoot(() => ({ frame }));
    const commits: Array<{ readonly phase: string; readonly epoch: bigint }> = [];
    tracked.subscribe((commit) => {
      commits.push({ phase: commit.phase, epoch: commit.epoch });
    });

    const firstOutput = tracked.renderRoot(first, renderContext);
    firstOutput.onPrepare?.();
    firstOutput.onPrepare?.();
    firstOutput.onAbort?.();
    firstOutput.onAbort?.();
    const retryOutput = tracked.renderRoot(second, renderContext);
    retryOutput.onPrepare?.();
    retryOutput.onCommit?.();

    expect(commits).toEqual([
      { phase: "prepared", epoch: 1n },
      { phase: "aborted", epoch: 1n },
      { phase: "prepared", epoch: 2n },
      { phase: "committed", epoch: 2n },
    ]);
    expect(tracked.rootProvider()).toBe(second);
  });

  it("stages a prepared root once and cancels it when publication aborts", async () => {
    const frame: SytuiCellFrame = {
      spec: { contractId: "CellFrame", revision: "0.2" },
      frameId: "bridge-frame",
      sceneRevision: "1",
      columns: 1,
      rows: 1,
      unicodeProfileHash: "1",
      themeProfileHash: "1",
      cursor: null,
      styles: [],
      links: [],
      spans: [],
      cells: [],
      frameHash: "1",
    };
    const tracked = trackNativeRoot(() => ({ frame }));
    const staged: Array<{ readonly frame: string; readonly rootEpoch: string }> = [];
    const canceled: Array<{ readonly frame: string; readonly rootEpoch: string }> = [];
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootCommitSource: tracked,
      onNativeRootPrepared: (correlation) => staged.push(correlation),
      onNativeRootAborted: (correlation) => canceled.push(correlation),
    });
    const output = tracked.renderRoot(element, renderContext);

    output.onPrepare?.();
    output.onCommit?.();
    expect(staged).toEqual([{ frame: "bridge-frame", rootEpoch: "1" }]);
    expect(canceled).toEqual([]);

    const abortedOutput = tracked.renderRoot(element, renderContext);
    abortedOutput.onPrepare?.();
    abortedOutput.onAbort?.();
    expect(staged).toEqual([
      { frame: "bridge-frame", rootEpoch: "1" },
      { frame: "bridge-frame", rootEpoch: "2" },
    ]);
    expect(canceled).toEqual([{ frame: "bridge-frame", rootEpoch: "2" }]);
    await bridge.dispose();
  });

  it("unwinds the wrapped preparation when native staging fails", () => {
    const preparationFailure = new Error("native staging failed");
    let prepareCalls = 0;
    let abortCalls = 0;
    const phases: string[] = [];
    const tracked = trackNativeRoot(() => ({
      frame: nativeFrame("prepare-failure"),
      onPrepare: () => {
        prepareCalls += 1;
      },
      onAbort: () => {
        abortCalls += 1;
      },
    }));
    tracked.subscribe((commit) => {
      phases.push(commit.phase);
      throwForCommitPhase(commit.phase, "prepared", preparationFailure);
    });
    const output = tracked.renderRoot(element, renderContext);

    expect(() => output.onPrepare?.()).toThrow(preparationFailure);
    output.onAbort?.();
    expect(prepareCalls).toBe(1);
    expect(abortCalls).toBe(1);
    expect(phases).toEqual(["prepared", "aborted"]);
  });

  it("does not abort a published root when a commit listener fails", () => {
    const commitFailure = new Error("native commit observer failed");
    let abortCalls = 0;
    let commitCalls = 0;
    const root = Object.freeze({ ...element, key: "committed" });
    const tracked = trackNativeRoot(() => ({
      frame: nativeFrame("commit-failure"),
      onAbort: () => {
        abortCalls += 1;
      },
      onCommit: () => {
        commitCalls += 1;
      },
    }));
    tracked.subscribe((commit) => {
      throwForCommitPhase(commit.phase, "committed", commitFailure);
    });
    const output = tracked.renderRoot(root, renderContext);

    output.onPrepare?.();
    expect(() => output.onCommit?.()).toThrow(commitFailure);
    output.onAbort?.();
    expect(commitCalls).toBe(1);
    expect(abortCalls).toBe(0);
    expect(tracked.rootProvider()).toBe(root);
  });

  it("restores the last committed root and discards output from an admitted abort", async () => {
    const first = Object.freeze({ ...element, key: "first" });
    const second = Object.freeze({ ...element, key: "second" });
    const firstFrame = nativeFrame("first-frame");
    const secondFrame = nativeFrame("second-frame");
    const artifacts = nativeInteractionArtifacts();
    const tracked = trackNativeRoot((root) => ({
      artifacts,
      frame: nativeFrameForRootKey(root.key, firstFrame, secondFrame),
    }));
    const firstOutput = tracked.renderRoot(first, renderContext);
    const session = new AbortAfterNativeAdmissionSession();
    const writes: Uint8Array[] = [];
    let outputSequence = 0;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      sessionFactory: () => session,
      onOutput: (bytes) => {
        writes.push(new Uint8Array(bytes));
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
    });
    firstOutput.onPrepare?.();
    firstOutput.onCommit?.();
    await bridge.start();

    const secondOutput = tracked.renderRoot(second, renderContext);
    session.onAdmission = () => {
      session.onAdmission = null;
      secondOutput.onAbort?.();
    };
    secondOutput.onPrepare?.();
    await bridge.whenIdle();

    expect(session.commits).toHaveLength(3);
    expect(writes).toEqual([Uint8Array.of(1), Uint8Array.of(3)]);
    expect(tracked.rootProvider()).toBe(first);
    await bridge.dispose();
  });

  it("keeps NodeTerminalHost native receipts contiguous across an admitted abort", async () => {
    const first = Object.freeze({ ...element, key: "first" });
    const second = Object.freeze({ ...element, key: "second" });
    const firstFrame = nativeFrame("first-frame");
    const secondFrame = nativeFrame("second-frame");
    const artifacts = nativeInteractionArtifacts();
    const tracked = trackNativeRoot((root) => ({
      artifacts,
      frame: nativeFrameForRootKey(root.key, firstFrame, secondFrame),
    }));
    const firstOutput = tracked.renderRoot(first, renderContext);
    const session = new AbortAfterNativeAdmissionSession();
    const fixture = createNativeOutputHost();
    fixture.host.enableNativeOutputAuthority();
    await fixture.host.open();
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      sessionFactory: () => session,
      nativeOutputAuthority: true,
      onOutput: async (bytes, watermark): Promise<NodeHostWriteReceipt> => {
        const receipt = await fixture.host.writeNativeOutput(bytes, watermark);
        fixture.receipts.push(receipt.session.targetFrameId);
        return receipt;
      },
      onNativeRootPrepared: fixture.host.stageNativeOutputCorrelation,
      onNativeRootAborted: fixture.host.cancelNativeOutputCorrelation,
      onNativeOutputReady: fixture.host.markNativeOutputReady,
      onNativeOutputCorrelation: fixture.host.bindNativeOutputCorrelation,
      onNativeOutputComplete: fixture.host.acknowledgeNativeOutput,
    });
    firstOutput.onPrepare?.();
    firstOutput.onCommit?.();
    await bridge.start();

    const secondOutput = tracked.renderRoot(second, renderContext);
    session.onAdmission = () => {
      session.onAdmission = null;
      secondOutput.onAbort?.();
    };
    secondOutput.onPrepare?.();
    await bridge.whenIdle();

    expect(session.commits).toHaveLength(3);
    expect(fixture.receipts).toEqual(["native-1", "native-2"]);
    expect(fixture.writes).toEqual([1, 3]);
    expect(tracked.rootProvider()).toBe(first);
    await bridge.dispose();
    await fixture.host.close();
  });

  it("skips a prepared root aborted before reconciliation", async () => {
    const first = Object.freeze({ ...element, key: "first" });
    const second = Object.freeze({ ...element, key: "second" });
    const firstFrame = nativeFrame("first-frame");
    const secondFrame = nativeFrame("second-frame");
    const artifacts = nativeInteractionArtifacts();
    const tracked = trackNativeRoot((root) => ({
      artifacts,
      frame: nativeFrameForRootKey(root.key, firstFrame, secondFrame),
    }));
    const firstOutput = tracked.renderRoot(first, renderContext);
    const session = new FramedFakeNativeSession();
    const writes: Uint8Array[] = [];
    let outputSequence = 0;
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootProvider: tracked.rootProvider,
      rootCommitSource: tracked,
      sessionFactory: () => session,
      onOutput: (bytes) => {
        writes.push(new Uint8Array(bytes));
        outputSequence += 1;
        return nativeOutputReceipt(bytes, outputSequence);
      },
    });
    firstOutput.onPrepare?.();
    firstOutput.onCommit?.();
    await bridge.start();

    const secondOutput = tracked.renderRoot(second, renderContext);
    secondOutput.onPrepare?.();
    secondOutput.onAbort?.();
    await bridge.whenIdle();

    expect(session.commits).toHaveLength(2);
    expect(writes).toEqual([Uint8Array.of(1), Uint8Array.of(2)]);
    expect(tracked.rootProvider()).toBe(first);
    await bridge.dispose();
  });

  it("cancels a retained prepared correlation during disposal", async () => {
    const tracked = trackNativeRoot(() => ({ frame: nativeFrame("dispose-frame") }));
    const canceled: Array<{ readonly frame: string; readonly rootEpoch: string }> = [];
    const bridge = createNativeFacadeBridge({
      source: sourceFixture({ current: null }),
      viewport: { columns: 80, rows: 24 },
      rootCommitSource: tracked,
      onNativeRootAborted: (correlation) => canceled.push(correlation),
    });
    const output = tracked.renderRoot(element, renderContext);
    output.onPrepare?.();

    await bridge.dispose();

    expect(canceled).toEqual([{ frame: "dispose-frame", rootEpoch: "1" }]);
  });
});
