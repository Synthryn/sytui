import type { NativeOverlay, NativeSessionHandle } from "@sytui/host-node";
import type { JsonValue } from "@sytui/spec";

import { BenchmarkFailure, type BenchmarkPhase } from "./benchmarks.ts";
import {
  baseCounters,
  emptyPhases,
  finish,
  nativeCommit,
  nativeCommitProof,
  nativeContext,
  nativeFocusBatch,
  nativeGeometry,
  nativePanelBatch,
  nativeRootBatch,
  phase,
  recordNativeCounters,
  withNativeSession,
  W02_MUTABLE_NODE_COUNT,
  W02_NODE_COUNT,
} from "./benchmarks-native-support.ts";
import { nativeTreeSweepCampaign } from "./benchmarks-native-sweep.ts";
import {
  createNativeWorkerEvidence,
  runAttestedNativeWorkerCampaign,
  type NativeWorkerCampaignManager,
} from "./benchmarks-native-worker.ts";
import {
  createNativeBenchmarkInteractionBridge,
  dispatchNativeInputRecord,
  nativeFrameCellProof,
  nativeFrameProof,
  nativeFrameSpanProof,
  nativeRectCenter,
  nativeRectProof,
  nativeScrollProof,
  nativeSizeProof,
  nativeW01FrameEvidence,
} from "./benchmarks-native-evidence.ts";
import {
  nativeInputProof,
  nativeInputRecord,
  nativeInput,
  nativeInputBytesWithRelease,
  runNativeW07Interaction,
} from "./benchmarks-native-interaction.ts";
import type { WorkloadExecution } from "./benchmarks-workloads.ts";

const NATIVE_UNICODE_PROFILES = Object.freeze([
  "sytui-unicode-17-narrow-v1",
  "sytui-unicode-17-cjk-wide-v1",
] as const);
const NATIVE_W04_TEXT = "ASCII cafe\u0301 界🙂 family: 👨‍👩‍👧‍👦 नमस्ते\tend\nnext";

export function runNativeW00(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const commit = withNativeSession((session) =>
    nativeCommit(
      session,
      nativeRootBatch(1, "empty-shell"),
      nativeContext("1", "1", 80, 24, "w00-frame"),
      phases,
      nowMicros,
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

function runNativeW01Session(
  session: NativeSessionHandle,
  baseline: ReturnType<typeof nativeCommit>,
  overlay: NativeOverlay,
  targetNodes: readonly number[],
  phases: Record<BenchmarkPhase, number>,
  nowMicros: () => number,
): Readonly<{
  readonly column: number;
  readonly commit: ReturnType<typeof nativeCommit>;
  readonly focus: ReturnType<typeof nativeInputRecord>;
  readonly focusReceipt: ReturnType<typeof dispatchNativeInputRecord>;
  readonly frameEvidence: ReturnType<typeof nativeW01FrameEvidence>;
  readonly input: ReturnType<typeof nativeInput>;
  readonly overlayPlacement: ReturnType<typeof nativeGeometry>["placements"][number];
  readonly pointerReceipt: ReturnType<typeof dispatchNativeInputRecord>;
  readonly row: number;
}> {
  const commit = nativeCommit(
    session,
    nativePanelBatch(1),
    nativeContext("1", "1", 120, 40, "w01-frame", targetNodes, [overlay]),
    phases,
    nowMicros,
  );
  const geometry = nativeGeometry(commit);
  const overlayPlacement = geometry.placements.find(
    (placement) => placement.nativeNode === overlay.id && placement.isOverlay,
  );
  const clipped = overlayPlacement?.clippedRect;
  if (overlayPlacement === undefined || clipped === null || clipped === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W01 overlay did not publish visible clipped geometry",
    );
  }
  if (overlayPlacement.zIndex <= 0 || clipped.width >= overlayPlacement.rect.width) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W01 overlay receipt did not prove clipping and paint order",
    );
  }
  const baselineFrame = baseline.applied.nativeFrame;
  if (baselineFrame === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W01 baseline did not publish frame evidence",
    );
  }
  const frameEvidence = nativeW01FrameEvidence(
    commit.applied,
    baselineFrame,
    overlayPlacement,
    clipped,
    { column: 22, row: 4, text: "underlay" },
  );
  const fixture = createNativeBenchmarkInteractionBridge(commit.applied, targetNodes, [3]);
  try {
    const [column, row] = nativeRectCenter(clipped);
    const input = phase(phases, "native-input", nowMicros, () =>
      nativeInput(session, nativeInputBytesWithRelease(column, row), commit.applied.transaction),
    );
    const focus = nativeInputRecord(input, "focus");
    const pointer = nativeInputRecord(input, "mouse");
    const release = nativeInputRecord(input, "mouse", "release");
    if (
      focus.event.type !== "focus" ||
      !focus.event.focused ||
      pointer.event.type !== "mouse" ||
      pointer.target === null ||
      pointer.event.action !== "press"
    ) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native W01 interaction receipts did not contain focus and pointer evidence",
      );
    }
    const focusReceipt = dispatchNativeInputRecord(fixture.bridge, focus);
    if (focusReceipt.targetId !== 3n) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native W01 focus receipt did not come from the shared focus manager",
      );
    }
    const pointerReceipt = dispatchNativeInputRecord(fixture.bridge, pointer);
    if (pointerReceipt.targetId !== 3n) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native W01 pointer receipt did not route through the shared host",
      );
    }
    dispatchNativeInputRecord(fixture.bridge, release);
    return Object.freeze({
      column,
      commit,
      focus,
      focusReceipt,
      frameEvidence,
      input,
      overlayPlacement,
      pointerReceipt,
      row,
    });
  } finally {
    fixture.bridge.close();
    void fixture.host.close();
  }
}

export function runNativeW01(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const overlay: NativeOverlay = Object.freeze({
    clipToOwner: true,
    height: 8,
    id: "100",
    owner: "3",
    width: 30,
    x: 20,
    y: 1,
    zIndex: 10,
  });
  const targetNodes = Object.freeze([1, 2, 3, 4, 5, 6, 7]);
  const baseline = withNativeSession((session) =>
    nativeCommit(
      session,
      nativePanelBatch(1),
      nativeContext("1", "1", 120, 40, "w01-frame", targetNodes),
      phases,
      nowMicros,
    ),
  );
  const interaction = withNativeSession((session) =>
    runNativeW01Session(session, baseline, overlay, targetNodes, phases, nowMicros),
  );
  const { commit, focus, focusReceipt, frameEvidence, input, overlayPlacement, pointerReceipt } =
    interaction;
  recordNativeCounters(counters, commit);
  const geometry = nativeGeometry(commit);
  return finish(
    "navbar-sidebar-panel-modal-focus-pointer",
    {
      commit: nativeCommitProof(commit),
      focus: {
        focused: focus.event.type === "focus" && focus.event.focused,
        receiptTarget: focusReceipt.targetId?.toString(10) ?? null,
        target: focusReceipt.targetId?.toString(10) ?? null,
      },
      frame: commit.applied.frame ?? commit.output?.frame ?? null,
      nativeFrame: nativeFrameProof(frameEvidence.frame, ["界"]),
      geometryHash: geometry.geometryHash,
      input: nativeInputProof(input),
      overlay: {
        clippedRect: nativeRectProof(overlayPlacement.clippedRect),
        nativeNode: overlayPlacement.nativeNode,
        rect: nativeRectProof(overlayPlacement.rect),
        sourceOwner: frameEvidence.sourceOwner,
        sourceRect: nativeRectProof(frameEvidence.sourceRect),
        sourceSpan: nativeFrameSpanProof(frameEvidence.sourceSpan),
        span: nativeFrameSpanProof(frameEvidence.overlaySpan),
        cells: {
          continuation: nativeFrameCellProof(frameEvidence.continuationCell),
          head: nativeFrameCellProof(frameEvidence.headCell),
        },
        underlay: frameEvidence.underlay,
        underlayCell: nativeFrameCellProof(frameEvidence.underlayCell),
        underlaySpan: nativeFrameSpanProof(frameEvidence.underlaySpan),
        zIndex: overlayPlacement.zIndex,
      },
      pointerReceiptTarget: pointerReceipt.targetId?.toString(10) ?? null,
      placements: geometry.placements.length,
      queue: commit.acknowledgement.queued,
    },
    phases,
    counters,
  );
}

export function runNativeW02(
  _nowMicros: () => number,
  workerManager?: NativeWorkerCampaignManager,
): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const outcomes: JsonValue[] = [];
  const completionEvidence: JsonValue[] = [];
  const mutationPercentages = [0, 1, 10, 100];
  const mutationCounts = mutationPercentages.map((percentage) =>
    Math.min(W02_MUTABLE_NODE_COUNT, Math.floor((W02_NODE_COUNT * percentage) / 100)),
  );
  const sweeps = nativeTreeSweepCampaign(mutationCounts, 1, phases, workerManager);
  for (const [index, percentage] of mutationPercentages.entries()) {
    const mutationCount = Math.min(
      W02_MUTABLE_NODE_COUNT,
      Math.floor((W02_NODE_COUNT * percentage) / 100),
    );
    const result = sweeps[index];
    if (result === undefined) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        "native W02 worker campaign omitted a mutation interval",
      );
    }
    for (const commit of result.commits) recordNativeCounters(counters, commit);
    const finalCommit = result.commits[result.commits.length - 1];
    if (finalCommit === undefined) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native benchmark mutation sweep produced no applied commit",
      );
    }
    const expectedLastMutationHandle = mutationCount === 0 ? null : mutationCount + 1;
    if (
      result.requestedMutations !== mutationCount ||
      result.requestedHandleRange.first !== (mutationCount === 0 ? null : 2) ||
      result.requestedHandleRange.last !== expectedLastMutationHandle ||
      finalCommit.nodeCount !== W02_NODE_COUNT ||
      result.commits.some(
        (commit, commitIndex) =>
          commit.nodeCount < 1 ||
          commit.nodeCount > W02_NODE_COUNT ||
          (commitIndex > 0 &&
            commit.nodeCount < (result.commits[commitIndex - 1]?.nodeCount ?? 0)) ||
          (commitIndex >= result.baseCommitCount && commit.nodeCount !== W02_NODE_COUNT),
      )
    ) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        `native W02 expected contiguous requests and a retained-node count ending at ${W02_NODE_COUNT}`,
      );
    }
    const finalGeometry = nativeGeometry(finalCommit);
    if (result.workerEvidence.length !== result.commits.length) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        "native W02 worker phase evidence did not cover every commit",
      );
    }
    completionEvidence.push(
      createNativeWorkerEvidence(
        result.workerArtifactHash,
        result.workerBuildDigest,
        result.workerEvidence,
      ),
    );
    outcomes.push({
      mutableNodeCount: W02_MUTABLE_NODE_COUNT,
      mutationPercent: percentage,
      requestedMutations: mutationCount,
      requestedHandleRange: {
        first: result.requestedHandleRange.first?.toString(10) ?? null,
        last: result.requestedHandleRange.last?.toString(10) ?? null,
      },
      finalGeometryHash: finalGeometry.geometryHash,
      finalNodeCount: finalCommit.nodeCount,
      receipts: result.commits.map(nativeCommitProof),
      revision: finalCommit.applied.sceneRevision,
    });
  }
  return finish(
    "5k-retained-tree-mutation-sweep",
    outcomes,
    phases,
    counters,
    completionEvidence,
    sweeps.reduce((total, sweep) => total + sweep.excludedMicros, 0),
  );
}

/** Exercise Unicode through the native frame witness, not a TypeScript renderer. */
export function runNativeW04(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const outputs: JsonValue[] = [];
  for (const profile of NATIVE_UNICODE_PROFILES) {
    const commit = withNativeSession((session) =>
      nativeCommit(
        session,
        nativeRootBatch(1, NATIVE_W04_TEXT, 80, 8),
        nativeContext("1", "1", 80, 8, `w04-${profile}`),
        phases,
        nowMicros,
      ),
    );
    const frame = commit.applied.nativeFrame;
    if (frame === undefined) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        `native W04 ${profile} did not publish frame evidence`,
      );
    }
    const geometry = nativeGeometry(commit);
    recordNativeCounters(counters, commit);
    outputs.push({
      frame: commit.applied.frame ?? null,
      geometryHash: geometry.geometryHash,
      nativeFrame: nativeFrameProof(frame, ["界", "🙂", "👨‍👩‍👧‍👦", "नमस्ते"]),
      profile,
    });
  }
  return finish("native-unicode-grapheme-and-width-evidence", outputs, phases, counters);
}

/** Exercise native composition across the sparse/full route dimensions. */
export function runNativeW08(
  _nowMicros: () => number,
  workerManager?: NativeWorkerCampaignManager,
): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const routeRecords: JsonValue[] = [];
  const completionEvidence: JsonValue[] = [];
  const dimensions = [
    { columns: 1, rows: 1, spans: 0 },
    { columns: 20, rows: 1, spans: 1 },
    { columns: 80, rows: 24, spans: 6 },
    { columns: 120, rows: 40, spans: 80 },
  ] as const;
  const routeKinds = ["direct", "multiplexer", "ssh-shaped"] as const;
  const inputs = routeKinds.flatMap((route) =>
    dimensions.map((size) => ({
      bytes: nativeRootBatch(1, `${route}:${String(size.spans)}`, size.columns, size.rows),
      context: nativeContext(
        "1",
        "1",
        size.columns,
        size.rows,
        `w08-${route}-${String(size.columns)}x${String(size.rows)}`,
      ),
    })),
  );
  const scenarios =
    workerManager?.runCampaign(
      inputs.map((input) => [input]),
      "W08",
    ) ??
    runAttestedNativeWorkerCampaign(
      inputs.map((input) => [input]),
      "W08",
    );
  let excludedMicros = 0;
  for (const [scenarioIndex, [currentRoute, currentSize]] of routeKinds
    .flatMap((route) => dimensions.map((size) => [route, size] as const))
    .entries()) {
    const scenario = scenarios[scenarioIndex];
    if (scenario === undefined) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        "native W08 worker campaign did not return every scenario",
      );
    }
    phases["native-completion"] += scenario.workerEvidence.reduce(
      (total, evidence) => total + evidence.workerPhases.totalMicros,
      0,
    );
    excludedMicros += scenario.excludedMicros;
    const commit = scenario.commits[0];
    if (commit === undefined || scenario.workerEvidence.length !== 1) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        "native W08 worker phase evidence did not cover its commit",
      );
    }
    recordNativeCounters(counters, commit);
    const geometry = nativeGeometry(commit);
    completionEvidence.push(scenario.evidence);
    routeRecords.push({
      dimensions: currentSize,
      frame: commit.nativeFrameHash ?? null,
      geometryHash: geometry.geometryHash,
      route: currentRoute,
    });
  }
  return finish(
    "native-sparse-full-composition-across-routes",
    routeRecords,
    phases,
    counters,
    completionEvidence,
    excludedMicros,
  );
}

export function runNativeW07(nowMicros: () => number): WorkloadExecution {
  const phases = emptyPhases();
  const counters = baseCounters();
  const targetNodes = Object.freeze([1, 2, 3, 4]);
  const interaction = runNativeW07Interaction(
    nowMicros,
    (name, work) => phase(phases, name, nowMicros, work),
    (session, overlays) =>
      nativeCommit(
        session,
        nativeFocusBatch(1),
        nativeContext("1", "1", 80, 24, "w07-frame", targetNodes, overlays),
        phases,
        nowMicros,
      ),
  );
  const {
    commit,
    escape,
    escapeReceipt,
    focus,
    focusReceipt,
    frame,
    frameEvidence,
    input,
    modalPlacement,
    modalPointer,
    modalPointerReceipt,
    navigation,
    popoverPlacement,
    popoverPointer,
    popoverPointerReceipt,
    scrollContainer,
  } = interaction;
  recordNativeCounters(counters, commit);
  const geometry = nativeGeometry(commit);
  return finish(
    "overlays-transparency-clipping-scrolling-wide-spans-focus-trap",
    {
      commit: nativeCommitProof(commit),
      focus: {
        focused: focus.event.type === "focus" && focus.event.focused,
        receiptTarget: focusReceipt.targetId?.toString(10) ?? null,
        target: focusReceipt.targetId?.toString(10) ?? null,
      },
      escape: {
        handled: escapeReceipt.handled,
        key: escape.event.type === "key" ? escape.event.key : null,
        receiptTarget: escapeReceipt.targetId?.toString(10) ?? null,
      },
      frame: commit.applied.frame ?? commit.output?.frame ?? null,
      nativeFrame: nativeFrameProof(frame, []),
      frameEvidence: {
        modal: {
          cells: {
            continuation: nativeFrameCellProof(frameEvidence.modal.continuationCell),
            head: nativeFrameCellProof(frameEvidence.modal.headCell),
          },
          sourceOwner: frameEvidence.modal.sourceOwner,
          sourceRect: nativeRectProof(frameEvidence.modal.sourceRect),
          sourceSpan: nativeFrameSpanProof(frameEvidence.modal.sourceSpan),
          span: nativeFrameSpanProof(frameEvidence.modal.markerSpan),
          underlay: frameEvidence.modal.underlay,
          underlayCell: nativeFrameCellProof(frameEvidence.modal.underlayCell),
          underlaySpan: nativeFrameSpanProof(frameEvidence.modal.underlaySpan),
        },
        popover: {
          cells: {
            continuation: nativeFrameCellProof(frameEvidence.popover.continuationCell),
            head: nativeFrameCellProof(frameEvidence.popover.headCell),
          },
          sourceOwner: frameEvidence.popover.sourceOwner,
          sourceRect: nativeRectProof(frameEvidence.popover.sourceRect),
          sourceSpan: nativeFrameSpanProof(frameEvidence.popover.sourceSpan),
          span: nativeFrameSpanProof(frameEvidence.popover.markerSpan),
          underlay: frameEvidence.popover.underlay,
          underlayCell: nativeFrameCellProof(frameEvidence.popover.underlayCell),
          underlaySpan: nativeFrameSpanProof(frameEvidence.popover.underlaySpan),
        },
      },
      geometryHash: geometry.geometryHash,
      hitRegions: geometry.hitRegions?.length ?? 0,
      input: input.map(nativeInputProof),
      modal: {
        clippedRect: nativeRectProof(modalPlacement.clippedRect),
        nativeNode: modalPlacement.nativeNode,
        pointerTarget: modalPointer.target?.node ?? null,
        pointerReceiptTarget: modalPointerReceipt.targetId?.toString(10) ?? null,
        rect: nativeRectProof(modalPlacement.rect),
        zIndex: modalPlacement.zIndex,
      },
      navigation: {
        activeScopeId: navigation.activeScopeId,
        after: navigation.after?.toString(10) ?? null,
        before: navigation.before?.toString(10) ?? null,
        contained: navigation.contained,
        restored: navigation.restored?.toString(10) ?? null,
      },
      popover: {
        clippedRect: nativeRectProof(popoverPlacement.clippedRect),
        nativeNode: popoverPlacement.nativeNode,
        pointerTarget: popoverPointer.target?.node ?? null,
        pointerReceiptTarget: popoverPointerReceipt.targetId?.toString(10) ?? null,
        rect: nativeRectProof(popoverPlacement.rect),
        zIndex: popoverPlacement.zIndex,
      },
      placements: geometry.placements.length,
      queue: commit.acknowledgement.queued,
      scroll: {
        content: nativeRectProof(scrollContainer.contentRect),
        extent: nativeSizeProof(scrollContainer.scrollExtent),
        offset: nativeScrollProof(scrollContainer.scrollOffset),
      },
    },
    phases,
    counters,
  );
}
