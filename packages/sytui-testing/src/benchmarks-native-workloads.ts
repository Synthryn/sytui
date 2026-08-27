import {
  createNativeSession,
  type NativeAppliedCommit,
  type NativeCommitAcknowledgement,
  type NativeCommitContext,
  type NativeInteractionGeometry,
  type NativeOutputChunk,
  type NativeSessionHandle,
  type NativeTargetBinding,
} from "@sytui/host-node";
import {
  encodeSliceMutationBatch,
  SLICE_PROTOCOL_REVISION,
  type SliceHandle,
  type SliceMutation,
  type SlicePropertyValue,
} from "@sytui/jsx";
import type { JsonValue } from "@sytui/spec";

import { BenchmarkFailure, type BenchmarkPhase } from "./benchmarks.ts";
import type { WorkloadExecution } from "./benchmarks-workloads.ts";

interface MutableCounters {
  nodesVisited: number;
  cellsScanned: number;
  queuePeak: number;
  allocations: number;
  bytes: number;
  writeCalls: number;
  changedCells: number;
}

const NATIVE_MAX_READY_CHECKS = 100_000;
const NATIVE_READY_YIELD_INTERVAL = 128;
const NATIVE_MAX_OUTPUT_BYTES = 4_194_304;
const NATIVE_MAX_TREE_NODES = 4_095;
const NATIVE_MAX_BATCH_MUTATIONS = NATIVE_MAX_TREE_NODES - 1;
const W02_NODE_COUNT = 5_000;
const W02_MUTABLE_NODE_COUNT = W02_NODE_COUNT - 2;
const NATIVE_WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));

function emptyPhases(): Record<BenchmarkPhase, number> {
  return {
    adapter: 0,
    admission: 0,
    composition: 0,
    interaction: 0,
    layout: 0,
    unicode: 0,
  };
}

function baseCounters(): MutableCounters {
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

function phase<Value>(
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

function finish(
  variant: string,
  correctness: JsonValue,
  phases: Record<BenchmarkPhase, number>,
  counters: MutableCounters,
): WorkloadExecution {
  return Object.freeze({
    counters: Object.freeze({ ...counters }),
    correctness,
    phases: Object.freeze({ ...phases }),
    variant,
  });
}

interface NativeWorkloadOutputReceipt {
  readonly transaction: string;
  readonly frame: string;
  readonly rootEpoch: string;
  readonly bytes: number;
  readonly total: number;
  readonly chunks: number;
}

interface NativeWorkloadCommit {
  readonly acknowledgement: NativeCommitAcknowledgement;
  readonly applied: NativeAppliedCommit;
  readonly output: NativeWorkloadOutputReceipt | null;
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

function nativeBatch(operations: readonly SliceMutation[], transaction: number): Uint8Array {
  return encodeSliceMutationBatch({
    operations: Object.freeze([
      ...operations,
      { kind: "commit", transaction: BigInt(transaction) },
    ]),
    revision: SLICE_PROTOCOL_REVISION,
  });
}

function nativeRootBatch(transaction: number, text: string): Uint8Array {
  const root = nativeHandle(1);
  return nativeBatch(
    [
      { handle: root, kind: "create-root" },
      { handle: nativeHandle(2), kind: "create-text", parent: root, text },
      nativeStyle(root, "width", nativeText("cells:80")),
      nativeStyle(root, "height", nativeText("cells:24")),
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
): readonly Uint8Array[] {
  const bounded = boundedCount(
    mutationCount,
    "native tree mutations",
    0,
    NATIVE_MAX_TREE_NODES - 1,
  );
  const batches: Uint8Array[] = [];
  let nextNode = 2;
  let remaining = bounded;
  let nextTransaction = transaction;
  while (remaining > 0) {
    const operations: SliceMutation[] = [];
    while (remaining > 0 && operations.length < NATIVE_MAX_BATCH_MUTATIONS) {
      operations.push({
        handle: nativeHandle(nextNode),
        kind: "set-text",
        text: textForNode(nextNode),
      });
      nextNode += 1;
      remaining -= 1;
    }
    batches.push(nativeBatch(operations, nextTransaction));
    nextTransaction += 1;
  }
  return Object.freeze(batches);
}

function nativePanelBatch(transaction: number): Uint8Array {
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

function nativeFocusBatch(transaction: number): Uint8Array {
  const root = nativeHandle(1);
  const operations: SliceMutation[] = [
    { handle: root, kind: "create-root" },
    { handle: nativeHandle(2), kind: "create-view", parent: root },
    { handle: nativeHandle(3), kind: "create-view", parent: root },
    { handle: nativeHandle(4), kind: "create-view", parent: root },
    { handle: nativeHandle(5), kind: "create-text", parent: nativeHandle(2), text: "content" },
    { handle: nativeHandle(6), kind: "create-text", parent: nativeHandle(4), text: "modal" },
    nativeStyle(root, "width", nativeText("cells:80")),
    nativeStyle(root, "height", nativeText("cells:24")),
    nativeStyle(root, "overflow", nativeText("clip")),
    nativeStyle(nativeHandle(2), "width", nativeText("cells:80")),
    nativeStyle(nativeHandle(2), "height", nativeText("cells:20")),
    nativeStyle(nativeHandle(2), "overflow", nativeText("scroll")),
    nativeStyle(nativeHandle(3), "width", nativeText("cells:36")),
    nativeStyle(nativeHandle(3), "height", nativeText("cells:12")),
    nativeStyle(nativeHandle(4), "width", nativeText("cells:40")),
    nativeStyle(nativeHandle(4), "height", nativeText("cells:10")),
  ];
  return nativeBatch(operations, transaction);
}

function nativeTargetBinding(node: number): NativeTargetBinding {
  return Object.freeze({ generation: "1", nativeNode: String(node), publicNode: String(node) });
}

function nativeContext(
  sceneRevision: string,
  rootEpoch: string,
  columns: number,
  rows: number,
  frame: string,
  targetNode?: number,
): NativeCommitContext {
  const targetBindings = targetNode === undefined ? undefined : [nativeTargetBinding(targetNode)];
  return Object.freeze({
    columns,
    frame,
    rootEpoch,
    rows,
    sceneRevision,
    sessionGeneration: "1",
    ...(targetBindings === undefined ? {} : { targetBindings: Object.freeze(targetBindings) }),
  });
}

function nativeReadyCount(session: NativeSessionHandle): number {
  return session.pendingReadyEvents?.() ?? session.pendingEvents();
}

function waitForNativeReady(session: NativeSessionHandle, transaction: string): void {
  for (let attempt = 0; attempt < NATIVE_MAX_READY_CHECKS; attempt += 1) {
    if (nativeReadyCount(session) > 0) return;
    if (attempt % NATIVE_READY_YIELD_INTERVAL === 0) {
      Atomics.wait(NATIVE_WAIT_CELL, 0, 0, 1);
    }
  }
  throw new BenchmarkFailure(
    "SYTUI_BENCHMARK_WORKLOAD_FAILED",
    `native benchmark commit ${transaction} did not become ready`,
  );
}

function drainNativeOutput(
  session: NativeSessionHandle,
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

function nativeCommit(
  session: NativeSessionHandle,
  bytes: Uint8Array,
  context: NativeCommitContext,
): NativeWorkloadCommit {
  const commitWithContext = session.commitWithContext;
  if (commitWithContext === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark artifact does not expose commit context",
    );
  }
  const acknowledgement = commitWithContext.call(session, bytes, context);
  if (!acknowledgement.accepted) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${acknowledgement.transaction} was not accepted`,
    );
  }
  waitForNativeReady(session, acknowledgement.transaction);
  const event = session
    .drainEvents(128)
    .find((candidate) => candidate.transaction === acknowledgement.transaction);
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
  const output = drainNativeOutput(session, applied.transaction);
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
    output,
  });
}

function nativeCommitProof(commit: NativeWorkloadCommit): JsonValue {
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
      placements: geometry.placements.length,
      rootEpoch: applied.rootEpoch,
      rows: applied.rows,
      sceneRevision: applied.sceneRevision,
      transaction: applied.transaction,
    },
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

function withNativeSession<Value>(work: (session: NativeSessionHandle) => Value): Value {
  const session = createNativeSession();
  try {
    return work(session);
  } finally {
    session.dispose();
  }
}

function nativeGeometry(commit: NativeWorkloadCommit): NativeInteractionGeometry {
  const geometry = commit.applied.geometry;
  if (geometry === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${commit.applied.transaction} did not publish geometry evidence`,
    );
  }
  return geometry;
}

function recordNativeCounters(target: MutableCounters, commit: NativeWorkloadCommit): void {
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

function nativeFocusNode(commit: NativeWorkloadCommit, nativeNode: number): string | null {
  const geometry = nativeGeometry(commit);
  const placement = geometry.placements.find(
    (candidate) => candidate.nativeNode === String(nativeNode) && candidate.visible,
  );
  return placement?.node ?? null;
}

function nativeTreeShard(
  nodeCount: number,
  nodeOffset: number,
  mutationCount: number,
  transaction: number,
): readonly NativeWorkloadCommit[] {
  return withNativeSession((session) => {
    const commits: NativeWorkloadCommit[] = [];
    let nextTransaction = transaction;
    const baseBatches = nativeTreeBatches(
      nodeCount,
      nextTransaction,
      (node) => `node-${nodeOffset + node - 1}`,
    );
    for (const batch of baseBatches) {
      commits.push(
        nativeCommit(session, batch, nativeContext("1", "1", 120, 40, `w02-base-${nodeOffset}`)),
      );
      nextTransaction += 1;
    }
    const updateBatches = nativeUpdateBatches(
      mutationCount,
      nextTransaction,
      (node) => `changed-${nodeOffset + node - 2}`,
    );
    for (const batch of updateBatches) {
      commits.push(
        nativeCommit(
          session,
          batch,
          nativeContext("2", "1", 120, 40, `w02-mutation-${nodeOffset}`),
        ),
      );
      nextTransaction += 1;
    }
    return Object.freeze(commits);
  });
}

export function runNativeW00(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const commit = withNativeSession((session) =>
    phase(phases, "admission", nowMicros, () =>
      nativeCommit(
        session,
        nativeRootBatch(1, "empty-shell"),
        nativeContext("1", "1", 80, 24, "w00-frame"),
      ),
    ),
  );
  recordNativeCounters(counters, commit);
  return finish(
    "empty-shell",
    {
      commit: nativeCommitProof(commit),
      phase:
        commit.acknowledgement.accepted &&
        commit.applied.transaction === commit.acknowledgement.transaction
          ? "active"
          : "failed",
    },
    phases,
    counters,
  );
}

export function runNativeW01(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const commit = withNativeSession((session) =>
    phase(phases, "admission", nowMicros, () =>
      nativeCommit(session, nativePanelBatch(1), nativeContext("1", "1", 120, 40, "w01-frame", 2)),
    ),
  );
  recordNativeCounters(counters, commit);
  const focusedNodeId = phase(phases, "interaction", nowMicros, () => nativeFocusNode(commit, 2));
  const geometry = nativeGeometry(commit);
  return finish(
    "navbar-sidebar-panel-modal-focus-pointer",
    {
      commit: nativeCommitProof(commit),
      focus: focusedNodeId,
      frame: commit.applied.frame ?? commit.output?.frame ?? null,
      geometryHash: geometry.geometryHash,
      placements: geometry.placements.length,
      queue: commit.acknowledgement.queued,
    },
    phases,
    counters,
  );
}

export function runNativeW02(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const outcomes: JsonValue[] = [];
  const mutationPercentages = [0, 1, 10, 100];
  for (const percentage of mutationPercentages) {
    const mutationCount = Math.min(
      W02_MUTABLE_NODE_COUNT,
      Math.floor((W02_NODE_COUNT * percentage) / 100),
    );
    const result = phase(phases, "admission", nowMicros, () => {
      const commits: NativeWorkloadCommit[] = [];
      let remainingMutations = mutationCount;
      let nodeOffset = 0;
      const firstShardSize = Math.min(NATIVE_MAX_TREE_NODES, W02_NODE_COUNT);
      const shardSizes = [firstShardSize, W02_NODE_COUNT - firstShardSize];
      for (let shard = 0; shard < shardSizes.length; shard += 1) {
        const nodeCount = shardSizes[shard];
        if (nodeCount === undefined || nodeCount === 0) continue;
        const shardMutations = Math.min(nodeCount - 1, remainingMutations);
        commits.push(...nativeTreeShard(nodeCount, nodeOffset, shardMutations, 1));
        remainingMutations -= shardMutations;
        nodeOffset += nodeCount;
      }
      if (remainingMutations !== 0) {
        throw new BenchmarkFailure(
          "SYTUI_BENCHMARK_WORKLOAD_FAILED",
          "native benchmark mutation sweep did not cover all requested nodes",
        );
      }
      return commits;
    });
    for (const commit of result) recordNativeCounters(counters, commit);
    const finalCommit = result[result.length - 1];
    if (finalCommit === undefined) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native benchmark mutation sweep produced no applied commit",
      );
    }
    const finalGeometry = nativeGeometry(finalCommit);
    outcomes.push({
      geometryHash: finalGeometry.geometryHash,
      mutationPercent: percentage,
      receipts: result.map(nativeCommitProof),
      revision: finalCommit.applied.sceneRevision,
    });
  }
  return finish("5k-retained-tree-mutation-sweep", outcomes, phases, counters);
}

export function runNativeW07(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const commit = withNativeSession((session) =>
    phase(phases, "interaction", nowMicros, () =>
      nativeCommit(session, nativeFocusBatch(1), nativeContext("1", "1", 80, 24, "w07-frame", 2)),
    ),
  );
  recordNativeCounters(counters, commit);
  const geometry = nativeGeometry(commit);
  const focusedNodeId = phase(phases, "interaction", nowMicros, () => nativeFocusNode(commit, 2));
  return finish(
    "overlays-transparency-clipping-scrolling-wide-spans-focus-trap",
    {
      commit: nativeCommitProof(commit),
      focus: focusedNodeId,
      frame: commit.applied.frame ?? commit.output?.frame ?? null,
      geometryHash: geometry.geometryHash,
      hitRegions: geometry.hitRegions?.length ?? 0,
      placements: geometry.placements.length,
      queue: commit.acknowledgement.queued,
    },
    phases,
    counters,
  );
}
