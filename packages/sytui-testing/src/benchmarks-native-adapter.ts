import { performance } from "node:perf_hooks";

import { createNativeSession, loadNativeBinding, type NativeSessionHandle } from "@sytui/host-node";
import { SelectionController, VirtualizationController } from "@sytui/controllers";
import { createComponentReconciler, jsx, mount, Text, type UIElement } from "@sytui/jsx";
import { serializeCanonicalJson, sha256Text, type JsonObject, type JsonValue } from "@sytui/spec";

import {
  BenchmarkFailure,
  type BenchmarkAdapterProbe,
  type BenchmarkAdapterResult,
  type BenchmarkCounters,
  type BenchmarkPhase,
} from "./benchmarks.ts";
import {
  emptyPhases,
  baseCounters,
  nativeCommit,
  nativeContext,
  nativeGeometry,
  nativeCommitProof,
  phase,
  recordNativeCounters,
  type MutableCounters,
  type NativeWorkloadCommit,
} from "./benchmarks-native-support.ts";

export const NATIVE_ADAPTER_PROBE_REVISION = "0.1" as const;

const NATIVE_ADAPTER_COLUMNS = 80;
const NATIVE_ADAPTER_ROWS = 24;
const NATIVE_ADAPTER_MAX_NODES = 5_000;
const NATIVE_ADAPTER_MAX_PROBE_NODES = 10_000;
const NATIVE_ADAPTER_STAGE_NODES = 512;

const PHASES: readonly BenchmarkPhase[] = Object.freeze([
  "admission",
  "layout",
  "unicode",
  "composition",
  "interaction",
  "adapter",
  "native-completion",
  "native-scheduling-wait",
  "native-completion-drain",
  "native-frame-projection",
  "native-input",
  "native-output",
]);

export interface NativeAdapterProbeOptions {
  /** Fail closed when the loaded attestation does not match this digest. */
  readonly artifactHash?: string;
  /** Inject a monotonic clock for deterministic phase-delta tests. */
  readonly nowMicros?: () => number;
}

export interface NativeAdapterIdentityProof {
  readonly artifact: string;
  readonly artifactHash: string;
  readonly bytes: number;
  readonly cell: string;
  readonly compiler: string;
  readonly profile: string;
  readonly route: string;
  readonly routeHash: string;
  readonly runtime: string;
  readonly runtimeAbi: string;
  readonly sourceRevision: string;
  readonly sourceTreeSha256: string;
  readonly target: string;
}

export interface NativeAdapterCommitEvidence {
  readonly commit: JsonValue;
  readonly completionCount: number;
  readonly frame: JsonValue | null;
  readonly geometry: JsonObject;
  readonly semanticHash: string;
  readonly phaseMicros: Readonly<Record<BenchmarkPhase, number>>;
}

export interface NativeAdapterProbeReport extends BenchmarkAdapterResult {
  readonly correctness: JsonValue;
  readonly counters: BenchmarkCounters;
  readonly jsCounters: BenchmarkCounters;
  readonly identity: NativeAdapterIdentityProof;
  readonly requestedNodeCount: number;
  readonly nativeNodeCount: number;
  readonly fresh: NativeAdapterCommitEvidence;
  readonly freshPhaseMicros: Readonly<Record<BenchmarkPhase, number>>;
  readonly nativeCounters: BenchmarkCounters;
  readonly reused: Readonly<{
    readonly initial: NativeAdapterCommitEvidence;
    readonly noOp: NativeAdapterCommitEvidence;
    readonly updated: NativeAdapterCommitEvidence;
  }>;
  readonly reset: NativeAdapterCommitEvidence;
  readonly resetPhaseMicros: Readonly<Record<BenchmarkPhase, number>>;
  readonly reusedPhaseMicros: Readonly<Record<BenchmarkPhase, number>>;
  readonly phaseDeltas: Readonly<Record<BenchmarkPhase, number>>;
}

interface AdapterSessionResult {
  readonly initial: NativeAdapterCommitEvidence;
  readonly noOp?: NativeAdapterCommitEvidence;
  readonly updated?: NativeAdapterCommitEvidence;
  readonly phaseMicros: Readonly<Record<BenchmarkPhase, number>>;
  readonly completionCount: number;
  readonly placementCount: number;
  readonly nativeCounters: Readonly<MutableCounters>;
}

/**
 * Create the W09 adapter callback through the verified native loader. The
 * callback is intentionally testing-only: it returns bounded evidence rather
 * than adding a runtime adapter surface.
 */
export function createAttestedNativeAdapterProbe(
  options: NativeAdapterProbeOptions = {},
): BenchmarkAdapterProbe {
  return (nodeCount) => runAttestedNativeAdapterProbe(nodeCount, options);
}

export function runAttestedNativeAdapterProbe(
  nodeCount: number,
  options: NativeAdapterProbeOptions = {},
): NativeAdapterProbeReport {
  const requestedNodeCount = checkedNodeCount(nodeCount);
  const nativeNodeCount = Math.min(requestedNodeCount, NATIVE_ADAPTER_MAX_NODES);
  const nowMicros = options.nowMicros ?? wallClockMicros;
  const identity = attestedIdentity(options.artifactHash);
  const js = runJsAdapter(requestedNodeCount);
  const phases = emptyPhases();
  const freshSession = runFreshSession(nativeNodeCount, phases, nowMicros);
  const reusedSession = runReusedSession(nativeNodeCount, phases, nowMicros);
  const resetSession = runFreshSession(nativeNodeCount, phases, nowMicros);
  const fresh = freshSession.initial;
  const reset = resetSession.initial;

  if (fresh.semanticHash !== reset.semanticHash) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_CORRECTNESS_MISMATCH",
      "native adapter reset changed the semantic evidence hash",
    );
  }
  if (fresh.semanticHash !== reusedSession.initial.semanticHash) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_CORRECTNESS_MISMATCH",
      "native adapter session reuse changed the initial semantic evidence hash",
    );
  }
  if (fresh.semanticHash !== reusedSession.noOp?.semanticHash) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_CORRECTNESS_MISMATCH",
      "native adapter no-op completion changed the semantic evidence hash",
    );
  }

  const phaseDeltas = emptyPhases();
  for (const phaseName of PHASES) {
    phaseDeltas[phaseName] =
      reusedSession.phaseMicros[phaseName] - freshSession.phaseMicros[phaseName];
  }

  const nativeCounters = aggregateNativeCounters(freshSession, reusedSession, resetSession);
  const correctness: JsonValue = {
    adapterRevision: NATIVE_ADAPTER_PROBE_REVISION,
    identity: {
      artifactHash: identity.artifactHash,
      cell: identity.cell,
      compiler: identity.compiler,
      profile: identity.profile,
      routeHash: identity.routeHash,
      runtime: identity.runtime,
      runtimeAbi: identity.runtimeAbi,
      sourceRevision: identity.sourceRevision,
      sourceTreeSha256: identity.sourceTreeSha256,
      target: identity.target,
    },
    js: js.correctness,
    jsCounters: { ...js.counters },
    native: {
      executedNativeNodeCount: nativeNodeCount,
      fresh: fresh.semanticHash,
      noOp: reusedSession.noOp?.semanticHash ?? null,
      reset: reset.semanticHash,
      counters: { ...nativeCounters },
      stagedCommits: {
        fresh: freshSession.completionCount,
        reset: resetSession.completionCount,
        reused: reusedSession.completionCount,
      },
      updated: reusedSession.updated?.semanticHash ?? null,
    },
    nodeCount: requestedNodeCount,
  };
  const counters = combineCounters(js.counters, nativeCounters);
  return Object.freeze({
    correctness,
    counters,
    fresh,
    freshPhaseMicros: freshSession.phaseMicros,
    identity,
    jsCounters: js.counters,
    nativeCounters,
    nativeNodeCount,
    phaseDeltas: Object.freeze({ ...phaseDeltas }),
    requestedNodeCount,
    reset,
    resetPhaseMicros: resetSession.phaseMicros,
    reusedPhaseMicros: reusedSession.phaseMicros,
    reused: Object.freeze({ ...reusedSession }),
  });
}

function runJsAdapter(nodeCount: number): BenchmarkAdapterResult {
  let state = { nodeCount };
  const listeners: Array<() => void> = [];
  const source = {
    dispose: (): void => {
      listeners.length = 0;
    },
    getSnapshot: (): Readonly<{ readonly nodeCount: number }> => state,
    render: (current: Readonly<{ readonly nodeCount: number }>) =>
      jsx("view", {
        children: Array.from({ length: current.nodeCount }, (_, index) =>
          Text({ text: `item-${index}`, selectable: index === 0 }),
        ),
        label: "benchmark adapter",
      }),
    subscribe: (listener: () => void): (() => void) => {
      listeners.push(listener);
      return () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      };
    },
  };
  const app = mountAdapterSource(source);
  const selection = new SelectionController({
    items: Array.from({ length: Math.min(32, nodeCount) }, (_, index) => ({
      id: `item-${index}`,
      label: `item ${index}`,
    })),
  });
  const virtualization = new VirtualizationController({
    itemCount: nodeCount,
    overscan: 4,
    viewportSize: 40,
  });
  try {
    const handle = app.handle("item-0");
    handle.focus();
    handle.measure();
    handle.command("item.activate");
    state = { nodeCount: nodeCount + 1 };
    for (const listener of listeners) listener();
    selection.dispatch({ kind: "keyboard", key: "ArrowDown" });
    virtualization.scrollTo(Math.floor(nodeCount / 2));
    const requests = app.drainRequests();
    const counters: BenchmarkCounters = {
      allocations: nodeCount + selection.snapshot.items.length,
      bytes: JSON.stringify(app.element).length,
      cellsScanned: app.element.children.length * 4,
      changedCells: app.element.children.length,
      nodesVisited: nodeCount,
      queuePeak: 0,
      writeCalls: 1,
    };
    return {
      correctness: {
        activeIndex: selection.snapshot.activeIndex,
        childCount: app.element.children.length,
        requests: requests.map((request) => request.kind),
        virtualRange: [virtualization.snapshot.start, virtualization.snapshot.end],
      },
      counters,
    };
  } finally {
    app.dispose();
    selection.dispose();
    virtualization.dispose();
  }
}

function mountAdapterSource<State>(source: {
  readonly dispose: () => void;
  readonly getSnapshot: () => State;
  readonly render: (state: State) => UIElement;
  readonly subscribe: (listener: () => void) => () => void;
}) {
  return mount(source, { maxRequests: 32 });
}

function runFreshSession(
  nodeCount: number,
  phases: Record<BenchmarkPhase, number>,
  nowMicros: () => number,
): AdapterSessionResult {
  const session = createNativeSession({ headless: true });
  const reconciler = createComponentReconciler({ session: 1n });
  const before = snapshotPhases(phases);
  let completionCount = 0;
  let placementCount = 0;
  const nativeCounters = baseCounters();
  try {
    const elements = adapterElementStages(nodeCount, "base");
    let initial: NativeAdapterCommitEvidence | undefined;
    for (const [index, element] of elements.entries()) {
      const result = phase(phases, "adapter", nowMicros, () => reconciler.reconcile(element));
      initial = commitReconciled(
        session,
        [result.encoded],
        String(index + 1),
        phases,
        nowMicros,
        nativeCounters,
      );
      completionCount += initial.completionCount;
      placementCount += geometryCount(initial);
    }
    if (initial === undefined) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native adapter stage plan was empty",
      );
    }
    return Object.freeze({
      completionCount,
      initial,
      phaseMicros: phaseDifference(phases, before),
      placementCount,
      nativeCounters: Object.freeze({ ...nativeCounters }),
    });
  } finally {
    reconciler.dispose();
    session.dispose();
  }
}

function runReusedSession(
  nodeCount: number,
  phases: Record<BenchmarkPhase, number>,
  nowMicros: () => number,
): Required<AdapterSessionResult> {
  const session = createNativeSession({ headless: true });
  const reconciler = createComponentReconciler({ session: 1n });
  const before = snapshotPhases(phases);
  let completionCount = 0;
  let placementCount = 0;
  const nativeCounters = baseCounters();
  try {
    const elements = adapterElementStages(nodeCount, "base");
    let initial: NativeAdapterCommitEvidence | undefined;
    for (const [index, element] of elements.entries()) {
      const result = phase(phases, "adapter", nowMicros, () => reconciler.reconcile(element));
      initial = commitReconciled(
        session,
        [result.encoded],
        String(index + 1),
        phases,
        nowMicros,
        nativeCounters,
      );
      completionCount += initial.completionCount;
      placementCount += geometryCount(initial);
    }
    const finalElement = elements.at(-1);
    if (initial === undefined || finalElement === undefined) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native adapter stage plan was empty",
      );
    }
    const noOpResult = phase(phases, "adapter", nowMicros, () =>
      reconciler.reconcile(finalElement),
    );
    if (noOpResult.batch.operations.some((operation) => operation.kind !== "commit")) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_CORRECTNESS_MISMATCH",
        "native adapter no-op reconciliation emitted a mutation",
      );
    }
    const noOp = commitReconciled(
      session,
      [noOpResult.encoded],
      String(elements.length + 1),
      phases,
      nowMicros,
      nativeCounters,
    );
    completionCount += noOp.completionCount;
    placementCount += geometryCount(noOp);
    const updatedResult = phase(phases, "adapter", nowMicros, () =>
      reconciler.reconcile(updatedAdapterElement(finalElement)),
    );
    const updated = commitReconciled(
      session,
      [updatedResult.encoded],
      String(elements.length + 2),
      phases,
      nowMicros,
      nativeCounters,
    );
    completionCount += updated.completionCount;
    placementCount += geometryCount(updated);
    return Object.freeze({
      completionCount,
      initial,
      noOp,
      phaseMicros: phaseDifference(phases, before),
      placementCount,
      nativeCounters: Object.freeze({ ...nativeCounters }),
      updated,
    });
  } finally {
    reconciler.dispose();
    session.dispose();
  }
}

function commitReconciled(
  session: NativeSessionHandle,
  encoded: readonly Uint8Array[],
  sceneRevision: string,
  phases: Record<BenchmarkPhase, number>,
  nowMicros: () => number,
  nativeCounters: MutableCounters,
): NativeAdapterCommitEvidence {
  const before = snapshotPhases(phases);
  let commit: NativeWorkloadCommit | undefined;
  for (const batch of encoded) {
    commit = nativeCommit(
      session,
      batch,
      nativeContext(
        sceneRevision,
        "1",
        NATIVE_ADAPTER_COLUMNS,
        NATIVE_ADAPTER_ROWS,
        "native-adapter-frame",
      ),
      phases,
      nowMicros,
    );
    recordNativeCounters(nativeCounters, commit);
  }
  if (commit === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native adapter reconciliation did not publish a completion witness",
    );
  }
  return commitEvidence(commit, encoded.length, phaseDifference(phases, before));
}

function commitEvidence(
  commit: NativeWorkloadCommit,
  completionCount: number,
  phaseMicros: Readonly<Record<BenchmarkPhase, number>>,
): NativeAdapterCommitEvidence {
  const geometry = nativeGeometry(commit);
  const frame = commit.applied.nativeFrame;
  const frameEvidence: JsonValue | null =
    frame === undefined
      ? null
      : {
          cells: frame.cells.length,
          columns: frame.columns,
          cursor:
            frame.cursor === null
              ? null
              : {
                  column: frame.cursor.column,
                  row: frame.cursor.row,
                  shape: frame.cursor.shape,
                  visible: frame.cursor.visible,
                },
          frameHash: frame.frameHash,
          rows: frame.rows,
          spans: frame.spans.length,
          unicodeProfile: frame.unicodeProfile,
        };
  const geometryEvidence: JsonObject = {
    activeConditions: geometry.activeConditions ?? [],
    geometryHash: geometry.geometryHash,
    hitRegions: geometry.hitRegions?.length ?? 0,
    placements: geometry.placements.length,
  };
  const semanticHash = sha256Text(
    serializeCanonicalJson({
      frame: frameEvidence,
      geometry: geometryEvidence,
    }),
  );
  return Object.freeze({
    commit: nativeCommitProof(commit),
    completionCount,
    frame: frameEvidence,
    geometry: geometryEvidence,
    phaseMicros,
    semanticHash,
  });
}

function snapshotPhases(
  phases: Record<BenchmarkPhase, number>,
): Readonly<Record<BenchmarkPhase, number>> {
  return Object.freeze({ ...phases });
}

function phaseDifference(
  after: Record<BenchmarkPhase, number>,
  before: Readonly<Record<BenchmarkPhase, number>>,
): Readonly<Record<BenchmarkPhase, number>> {
  const result = emptyPhases();
  for (const phaseName of PHASES) result[phaseName] = after[phaseName] - before[phaseName];
  return Object.freeze(result);
}

function adapterElementStages(nodeCount: number, suffix: string): readonly UIElement[] {
  const stages: UIElement[] = [];
  let children: UIElement[] = [];
  for (let start = 0; start < nodeCount; start += NATIVE_ADAPTER_STAGE_NODES) {
    const end = Math.min(nodeCount, start + NATIVE_ADAPTER_STAGE_NODES);
    children = [
      ...children,
      ...Array.from({ length: end - start }, (_, offset) => {
        const index = start + offset;
        return Text({ text: `item-${index}-${suffix}`, selectable: index === 0 });
      }),
    ];
    stages.push(adapterView(children));
  }
  return Object.freeze(stages);
}

function updatedAdapterElement(source: UIElement): UIElement {
  const children = source.children.map((child, index) =>
    index === 0 ? Text({ text: "item-0-updated", selectable: true }) : child,
  );
  return adapterView(children);
}

function adapterView(children: readonly UIElement[]): UIElement {
  return jsx("view", {
    children,
    label: "benchmark adapter",
    style: {
      layout: {
        direction: "column",
        height: { kind: "cells", value: NATIVE_ADAPTER_ROWS },
        width: { kind: "cells", value: NATIVE_ADAPTER_COLUMNS },
      },
    },
  });
}

function combineCounters(js: BenchmarkCounters, native: BenchmarkCounters): BenchmarkCounters {
  return Object.freeze({
    allocations: js.allocations + native.allocations,
    bytes: js.bytes + native.bytes,
    cellsScanned: js.cellsScanned + native.cellsScanned,
    changedCells: js.changedCells + native.changedCells,
    nodesVisited: js.nodesVisited + native.nodesVisited,
    queuePeak: Math.max(js.queuePeak, native.queuePeak),
    writeCalls: js.writeCalls + native.writeCalls,
  });
}

function aggregateNativeCounters(...sessions: readonly AdapterSessionResult[]): BenchmarkCounters {
  const result = baseCounters();
  for (const session of sessions) {
    const source = session.nativeCounters;
    result.allocations += source.allocations;
    result.bytes += source.bytes;
    result.cellsScanned += source.cellsScanned;
    result.changedCells += source.changedCells;
    result.nodesVisited += source.nodesVisited;
    result.queuePeak = Math.max(result.queuePeak, source.queuePeak);
    result.writeCalls += source.writeCalls;
  }
  return Object.freeze({ ...result });
}

function geometryCount(evidence: NativeAdapterCommitEvidence): number {
  const geometry = evidence.geometry;
  const placements = geometry["placements"];
  return typeof placements === "number" ? placements : 0;
}

function attestedIdentity(expectedArtifactHash: string | undefined): NativeAdapterIdentityProof {
  const bindingIdentity = loadNativeBinding().artifactIdentity;
  if (bindingIdentity === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
      "native adapter probe requires a verified artifact identity",
    );
  }
  if (expectedArtifactHash !== undefined && expectedArtifactHash !== bindingIdentity.sha256) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      "native adapter probe artifact identity does not match the expected digest",
    );
  }
  const session = createNativeSession({ headless: true });
  try {
    const sessionIdentity = session.artifactIdentity;
    if (sessionIdentity === undefined || sessionIdentity.sha256 !== bindingIdentity.sha256) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
        "native adapter session identity does not match the attested binding",
      );
    }
    return Object.freeze({
      artifact: bindingIdentity.artifact,
      artifactHash: bindingIdentity.sha256,
      bytes: bindingIdentity.bytes,
      cell: bindingIdentity.cell,
      compiler: bindingIdentity.compiler,
      profile: bindingIdentity.profile,
      route: bindingIdentity.route,
      routeHash: bindingIdentity.routeHash,
      runtime: `${process.release.name} ${process.versions.node}`,
      runtimeAbi: bindingIdentity.runtimeAbi,
      sourceRevision: bindingIdentity.sourceRevision,
      sourceTreeSha256: bindingIdentity.sourceTreeSha256,
      target: bindingIdentity.target,
    });
  } finally {
    session.dispose();
  }
}

function checkedNodeCount(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > NATIVE_ADAPTER_MAX_PROBE_NODES) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `native adapter node count must be from 1 through ${NATIVE_ADAPTER_MAX_PROBE_NODES}`,
    );
  }
  return value;
}

function wallClockMicros(): number {
  return Math.max(0, Math.round(performance.now() * 1_000));
}
