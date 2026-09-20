import {
  createNativeSession,
  type NativeAppliedCommit,
  type NativeCommitAcknowledgement,
  type NativeCommitContext,
  type NativeInteractionGeometry,
  type NativeOutputChunk,
  type NativeSessionHandle,
  type NativeTargetBinding,
  type NativeOverlay,
} from "@sytui/host-node";
import {
  encodeSliceMutationBatch,
  SLICE_PROTOCOL_REVISION,
  type SliceHandle,
  type SliceMutation,
  type SlicePropertyValue,
} from "@sytui/jsx";
import type { JsonValue } from "@sytui/spec";

import { BenchmarkFailure, type BenchmarkCounters, type BenchmarkPhase } from "./benchmarks.ts";
import {
  attestedNativeArtifactHash,
  createNativeCompletionReceipt,
  projectNativeCompletionFrame,
  type NativeCompletionReceipt,
  type NativeCompletionProjection,
} from "./benchmarks-native-completion.ts";
import { waitForNativeReadyCount } from "./benchmarks-native-interaction.ts";

export interface NativeWorkloadExecution {
  readonly variant: string;
  readonly correctness: JsonValue;
  readonly completionEvidence?: JsonValue;
  readonly phases: Readonly<Record<BenchmarkPhase, number>>;
  readonly counters: BenchmarkCounters;
}
export interface MutableCounters {
  nodesVisited: number;
  cellsScanned: number;
  queuePeak: number;
  allocations: number;
  bytes: number;
  writeCalls: number;
  changedCells: number;
}

const NATIVE_MAX_OUTPUT_BYTES = 4_194_304;
const NATIVE_MAX_TREE_NODES = 8_191;
const NATIVE_MAX_BATCH_MUTATIONS = 4_095;
export const W02_NODE_COUNT = 5_000;
export const W02_MUTABLE_NODE_COUNT = W02_NODE_COUNT - 1;

interface NativeMutationBatch {
  readonly bytes: Uint8Array;
  readonly firstHandle: number;
  readonly lastHandle: number;
  readonly operationCount: number;
}

export function emptyPhases(): Record<BenchmarkPhase, number> {
  return {
    adapter: 0,
    admission: 0,
    composition: 0,
    interaction: 0,
    layout: 0,
    "native-completion": 0,
    "native-scheduling-wait": 0,
    "native-completion-drain": 0,
    "native-frame-projection": 0,
    "native-input": 0,
    "native-output": 0,
    unicode: 0,
  };
}

export function baseCounters(): MutableCounters {
  return {
    allocations: 0,
    bytes: 0,
    cellsScanned: 0,
    changedCells: 0,
    nodesVisited: 0,
    queuePeak: 0,
    writeCalls: 0,
  };
}

function boundedCount(value: number, label: string, minimum: number, maximum: number): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `${label} must be an integer from ${minimum} through ${maximum}`,
    );
  }
  return value;
}

export function phase<Value>(
  phases: Record<BenchmarkPhase, number>,
  name: BenchmarkPhase,
  nowMicros: () => number,
  work: () => Value,
): Value {
  const started = nowMicros();
  try {
    return work();
  } finally {
    phases[name] += Math.max(0, Math.round(nowMicros() - started));
  }
}

export function finish(
  variant: string,
  correctness: JsonValue,
  phases: Record<BenchmarkPhase, number>,
  counters: MutableCounters,
  completionEvidence?: JsonValue,
): NativeWorkloadExecution {
  return Object.freeze({
    counters: Object.freeze({ ...counters }),
    ...(completionEvidence === undefined ? {} : { completionEvidence }),
    correctness,
    phases: Object.freeze({ ...phases }),
    variant,
  });
}

export interface NativeWorkloadOutputReceipt {
  readonly transaction: string;
  readonly frame: string;
  readonly rootEpoch: string;
  readonly bytes: number;
  readonly total: number;
  readonly chunks: number;
}

export interface NativeWorkloadCommit {
  readonly acknowledgement: NativeCommitAcknowledgement;
  readonly applied: NativeAppliedCommit;
  readonly completionReceipt?: NativeCompletionReceipt;
  readonly nodeCount: number;
  readonly output: NativeWorkloadOutputReceipt | null;
}

export interface NativeCommitOptions {
  /** Collect attested fixed-size completion receipts for evidence workloads. */
  readonly completionReceipts?: boolean;
}

export type NativeCommitSession = Pick<
  NativeSessionHandle,
  | "artifactIdentity"
  | "commitWithContext"
  | "pendingEvents"
  | "pendingReadyEvents"
  | "drainEvents"
  | "pendingOutput"
  | "drainOutputWithProvenance"
>;

export interface NativeTreeSweep {
  readonly baseCommitCount: number;
  readonly commits: readonly NativeWorkloadCommit[];
  readonly requestedHandleRange: Readonly<{
    readonly first: number | null;
    readonly last: number | null;
  }>;
  readonly requestedMutations: number;
}

function nativeHandle(node: number): SliceHandle {
  return { generation: 1n, node: BigInt(node), session: 1n };
}

function nativeText(value: string): SlicePropertyValue {
  return { kind: "text", value };
}

function nativeInteger(value: number): SlicePropertyValue {
  return { kind: "integer", value: BigInt(value) };
}

function nativeStyle(handle: SliceHandle, name: string, value: SlicePropertyValue): SliceMutation {
  return { handle, kind: "set-style", name, value };
}

function nativeProperty(
  handle: SliceHandle,
  name: string,
  value: SlicePropertyValue,
): SliceMutation {
  return { handle, kind: "set-property", name, value };
}

function nativeBatch(operations: readonly SliceMutation[], transaction: number): Uint8Array {
  return encodeSliceMutationBatch({
    operations: Object.freeze([
      ...operations,
      { kind: "commit", transaction: BigInt(transaction) },
    ]),
    revision: SLICE_PROTOCOL_REVISION,
  });
}

export function nativeRootBatch(
  transaction: number,
  text: string,
  columns = 80,
  rows = 24,
): Uint8Array {
  const root = nativeHandle(1);
  return nativeBatch(
    [
      { handle: root, kind: "create-root" },
      { handle: nativeHandle(2), kind: "create-text", parent: root, text },
      nativeStyle(root, "width", nativeText(`cells:${String(columns)}`)),
      nativeStyle(root, "height", nativeText(`cells:${String(rows)}`)),
    ],
    transaction,
  );
}

function nativeTreeBatches(
  nodeCount: number,
  transaction: number,
  textForNode: (node: number) => string,
): readonly Uint8Array[] {
  const bounded = boundedCount(nodeCount, "native tree nodes", 1, NATIVE_MAX_TREE_NODES);
  const batches: Uint8Array[] = [];
  const root = nativeHandle(1);
  let nextNode = 2;
  let nextTransaction = transaction;
  let includeRoot = true;
  while (includeRoot || nextNode <= bounded) {
    const operations: SliceMutation[] = [];
    if (includeRoot) {
      operations.push({ handle: root, kind: "create-root" });
      includeRoot = false;
    }
    while (nextNode <= bounded && operations.length < NATIVE_MAX_BATCH_MUTATIONS) {
      operations.push({
        handle: nativeHandle(nextNode),
        kind: "create-text",
        parent: root,
        text: textForNode(nextNode),
      });
      nextNode += 1;
    }
    batches.push(nativeBatch(operations, nextTransaction));
    nextTransaction += 1;
  }
  return Object.freeze(batches);
}

function nativeUpdateBatches(
  mutationCount: number,
  transaction: number,
  textForNode: (node: number) => string,
): readonly NativeMutationBatch[] {
  const bounded = boundedCount(
    mutationCount,
    "native tree mutations",
    0,
    NATIVE_MAX_TREE_NODES - 1,
  );
  const batches: NativeMutationBatch[] = [];
  let nextNode = 2;
  let remaining = bounded;
  let nextTransaction = transaction;
  while (remaining > 0) {
    const operations: SliceMutation[] = [];
    const firstNode = nextNode;
    while (remaining > 0 && operations.length < NATIVE_MAX_BATCH_MUTATIONS) {
      operations.push({
        handle: nativeHandle(nextNode),
        kind: "set-text",
        text: textForNode(nextNode),
      });
      nextNode += 1;
      remaining -= 1;
    }
    batches.push(
      Object.freeze({
        bytes: nativeBatch(operations, nextTransaction),
        firstHandle: firstNode,
        lastHandle: nextNode - 1,
        operationCount: operations.length,
      }),
    );
    nextTransaction += 1;
  }
  return Object.freeze(batches);
}

export function nativePanelBatch(transaction: number): Uint8Array {
  const root = nativeHandle(1);
  const operations: SliceMutation[] = [{ handle: root, kind: "create-root" }];
  for (let panel = 0; panel < 6; panel += 1) {
    operations.push({ handle: nativeHandle(panel + 2), kind: "create-view", parent: root });
  }
  for (let node = 8; node <= 32; node += 1) {
    const parent = nativeHandle(2 + ((node - 8) % 6));
    operations.push({
      handle: nativeHandle(node),
      kind: "create-text",
      parent,
      text: `panel-${node - 7}`,
    });
  }
  operations.push(
    nativeProperty(nativeHandle(3), "text", nativeText("overlay source 界")),
    { handle: nativeHandle(27), kind: "set-text", text: "underlay" },
    nativeStyle(root, "direction", nativeText("row")),
    nativeStyle(root, "width", nativeText("cells:120")),
    nativeStyle(root, "height", nativeText("cells:40")),
    nativeStyle(root, "gap", nativeInteger(1)),
    nativeStyle(root, "padding", nativeInteger(1)),
  );
  for (let panel = 0; panel < 6; panel += 1) {
    const handle = nativeHandle(panel + 2);
    operations.push(
      nativeStyle(handle, "width", nativeText(panel === 0 ? "cells:20" : "fraction:1")),
      nativeStyle(handle, "height", nativeText("cells:6")),
    );
  }
  return nativeBatch(operations, transaction);
}

export function nativeFocusBatch(transaction: number): Uint8Array {
  const root = nativeHandle(1);
  const operations: SliceMutation[] = [
    { handle: root, kind: "create-root" },
    { handle: nativeHandle(2), kind: "create-view", parent: root },
    { handle: nativeHandle(3), kind: "create-view", parent: root },
    { handle: nativeHandle(36), kind: "create-view", parent: nativeHandle(3) },
    { handle: nativeHandle(4), kind: "create-view", parent: nativeHandle(3) },
  ];
  for (let node = 5; node <= 34; node += 1) {
    operations.push({
      handle: nativeHandle(node),
      kind: "create-text",
      parent: nativeHandle(2),
      text: `content-${node - 4}`,
    });
  }
  operations.push(
    { handle: root, kind: "set-text", text: `${"\n".repeat(2)}${" ".repeat(15)}popover source 界` },
    { handle: nativeHandle(2), kind: "set-text", text: "scroll owner 界" },
    nativeProperty(nativeHandle(4), "text", nativeText("modal source 👨")),
    {
      handle: nativeHandle(35),
      kind: "create-text",
      parent: nativeHandle(4),
      text: "\nunderlay",
    },
    nativeStyle(root, "direction", nativeText("column")),
    nativeStyle(root, "width", nativeText("cells:80")),
    nativeStyle(root, "height", nativeText("cells:24")),
    nativeStyle(root, "overflow", nativeText("clip")),
    nativeStyle(nativeHandle(2), "width", nativeText("cells:20")),
    nativeStyle(nativeHandle(2), "height", nativeText("cells:8")),
    nativeStyle(nativeHandle(2), "overflow", nativeText("scroll")),
    nativeStyle(nativeHandle(2), "focusable", nativeText("true")),
    nativeStyle(nativeHandle(2), "pointerEvents", nativeText("auto")),
    nativeStyle(nativeHandle(3), "width", nativeText("cells:36")),
    nativeStyle(nativeHandle(3), "height", nativeText("cells:12")),
    nativeStyle(nativeHandle(3), "direction", nativeText("row")),
    nativeStyle(nativeHandle(3), "overflow", nativeText("visible")),
    nativeStyle(nativeHandle(36), "width", nativeText("cells:30")),
    nativeStyle(nativeHandle(36), "height", nativeText("cells:12")),
    nativeStyle(nativeHandle(4), "width", nativeText("cells:40")),
    nativeStyle(nativeHandle(4), "height", nativeText("cells:10")),
    nativeStyle(nativeHandle(4), "focusable", nativeText("true")),
    nativeStyle(nativeHandle(4), "pointerEvents", nativeText("auto")),
  );
  return nativeBatch(operations, transaction);
}

function nativeTargetBinding(node: number): NativeTargetBinding {
  return Object.freeze({ generation: "1", nativeNode: String(node), publicNode: String(node) });
}

export function nativeContext(
  sceneRevision: string,
  rootEpoch: string,
  columns: number,
  rows: number,
  frame: string,
  targetNodes?: number | readonly number[],
  overlays?: readonly NativeOverlay[],
): NativeCommitContext {
  const targetBindings =
    targetNodes === undefined
      ? undefined
      : (typeof targetNodes === "number" ? [targetNodes] : targetNodes).map(nativeTargetBinding);
  return Object.freeze({
    columns,
    frame,
    rootEpoch,
    rows,
    sceneRevision,
    sessionGeneration: "1",
    ...(targetBindings === undefined ? {} : { targetBindings: Object.freeze(targetBindings) }),
    ...(overlays === undefined ? {} : { overlays: Object.freeze(overlays) }),
  });
}

function nativeReadyCount(session: NativeCommitSession): number {
  return session.pendingReadyEvents?.() ?? session.pendingEvents();
}

function waitForNativeReady(session: NativeCommitSession, transaction: string): void {
  waitForNativeReadyCount(() => nativeReadyCount(session), transaction);
}

function waitForNativeReadyReceipt(session: NativeCommitSession, transaction: string): number {
  waitForNativeReady(session, transaction);
  return nativeReadyCount(session);
}

interface TimedPhase<Value> {
  readonly value: Value;
  readonly micros: number;
}

function timedPhase<Value>(
  phases: Record<BenchmarkPhase, number> | undefined,
  name: BenchmarkPhase,
  nowMicros: (() => number) | undefined,
  work: () => Value,
): TimedPhase<Value> {
  if (phases === undefined || nowMicros === undefined) {
    return Object.freeze({ micros: 0, value: work() });
  }
  const started = nowMicros();
  try {
    const value = work();
    const micros = Math.max(0, Math.round(nowMicros() - started));
    phases[name] += micros;
    return Object.freeze({ micros, value });
  } catch (error: unknown) {
    phases[name] += Math.max(0, Math.round(nowMicros() - started));
    throw error;
  }
}

function drainNativeOutput(
  session: NativeCommitSession,
  transaction: string,
): NativeWorkloadOutputReceipt | null {
  const drain = session.drainOutputWithProvenance;
  if (drain === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark artifact does not expose output provenance",
    );
  }
  let first: NativeOutputChunk | null = null;
  let offset = 0;
  let chunks = 0;
  while (session.pendingOutput() > 0) {
    const remaining = NATIVE_MAX_OUTPUT_BYTES - offset;
    if (remaining <= 0) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native benchmark output exceeded its bounded capture limit",
      );
    }
    const chunk = drain.call(session, remaining);
    if (chunk === null || chunk.bytes.byteLength === 0) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native benchmark output provenance ended before output drained",
      );
    }
    if (chunk.transaction !== transaction) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        `native benchmark output belongs to transaction ${chunk.transaction}, expected ${transaction}`,
      );
    }
    if (first === null) first = chunk;
    if (
      chunk.offset !== offset ||
      chunk.total !== first.total ||
      chunk.frame !== first.frame ||
      chunk.rootEpoch !== first.rootEpoch
    ) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native benchmark output provenance contains a discontinuous receipt",
      );
    }
    offset += chunk.bytes.byteLength;
    chunks += 1;
  }
  if (first === null) return null;
  if (offset !== first.total) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark output receipt did not drain its complete record",
    );
  }
  return Object.freeze({
    bytes: offset,
    chunks,
    frame: first.frame,
    rootEpoch: first.rootEpoch,
    total: first.total,
    transaction: first.transaction,
  });
}

export function nativeCommit(
  session: NativeCommitSession,
  bytes: Uint8Array,
  context: NativeCommitContext,
  phases?: Record<BenchmarkPhase, number>,
  nowMicros?: () => number,
  options?: NativeCommitOptions,
): NativeWorkloadCommit {
  if (options?.completionReceipts !== true) {
    return nativeCommitWithoutReceipts(session, bytes, context, phases, nowMicros);
  }
  const commitWithContext = session.commitWithContext;
  if (commitWithContext === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark artifact does not expose commit context",
    );
  }
  const artifactHash = attestedNativeArtifactHash(session);
  const acknowledgementPhase = timedPhase(phases, "admission", nowMicros, () =>
    commitWithContext.call(session, bytes, context),
  );
  const acknowledgement = acknowledgementPhase.value;
  if (!acknowledgement.accepted) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${acknowledgement.transaction} was not accepted`,
    );
  }
  const readyPhase = timedPhase(phases, "native-scheduling-wait", nowMicros, () =>
    waitForNativeReadyReceipt(session, acknowledgement.transaction),
  );
  const drainPhase = timedPhase(phases, "native-completion-drain", nowMicros, () => {
    const events = session.drainEvents(128);
    const event = events.find((candidate) => candidate.transaction === acknowledgement.transaction);
    return { event, eventCount: events.length };
  });
  const event = drainPhase.value.event;
  const projectionPhase = timedPhase(phases, "native-frame-projection", nowMicros, () => {
    const applied = event?.applied;
    if (applied === undefined) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        `native benchmark commit ${acknowledgement.transaction} did not publish applied evidence`,
      );
    }
    if (
      applied.transaction !== acknowledgement.transaction ||
      applied.sessionGeneration !== context.sessionGeneration ||
      applied.sceneRevision !== context.sceneRevision ||
      applied.rootEpoch !== context.rootEpoch ||
      applied.columns !== context.columns ||
      applied.rows !== context.rows
    ) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        `native benchmark commit ${acknowledgement.transaction} published mismatched evidence`,
      );
    }
    return projectNativeCompletionFrame(applied, acknowledgement.transaction);
  });
  const projection: NativeCompletionProjection = projectionPhase.value;
  const applied = projection.applied;
  const nodeCount = event?.nodeCount;
  if (nodeCount === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${acknowledgement.transaction} did not publish a node count`,
    );
  }
  const output = timedPhase(phases, "native-output", nowMicros, () =>
    drainNativeOutput(session, applied.transaction),
  ).value;
  if (
    output !== null &&
    ((applied.frame !== undefined && output.frame !== applied.frame) ||
      output.rootEpoch !== applied.rootEpoch)
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${acknowledgement.transaction} published mismatched output`,
    );
  }
  const completionReceipt = createNativeCompletionReceipt(
    artifactHash,
    acknowledgement.transaction,
    {
      completionDrainMicros: drainPhase.micros,
      engineCommitMicros: acknowledgementPhase.micros,
      frameProjectionMicros: projectionPhase.micros,
      schedulingWaitMicros: readyPhase.micros,
    },
    projection,
    readyPhase.value,
    drainPhase.value.eventCount,
    nodeCount,
  );
  return Object.freeze({
    acknowledgement,
    applied,
    completionReceipt,
    nodeCount,
    output,
  });
}

function nativeCommitWithoutReceipts(
  session: NativeCommitSession,
  bytes: Uint8Array,
  context: NativeCommitContext,
  phases: Record<BenchmarkPhase, number> | undefined,
  nowMicros: (() => number) | undefined,
): NativeWorkloadCommit {
  const commitWithContext = session.commitWithContext;
  if (commitWithContext === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark artifact does not expose commit context",
    );
  }
  const measure = <Value>(name: BenchmarkPhase, work: () => Value): Value =>
    phases === undefined || nowMicros === undefined ? work() : phase(phases, name, nowMicros, work);
  const acknowledgement = measure("admission", () =>
    commitWithContext.call(session, bytes, context),
  );
  if (!acknowledgement.accepted) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${acknowledgement.transaction} was not accepted`,
    );
  }
  const event = measure("native-completion", () => {
    waitForNativeReady(session, acknowledgement.transaction);
    return session
      .drainEvents(128)
      .find((candidate) => candidate.transaction === acknowledgement.transaction);
  });
  const applied = event?.applied;
  if (event === undefined || applied === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${acknowledgement.transaction} did not publish applied evidence`,
    );
  }
  if (
    applied.transaction !== acknowledgement.transaction ||
    applied.sessionGeneration !== context.sessionGeneration ||
    applied.sceneRevision !== context.sceneRevision ||
    applied.rootEpoch !== context.rootEpoch ||
    applied.columns !== context.columns ||
    applied.rows !== context.rows
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${acknowledgement.transaction} published mismatched evidence`,
    );
  }
  const output = measure("native-output", () => drainNativeOutput(session, applied.transaction));
  if (
    output !== null &&
    ((applied.frame !== undefined && output.frame !== applied.frame) ||
      output.rootEpoch !== applied.rootEpoch)
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${acknowledgement.transaction} published mismatched output`,
    );
  }
  return Object.freeze({
    acknowledgement,
    applied,
    nodeCount: event.nodeCount,
    output,
  });
}

export function nativeCommitProof(commit: NativeWorkloadCommit): JsonValue {
  const { acknowledgement, applied, output } = commit;
  const geometry = nativeGeometry(commit);
  return {
    acknowledgement: {
      accepted: acknowledgement.accepted,
      queued: acknowledgement.queued,
      transaction: acknowledgement.transaction,
      woke: acknowledgement.woke,
    },
    applied: {
      columns: applied.columns,
      frame: applied.frame ?? null,
      geometryHash: geometry.geometryHash,
      hitRegions: geometry.hitRegions?.length ?? 0,
      nativeFrameHash: applied.nativeFrame?.frameHash ?? null,
      placements: geometry.placements.length,
      rootEpoch: applied.rootEpoch,
      rows: applied.rows,
      sceneRevision: applied.sceneRevision,
      transaction: applied.transaction,
    },
    nodeCount: commit.nodeCount,
    output:
      output === null
        ? null
        : {
            bytes: output.bytes,
            chunks: output.chunks,
            frame: output.frame,
            rootEpoch: output.rootEpoch,
            total: output.total,
            transaction: output.transaction,
          },
  };
}

export function withNativeSession<Value>(work: (session: NativeSessionHandle) => Value): Value {
  const session = createNativeSession({ headless: true });
  try {
    return work(session);
  } finally {
    session.dispose();
  }
}

export function nativeGeometry(commit: NativeWorkloadCommit): NativeInteractionGeometry {
  const geometry = commit.applied.geometry;
  if (geometry === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${commit.applied.transaction} did not publish geometry evidence`,
    );
  }
  return geometry;
}

export function recordNativeCounters(target: MutableCounters, commit: NativeWorkloadCommit): void {
  const geometry = nativeGeometry(commit);
  const area = geometry.placements.reduce(
    (total, placement) => total + placement.rect.width * placement.rect.height,
    0,
  );
  const visiblePlacements = geometry.placements.filter((placement) => placement.visible).length;
  const output = commit.output;
  target.allocations += geometry.placements.length + (output?.chunks ?? 0);
  target.bytes += output?.bytes ?? 0;
  target.cellsScanned += area;
  target.changedCells += visiblePlacements;
  target.nodesVisited += geometry.placements.length;
  target.queuePeak = Math.max(target.queuePeak, commit.acknowledgement.queued);
  target.writeCalls += output?.chunks ?? 0;
}

export function nativeTreeSweep(
  mutationCount: number,
  transaction: number,
  phases: Record<BenchmarkPhase, number>,
  nowMicros: () => number,
): NativeTreeSweep {
  return withNativeSession((session) => {
    const commits: NativeWorkloadCommit[] = [];
    let nextTransaction = transaction;
    const baseBatches = nativeTreeBatches(
      W02_NODE_COUNT,
      nextTransaction,
      (node) => `node-${node - 1}`,
    );
    for (const batch of baseBatches) {
      commits.push(
        nativeCommit(
          session,
          batch,
          nativeContext("1", "1", 120, 40, "w02-base"),
          phases,
          nowMicros,
          { completionReceipts: true },
        ),
      );
      nextTransaction += 1;
    }
    const updateBatches = nativeUpdateBatches(
      mutationCount,
      nextTransaction,
      (node) => `changed-${node - 2}`,
    );
    let requestedMutations = 0;
    let firstHandle: number | null = null;
    let lastHandle: number | null = null;
    for (const batch of updateBatches) {
      if (
        batch.operationCount <= 0 ||
        batch.firstHandle !== requestedMutations + 2 ||
        batch.lastHandle !== batch.firstHandle + batch.operationCount - 1
      ) {
        throw new BenchmarkFailure(
          "SYTUI_BENCHMARK_WORKLOAD_FAILED",
          "native W02 mutation request range was not contiguous",
        );
      }
      firstHandle ??= batch.firstHandle;
      lastHandle = batch.lastHandle;
      requestedMutations += batch.operationCount;
      commits.push(
        nativeCommit(
          session,
          batch.bytes,
          nativeContext("2", "1", 120, 40, "w02-mutation"),
          phases,
          nowMicros,
          { completionReceipts: true },
        ),
      );
      nextTransaction += 1;
    }
    if (requestedMutations !== mutationCount) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        `native W02 admitted ${requestedMutations} mutations, expected ${mutationCount}`,
      );
    }
    return Object.freeze({
      baseCommitCount: baseBatches.length,
      commits: Object.freeze(commits),
      requestedHandleRange: Object.freeze({ first: firstHandle, last: lastHandle }),
      requestedMutations,
    });
  });
}
