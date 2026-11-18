import { expect, vi } from "vitest";
import {
  CapabilityLedger,
  decodeSemanticEventBatch,
  InputInteractionHost,
  TerminalInputDecoder,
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
  type NativeInteractionEvidence,
  type NativeInputRecord,
  type NativeOutputWatermark,
  type NativeOutputChunk,
  type NativeFrameSnapshot,
  type NativeSemanticEvent,
  type NativeSessionHandle,
  type NativeInputAdmission,
  type SemanticEvent,
  type NodeTerminalHandle,
  type PlainRouteConfiguration,
  type WriterSink,
} from "../src/host/index.ts";
import { decodeSliceMutationCommit } from "../src/jsx/index.ts";
import type { RouteEvidence } from "../src/spec/index.ts";
import { CommandRegistry } from "../src/core/interaction-commands.ts";
import { createAccessibilitySnapshot } from "../src/core/accessibility.ts";
import { EventDispatcher } from "../src/core/interaction-events.ts";
import { FocusManager } from "../src/core/interaction-focus.ts";
import { HitTester } from "../src/core/interaction-pointer.ts";
import { createElement, type ReactNode } from "react";
import type { DirectInstance } from "../src/react/index.ts";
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
import type { SytuiCellFrame, UIElement, UIViewport } from "../src/public-types.ts";
import { createCapabilityInspection } from "../src/capabilities.ts";
import type { FrameSource } from "../src/host-source.ts";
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

/** The native node ids of every mounted overlay root and its descendants. */
function overlayNodes(source: FrameSource<null>): string[] {
  const nodes: string[] = [];
  const visit = (instance: DirectInstance): void => {
    nodes.push(instance.handle.node.toString(10));
    for (const child of instance.children) visit(child);
  };
  for (const request of source.direct.overlays()) {
    for (const root of request.overlays.roots) visit(root);
  }
  return nodes;
}

/** The mutation transaction a real native session would admit: the batch's terminal commit. */
function commitTransaction(bytes: Uint8Array): string {
  const commit = decodeSliceMutationCommit(bytes).operations.find(
    (operation) => operation.kind === "commit",
  );
  if (commit === undefined || commit.kind !== "commit")
    throw new Error("native batch has no commit");
  return commit.transaction.toString(10);
}

class FakeNativeSession implements NativeSessionHandle {
  readonly headless: boolean;
  readonly commits: Uint8Array[] = [];
  readonly presented: string[] = [];
  readonly discarded: string[] = [];
  readonly #preparedOutput = new Map<string, Uint8Array>();
  #deferredPresentation = false;
  readonly contexts: NativeCommitContext[] = [];
  readonly fedInput: Uint8Array[] = [];
  readonly resizes: Array<readonly [number, number]> = [];
  readonly output: Uint8Array[] = [];
  throwOnCommit = false;
  recoveryAdmission: "accept" | "throw" | "reject" = "accept";
  emitAppliedCommit = true;
  appliedCommitFactory:
    | ((transaction: string, context: NativeCommitContext) => NativeAppliedCommit)
    | null = null;
  nativeFrameFactory:
    | ((transaction: string, context: NativeCommitContext) => NativeFrameSnapshot)
    | null = null;
  reuseCommitTransactions = false;
  /** Native nodes the reported geometry places beyond the target bindings (an overlay plan needs its roots placed). */
  placedNodes: () => readonly string[] = () => [];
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

  constructor(headless = false) {
    this.headless = headless;
  }

  dispose(): void {
    this.#disposeCalls += 1;
    this.#disposed = true;
    this.#wake = null;
    this.#delayedCommit = null;
    this.#preparedOutput.clear();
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

  deferPresentation(): void {
    this.#deferredPresentation = true;
  }

  presentCommit(transaction: string, discard: boolean): Promise<void> {
    const output = this.#preparedOutput.get(transaction);
    if (output === undefined) throw new Error("fixture presentation transaction is stale");
    this.#preparedOutput.delete(transaction);
    if (discard) this.discarded.push(transaction);
    else {
      this.presented.push(transaction);
      this.output.push(output);
    }
    return Promise.resolve();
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
    const transaction = this.reuseCommitTransactions ? "1" : commitTransaction(bytes);
    const appliedContext = context ?? {
      sessionGeneration: "1",
      sceneRevision: "0",
      rootEpoch: "0",
      columns: 80,
      rows: 24,
    };
    const applied = this.emitAppliedCommit
      ? (this.appliedCommitFactory?.(transaction, appliedContext) ??
        this.#appliedCommit(transaction, appliedContext))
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
      if (this.#deferredPresentation) this.#preparedOutput.set(transaction, output);
      else this.output.push(output);
      this.#wake?.();
    }
    return { accepted: true, transaction, queued: 1, woke: true };
  }

  #appliedCommit(transaction: string, context: NativeCommitContext): NativeAppliedCommit {
    const bound = (context.targetBindings ?? []).map(({ nativeNode, generation }) => ({
      nativeNode,
      generation,
    }));
    const extra = this.placedNodes().map((nativeNode) => ({ nativeNode, generation: "1" }));
    const placements = [...bound, ...extra].map((binding, index) => {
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
      ...(this.nativeFrameFactory === null
        ? {}
        : { nativeFrame: this.nativeFrameFactory(transaction, context) }),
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
      frameWarnings: [],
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
    if (this.#deferredPresentation)
      this.#preparedOutput.set(delayed.event.transaction, delayed.output);
    else this.output.push(delayed.output);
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

  override async presentCommit(transaction: string, discard: boolean): Promise<void> {
    await this.capture(() => super.presentCommit(transaction, discard));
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
    focus: () => undefined,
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

/** The source alone, for callers that publish their own roots. */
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

/** A fake root output that carries a real empty native commit and the fixture artifacts. */
function fakeDirectOutput(
  extra: Omit<Partial<SytuiFramedRenderOutput>, "nativeOnly"> & {
    readonly nativeFrameId?: string;
  } = {},
): SytuiRenderOutput {
  const { source } = (fakeOutputSource ??= fakeOutputSourceFixture());
  const base = {
    artifacts: nativeInteractionArtifacts(),
    direct: { encoded: source.direct.emptyCommit(), changed: false, submitted: false },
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
    clipboard: {
      write: () =>
        Promise.resolve({
          ok: false as const,
          code: "SYTUI_CLIPBOARD_UNAVAILABLE" as const,
          message: "test app has no terminal",
        }),
    },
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

export {
  AbortAfterNativeAdmissionSession,
  appFixture,
  createNativeOutputHost,
  element,
  encodedNativeKey,
  FakeNativeSession,
  FramedFakeNativeSession,
  nativeCommitContext,
  nativeFrame,
  nativeFrameForRootKey,
  nativeInputEvidence,
  nativeInputKey,
  nativeInputKeyRecord,
  nativeInteractionArtifacts,
  nativeOutputReceipt,
  nativeOutputRoute,
  nativeOutputRouteConfiguration,
  NEVER,
  outputChunk,
  recoveryFacadeFixture,
  requireNativeIngress,
  requireNativeOutputWatermark,
  renderContext,
  ScriptedFramedNativeSession,
  directSource,
  fakeDirectOutput,
  overlayNodes,
  sourceFixture,
  sourceWithSubscribeFailure,
  throwForCommitPhase,
  withTimeout,
};

export type { ScriptedOutputStep };
