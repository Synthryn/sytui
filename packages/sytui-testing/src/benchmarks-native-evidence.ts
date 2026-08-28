import {
  createNativeInteractionRouteBridge,
  InputInteractionHost,
  type InputInteractionArtifactSnapshot,
  type InputInteractionReceipt,
  type NativeAppliedCommit,
  type NativeFrameSnapshot,
  type NativeGeometryHitRegion,
  type NativeGeometryPlacement,
  type NativeInteractionEvidence,
  type NativeInteractionHitRegion,
  type NativeInteractionRouteBridge,
  type NativeInputRecord,
  type SemanticEvent,
  type SemanticEventTarget,
} from "@sytui/host-node";
import {
  createAccessibilitySnapshot,
  CommandRegistry,
  EventDispatcher,
  FocusManager,
  HitTester,
  type InteractionTarget,
} from "@sytui/core";
import type { JsonValue } from "@sytui/spec";

import { BenchmarkFailure } from "./benchmarks.ts";

export {
  nativeFrameCellProof,
  nativeFrameProof,
  nativeFrameSpanProof,
} from "./benchmarks-native-frame.ts";

export type NativeRect = Readonly<{
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}>;

export interface NativeBridgeFixture {
  readonly bridge: NativeInteractionRouteBridge;
  readonly focus: FocusManager;
  readonly host: InputInteractionHost;
}

export interface NativeOverlayFrameEvidence {
  readonly continuationCell: NativeFrameSnapshot["cells"][number];
  readonly headCell: NativeFrameSnapshot["cells"][number];
  readonly markerSpan: NativeFrameSnapshot["spans"][number];
  readonly sourceOwner: string;
  readonly sourceRect: NativeRect;
  readonly sourceSpan: NativeFrameSnapshot["spans"][number];
  readonly underlay: Readonly<{ readonly column: number; readonly row: number }>;
  readonly underlayCell: NativeFrameSnapshot["cells"][number];
  readonly underlaySpan: NativeFrameSnapshot["spans"][number];
}

function nativeInputTarget(target: NativeInputRecord["target"]): SemanticEventTarget | null {
  if (target === null) return null;
  try {
    return Object.freeze({
      generation: BigInt(target.generation),
      node: BigInt(target.node),
      session: BigInt(target.session),
    });
  } catch (cause: unknown) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native input target is not numeric: ${cause instanceof Error ? cause.message : "unknown target"}`,
    );
  }
}

function nativeInputSemanticEvent(record: NativeInputRecord): SemanticEvent {
  const sequence = BigInt(record.sequence);
  const target = nativeInputTarget(record.target);
  const event = record.event;
  if (event.type === "key") {
    return Object.freeze({
      key: event.key.length === 1 ? event.key : event.key.toLowerCase(),
      kind: "key",
      modifiers: event.modifiers.map((modifier) => (modifier === "ctrl" ? "control" : modifier)),
      modifierBits: 0,
      phase: event.eventType ?? "press",
      sequence,
      target,
      text: event.text ?? null,
      token: null,
    });
  }
  if (event.type === "focus") {
    return Object.freeze({
      focused: event.focused,
      kind: "focus",
      sequence,
      target,
    });
  }
  if (event.type === "mouse") {
    return Object.freeze({
      button: event.button,
      column: event.column,
      deltaColumn: event.deltaColumn ?? 0,
      deltaRow: event.delta,
      kind: "pointer",
      modifiers: event.modifiers.map((modifier) => (modifier === "ctrl" ? "control" : modifier)),
      modifierBits: 0,
      phase: event.action,
      pointer: 1n,
      row: event.row,
      sequence,
      target,
    });
  }
  throw new BenchmarkFailure(
    "SYTUI_BENCHMARK_WORKLOAD_FAILED",
    `native benchmark expected focus or mouse input, received ${event.type}`,
  );
}

export function dispatchNativeInputRecord(
  bridge: NativeInteractionRouteBridge,
  record: NativeInputRecord,
): InputInteractionReceipt {
  const result = bridge.dispatch(nativeInputSemanticEvent(record));
  if (!result.ok || result.value === null) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      result.ok ? "native interaction bridge returned no receipt" : result.error.remedy,
    );
  }
  return result.value;
}

function nativeBridgeTarget(
  node: string,
  generation: string,
  session: string,
): SemanticEventTarget {
  try {
    return Object.freeze({
      generation: BigInt(generation),
      node: BigInt(node),
      session: BigInt(session),
    });
  } catch (cause: unknown) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native geometry target is not numeric: ${cause instanceof Error ? cause.message : "unknown target"}`,
    );
  }
}

function nativeRectFromGeometry(
  rect: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  }>,
): NativeRect {
  return Object.freeze({
    column: rect.column,
    height: rect.height,
    row: rect.row,
    width: rect.width,
  });
}

function nativeInteractionRegion(
  region: NativeGeometryHitRegion,
  modalNode: number | null,
  session: string,
): NativeInteractionHitRegion {
  return Object.freeze({
    owner: nativeBridgeTarget(region.owner.node, region.owner.generation, session),
    ownerSpan:
      region.ownerSpan === undefined || region.ownerSpan === null
        ? region.ownerSpan
        : nativeRectFromGeometry(region.ownerSpan),
    paintOrder: region.paintOrder,
    rect: nativeRectFromGeometry(region.rect),
    scrollOffset: {
      column: region.scrollOffset.columns,
      row: region.scrollOffset.rows,
    },
    target: nativeBridgeTarget(region.target.node, region.target.generation, session),
    ...(region.clipRect === undefined
      ? {}
      : { clipRect: region.clipRect === null ? null : nativeRectFromGeometry(region.clipRect) }),
    ...(modalNode !== null && region.target.node === String(modalNode)
      ? { layer: "modal" as const }
      : {}),
    visible: region.visible,
  });
}

function nativeInteractionArtifacts(
  applied: NativeAppliedCommit,
  targetNodes: readonly number[],
  modalNode: number | null,
  rootFocusNodes: readonly number[],
  modalFocusNodes: readonly number[],
): InputInteractionArtifactSnapshot {
  const geometry = applied.geometry;
  if (geometry === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${applied.transaction} did not publish interaction geometry`,
    );
  }
  const nativeHitRegions = geometry.hitRegions;
  if (nativeHitRegions === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${applied.transaction} did not publish hit geometry`,
    );
  }
  const targetIds = new Set(targetNodes);
  const placements = new Map(
    geometry.placements
      .filter((placement) => !placement.isOverlay)
      .map((placement) => [placement.nativeNode, placement]),
  );
  const targets: InteractionTarget[] = targetNodes.map((node) =>
    (() => {
      const placement = placements.get(String(node));
      const parent = placement?.owner;
      const parentId =
        parent !== undefined && parent !== null && targetIds.has(Number(parent))
          ? BigInt(parent)
          : null;
      return Object.freeze({
        disabled: false,
        focusable: rootFocusNodes.includes(node) || modalFocusNodes.includes(node),
        layer: modalNode === node ? ("modal" as const) : ("content" as const),
        nodeId: BigInt(node),
        parentId,
        pointerEvents: "auto" as const,
        visible: placement?.visible ?? true,
      });
    })(),
  );
  const hitRegions: Array<InputInteractionArtifactSnapshot["hitRegions"][number]> = [];
  for (const region of nativeHitRegions) {
    if (!targetIds.has(Number(region.target.node)) || !targetIds.has(Number(region.owner.node))) {
      continue;
    }
    const native = nativeInteractionRegion(region, modalNode, applied.sessionGeneration);
    hitRegions.push(
      Object.freeze({
        clipRect: native.clipRect,
        disabled: false,
        layer: native.layer ?? "content",
        ownerId: BigInt(region.owner.node),
        ownerSpan: native.ownerSpan,
        paintOrder: native.paintOrder ?? 0,
        pointerEvents: "auto",
        rect: native.rect,
        targetId: BigInt(region.target.node),
        visible: native.visible ?? true,
      }),
    );
  }
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [],
    revision: BigInt(applied.sceneRevision),
    sessionGeneration: BigInt(applied.sessionGeneration),
  });
  if (!accessibility.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark interaction accessibility failed: ${accessibility.error.code}`,
    );
  }
  return Object.freeze({
    accessibility: accessibility.value,
    bindings: Object.freeze([]),
    focusOrder: Object.freeze([...rootFocusNodes, ...modalFocusNodes].map(BigInt)),
    focusScopes: Object.freeze([
      Object.freeze({ id: "root", nodeIds: Object.freeze(rootFocusNodes.map(BigInt)) }),
      ...(modalNode === null
        ? []
        : [
            Object.freeze({
              id: "modal",
              invokerId: rootFocusNodes[0] === undefined ? null : BigInt(rootFocusNodes[0]),
              modal: true,
              nodeIds: Object.freeze(modalFocusNodes.map(BigInt)),
              parentId: "root",
            }),
          ]),
    ]),
    hitRegions: Object.freeze(hitRegions),
    parents: Object.freeze(
      targets.map((target) => ({ childId: target.nodeId, parentId: target.parentId })),
    ),
    sceneRevision: applied.sceneRevision,
    sessionGeneration: applied.sessionGeneration,
    targets: Object.freeze(targets),
  });
}

export function createNativeBenchmarkInteractionBridge(
  applied: NativeAppliedCommit,
  targetNodes: readonly number[],
  rootFocusNodes: readonly number[],
  modalNode: number | null = null,
  modalFocusNodes: readonly number[] = [],
): NativeBridgeFixture {
  const focus = new FocusManager();
  const host = new InputInteractionHost({
    commands: new CommandRegistry(),
    dispatcher: new EventDispatcher(),
    focus,
    hitTester: new HitTester(),
  });
  const artifacts = nativeInteractionArtifacts(
    applied,
    targetNodes,
    modalNode,
    rootFocusNodes,
    modalFocusNodes,
  );
  const replaced = host.replaceArtifacts(artifacts);
  if (!replaced.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark interaction artifacts failed: ${replaced.error.code}`,
    );
  }
  const geometry = applied.geometry;
  if (geometry === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark interaction geometry is missing",
    );
  }
  const nativeHitRegions = geometry.hitRegions;
  if (nativeHitRegions === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark interaction geometry did not publish hit regions",
    );
  }
  const evidence: NativeInteractionEvidence = {
    commit: {
      acknowledged: true,
      geometry,
      rootEpoch: applied.rootEpoch,
      sceneRevision: applied.sceneRevision,
      sessionGeneration: applied.sessionGeneration,
      transaction: applied.transaction,
      viewport: { columns: applied.columns, rows: applied.rows },
    },
    focusCandidates: [],
    hitRegions: nativeHitRegions.map((region) =>
      nativeInteractionRegion(region, modalNode, applied.sessionGeneration),
    ),
    sceneRevision: applied.sceneRevision,
    sessionGeneration: applied.sessionGeneration,
    targets: targetNodes.map((node) =>
      nativeBridgeTarget(String(node), "1", applied.sessionGeneration),
    ),
  };
  const bridge = createNativeInteractionRouteBridge({
    interaction: host,
    routeGeneration: "native-benchmark",
    sessionGeneration: applied.sessionGeneration,
  });
  const published = bridge.publish(evidence);
  if (!published.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark interaction evidence failed: ${published.error.code}`,
    );
  }
  return Object.freeze({ bridge, focus, host });
}

export function nativeRectCenter(rect: NativeRect): readonly [number, number] {
  if (rect.width === 0 || rect.height === 0) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark interaction rectangle is empty",
    );
  }
  return [rect.column + Math.floor(rect.width / 2), rect.row + Math.floor(rect.height / 2)];
}

export function nativeRectProof(rect: NativeRect | null): JsonValue {
  return rect === null
    ? null
    : { column: rect.column, height: rect.height, row: rect.row, width: rect.width };
}

export function nativeSizeProof(
  size: Readonly<{ readonly width: number; readonly height: number }>,
): JsonValue {
  return { height: size.height, width: size.width };
}

export function nativeScrollProof(
  scroll: Readonly<{ readonly columns: number; readonly rows: number }>,
): JsonValue {
  return { columns: scroll.columns, rows: scroll.rows };
}

export function nativeRectIntersection(left: NativeRect, right: NativeRect): NativeRect | null {
  const column = Math.max(left.column, right.column);
  const row = Math.max(left.row, right.row);
  const rightColumn = Math.min(left.column + left.width, right.column + right.width);
  const bottomRow = Math.min(left.row + left.height, right.row + right.height);
  if (rightColumn <= column || bottomRow <= row) return null;
  return { column, row, width: rightColumn - column, height: bottomRow - row };
}

export interface NativeW01FrameEvidence {
  readonly frame: NativeFrameSnapshot;
  readonly continuationCell: NativeFrameSnapshot["cells"][number];
  readonly headCell: NativeFrameSnapshot["cells"][number];
  readonly overlaySpan: NativeFrameSnapshot["spans"][number];
  readonly sourceOwner: string;
  readonly sourceRect: NativeRect;
  readonly sourceSpan: NativeFrameSnapshot["spans"][number];
  readonly underlay: Readonly<{ readonly column: number; readonly row: number }>;
  readonly underlayCell: NativeFrameSnapshot["cells"][number];
  readonly underlaySpan: NativeFrameSnapshot["spans"][number];
}

export function nativeFrameEvidence(applied: NativeAppliedCommit): NativeFrameSnapshot {
  const frame = applied.nativeFrame;
  if (frame === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${applied.transaction} did not publish frame evidence`,
    );
  }
  if (frame.columns !== applied.columns || frame.rows !== applied.rows) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${applied.transaction} published mismatched frame dimensions`,
    );
  }
  return frame;
}

function frameSpanIntersects(
  span: NativeFrameSnapshot["spans"][number],
  rect: NativeRect,
): boolean {
  return (
    span.column < rect.column + rect.width &&
    span.column + span.width > rect.column &&
    span.row < rect.row + rect.height &&
    span.row + 1 > rect.row
  );
}

function sameNativeRect(left: NativeRect, right: NativeRect): boolean {
  return (
    left.column === right.column &&
    left.row === right.row &&
    left.width === right.width &&
    left.height === right.height
  );
}

function nativeRectContainsSpan(
  rect: NativeRect,
  column: number,
  row: number,
  width: number,
): boolean {
  return (
    column >= rect.column &&
    row >= rect.row &&
    column + width <= rect.column + rect.width &&
    row + 1 <= rect.row + rect.height
  );
}

function nativeFrameCell(
  frame: NativeFrameSnapshot,
  column: number,
  row: number,
): NativeFrameSnapshot["cells"][number] | undefined {
  if (column < 0 || row < 0 || column >= frame.columns || row >= frame.rows) return undefined;
  return frame.cells[row * frame.columns + column];
}

function nativeFrameSpanAt(
  frame: NativeFrameSnapshot,
  column: number,
  row: number,
): NativeFrameSnapshot["spans"][number] | undefined {
  const cell = nativeFrameCell(frame, column, row);
  if (cell?.spanId === null || cell === undefined) return undefined;
  return frame.spans.find((span) => span.id === cell.spanId);
}

type NativeWideSpanEvidence = Readonly<{
  readonly continuationCell: NativeFrameSnapshot["cells"][number];
  readonly headCell: NativeFrameSnapshot["cells"][number];
  readonly span: NativeFrameSnapshot["spans"][number];
}>;

function nativeFrameWideSpan(
  frame: NativeFrameSnapshot,
  marker: string,
  column: number,
  row: number,
  label: string,
): NativeWideSpanEvidence {
  const span = frame.spans.find(
    (candidate) =>
      candidate.text === marker &&
      candidate.width === 2 &&
      candidate.column === column &&
      candidate.row === row,
  );
  if (span === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native ${label} frame did not publish the translated wide ${marker} span`,
    );
  }
  const headCell = nativeFrameCell(frame, span.column, span.row);
  const continuationCell = nativeFrameCell(frame, span.column + 1, span.row);
  if (
    headCell === undefined ||
    continuationCell === undefined ||
    headCell.kind !== "head" ||
    headCell.spanId !== span.id ||
    continuationCell.kind !== "continuation" ||
    continuationCell.spanId !== span.id ||
    continuationCell.headOffset !== 1
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native ${label} ${marker} span and cell witnesses were inconsistent`,
    );
  }
  return Object.freeze({ continuationCell, headCell, span });
}

function nativeUnderlayLocationIsValid(
  clipped: NativeRect,
  underlay: Readonly<{ readonly column: number; readonly row: number; readonly text: string }>,
): boolean {
  return (
    underlay.text.length > 0 &&
    underlay.column >= clipped.column &&
    underlay.row >= clipped.row &&
    underlay.column + underlay.text.length <= clipped.column + clipped.width &&
    underlay.row < clipped.row + clipped.height
  );
}

function nativeUnderlayCellMatches(
  frame: NativeFrameSnapshot,
  baseline: NativeFrameSnapshot,
  column: number,
  row: number,
  expected: string | undefined,
): boolean {
  const baselineCell = nativeFrameCell(baseline, column, row);
  const cell = nativeFrameCell(frame, column, row);
  const baselineSpan = nativeFrameSpanAt(baseline, column, row);
  const span = nativeFrameSpanAt(frame, column, row);
  return (
    baselineCell?.kind !== "empty" &&
    cell?.kind !== "empty" &&
    baselineSpan?.text === expected &&
    span?.text === expected &&
    baselineSpan?.width === 1 &&
    span?.width === 1 &&
    baselineSpan?.styleId === span?.styleId &&
    baselineCell?.kind === cell?.kind &&
    baselineCell?.headOffset === cell?.headOffset
  );
}

function nativeUnderlayWitness(
  frame: NativeFrameSnapshot,
  baseline: NativeFrameSnapshot,
  clipped: NativeRect,
  underlay: Readonly<{ readonly column: number; readonly row: number; readonly text: string }>,
  label: string,
): Readonly<{
  readonly cell: NativeFrameSnapshot["cells"][number];
  readonly span: NativeFrameSnapshot["spans"][number];
}> {
  if (!nativeUnderlayLocationIsValid(clipped, underlay)) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native ${label} underlay witness is outside the transparent overlay location`,
    );
  }
  let firstCell: NativeFrameSnapshot["cells"][number] | undefined;
  let firstSpan: NativeFrameSnapshot["spans"][number] | undefined;
  for (let offset = 0; offset < underlay.text.length; offset += 1) {
    const column = underlay.column + offset;
    const expected = underlay.text[offset];
    if (!nativeUnderlayCellMatches(frame, baseline, column, underlay.row, expected)) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        `native ${label} underlay content was cleared or replaced at (${column},${underlay.row})`,
      );
    }
    const cell = nativeFrameCell(frame, column, underlay.row);
    const span = nativeFrameSpanAt(frame, column, underlay.row);
    firstCell ??= cell;
    firstSpan ??= span;
  }
  if (firstCell === undefined || firstSpan === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native ${label} underlay witness did not publish a nonempty cell`,
    );
  }
  return Object.freeze({ cell: firstCell, span: firstSpan });
}

export function nativeW01FrameEvidence(
  applied: NativeAppliedCommit,
  baseline: NativeFrameSnapshot,
  placement: NativeGeometryPlacement,
  clipped: NativeRect,
  underlay: Readonly<{ readonly column: number; readonly row: number; readonly text: string }>,
): NativeW01FrameEvidence {
  const frame = nativeFrameEvidence(applied);
  const sourceRegion = applied.geometry?.hitRegions?.find(
    (region) =>
      region.target.node === "3" &&
      region.owner.node === "3" &&
      region.clipRect !== undefined &&
      region.clipRect !== null &&
      sameNativeRect(region.clipRect, clipped),
  );
  const sourceRect = sourceRegion?.ownerSpan ?? null;
  if (
    sourceRegion === undefined ||
    sourceRect === null ||
    !placement.isOverlay ||
    placement.owner !== sourceRegion.owner.node ||
    placement.clippedRect === null ||
    !sameNativeRect(nativeRectFromGeometry(placement.clippedRect), clipped)
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W01 frame did not publish an overlay source geometry witness",
    );
  }
  const sourceSpans = baseline.spans.filter(
    (span) => span.text === "界" && span.width === 2 && frameSpanIntersects(span, sourceRect),
  );
  const sourceSpan = sourceSpans.length === 1 ? sourceSpans[0] : undefined;
  if (sourceSpan === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W01 baseline did not publish a source-bound wide span",
    );
  }
  if (!nativeRectContainsSpan(sourceRect, sourceSpan.column, sourceSpan.row, sourceSpan.width)) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W01 baseline source span was not contained by its owner geometry",
    );
  }
  const overlayColumn = placement.contentRect.column + sourceSpan.column - sourceRect.column;
  const overlayRow = placement.contentRect.row + sourceSpan.row - sourceRect.row;
  if (!nativeRectContainsSpan(clipped, overlayColumn, overlayRow, sourceSpan.width)) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W01 translated wide span was outside the overlay destination",
    );
  }
  const wide = nativeFrameWideSpan(frame, "界", overlayColumn, overlayRow, "W01");
  const overlaySpan = wide.span;
  if (
    overlaySpan.id === sourceSpan.id &&
    (overlayColumn !== sourceSpan.column || overlayRow !== sourceSpan.row)
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W01 frame selected the base owner span instead of the translated overlay span",
    );
  }
  const underlayWitness = nativeUnderlayWitness(frame, baseline, clipped, underlay, "W01");
  return Object.freeze({
    continuationCell: wide.continuationCell,
    frame,
    headCell: wide.headCell,
    overlaySpan,
    sourceOwner: sourceRegion.owner.node,
    sourceRect,
    sourceSpan,
    underlay: Object.freeze({ column: underlay.column, row: underlay.row }),
    underlayCell: underlayWitness.cell,
    underlaySpan: underlayWitness.span,
  });
}

export function nativeOverlayFrameEvidence(
  frame: NativeFrameSnapshot,
  baseline: NativeFrameSnapshot,
  placement: NativeGeometryPlacement,
  clipped: NativeRect,
  region: NativeGeometryHitRegion | undefined,
  marker: string,
  underlay: Readonly<{ readonly column: number; readonly row: number; readonly text: string }>,
): NativeOverlayFrameEvidence {
  const sourceRect = region?.ownerSpan ?? null;
  if (
    region === undefined ||
    sourceRect === null ||
    !placement.isOverlay ||
    placement.owner !== region.owner.node ||
    placement.clippedRect === null ||
    !sameNativeRect(nativeRectFromGeometry(placement.clippedRect), clipped) ||
    !sameNativeRect(nativeRectFromGeometry(placement.rect), nativeRectFromGeometry(region.rect))
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native W07 ${marker} overlay did not publish a source geometry witness`,
    );
  }
  const sourceSpans = baseline.spans.filter(
    (span) => span.text === marker && span.width === 2 && frameSpanIntersects(span, sourceRect),
  );
  const sourceSpan = sourceSpans.length === 1 ? sourceSpans[0] : undefined;
  if (sourceSpan === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native W07 baseline did not publish a source-bound wide ${marker} span`,
    );
  }
  if (!nativeRectContainsSpan(sourceRect, sourceSpan.column, sourceSpan.row, sourceSpan.width)) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native W07 baseline ${marker} span was not contained by its owner geometry`,
    );
  }
  const markerColumn = placement.contentRect.column + sourceSpan.column - sourceRect.column;
  const markerRow = placement.contentRect.row + sourceSpan.row - sourceRect.row;
  if (!nativeRectContainsSpan(clipped, markerColumn, markerRow, sourceSpan.width)) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native W07 translated ${marker} span was outside the overlay destination`,
    );
  }
  const wide = nativeFrameWideSpan(frame, marker, markerColumn, markerRow, "W07");
  const markerSpan = wide.span;
  if (
    markerSpan.id === sourceSpan.id &&
    (markerColumn !== sourceSpan.column || markerRow !== sourceSpan.row)
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native W07 frame selected the base ${marker} span instead of the translated overlay span`,
    );
  }
  const underlayWitness = nativeUnderlayWitness(frame, baseline, clipped, underlay, "W07");
  return Object.freeze({
    continuationCell: wide.continuationCell,
    headCell: wide.headCell,
    markerSpan,
    sourceOwner: region.owner.node,
    sourceRect,
    sourceSpan,
    underlay: Object.freeze({ column: underlay.column, row: underlay.row }),
    underlayCell: underlayWitness.cell,
    underlaySpan: underlayWitness.span,
  });
}
