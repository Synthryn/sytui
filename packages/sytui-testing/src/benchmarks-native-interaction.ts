import {
  createNativeSession,
  type NativeAppliedCommit,
  type NativeFrameSnapshot,
  type NativeInputDrain,
  type NativeInputRecord,
  type NativeInteractionGeometry,
  type NativeOverlay,
  type NativeSessionHandle,
} from "@sytui/host-node";
import type { JsonValue } from "@sytui/spec";

import { BenchmarkFailure, type BenchmarkPhase } from "./benchmarks.ts";
import type { NativeWorkloadCommit } from "./benchmarks-native-workloads.ts";

type NativePhase = <Value>(name: BenchmarkPhase, work: () => Value) => Value;
type NativeW07Commit = (
  session: NativeSessionHandle,
  overlays: readonly NativeOverlay[],
) => NativeWorkloadCommit;
type NativePlacement = NativeInteractionGeometry["placements"][number];
type NativeW07GeometryEvidence = Readonly<{
  readonly modalClipped: NonNullable<NativePlacement["clippedRect"]>;
  readonly modalPlacement: NativePlacement;
  readonly overlap: NativeRect;
  readonly popoverClipped: NonNullable<NativePlacement["clippedRect"]>;
  readonly popoverPlacement: NativePlacement;
  readonly scrollContainer: NativePlacement;
}>;

export interface NativeW07Interaction {
  readonly commit: NativeWorkloadCommit;
  readonly focus: NativeInputRecord;
  readonly input: readonly NativeInputDrain[];
  readonly modalPlacement: NativeInteractionGeometry["placements"][number];
  readonly modalPointer: NativeInputRecord;
  readonly popoverPlacement: NativeInteractionGeometry["placements"][number];
  readonly popoverPointer: NativeInputRecord;
  readonly scrollContainer: NativeInteractionGeometry["placements"][number];
}

const NATIVE_MAX_READY_CHECKS = 1_000_000;
const NATIVE_READY_YIELD_INTERVAL = 128;
const NATIVE_WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));

export function waitForNativeReadyCount(ready: () => number, transaction: string): void {
  for (let attempt = 0; attempt < NATIVE_MAX_READY_CHECKS; attempt += 1) {
    if (ready() > 0) return;
    if (attempt % NATIVE_READY_YIELD_INTERVAL === 0) Atomics.wait(NATIVE_WAIT_CELL, 0, 0, 1);
  }
  throw new BenchmarkFailure(
    "SYTUI_BENCHMARK_WORKLOAD_FAILED",
    `native benchmark ${transaction} did not become ready`,
  );
}

export function nativeInputBytes(column: number, row: number): Uint8Array {
  return new TextEncoder().encode(`\u001b[I${nativePointerBytes(column, row)}`);
}

export function nativePointerBytes(column: number, row: number): string {
  if (!Number.isSafeInteger(column) || !Number.isSafeInteger(row) || column < 0 || row < 0) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native pointer coordinates are outside the terminal viewport",
    );
  }
  return `\u001b[<0;${column + 1};${row + 1}M`;
}

export function nativeInput(
  session: NativeSessionHandle,
  bytes: Uint8Array,
  transaction: string,
): NativeInputDrain {
  const feed = session.feedInputWithAdmission;
  const drain = session.drainInputEventsWithProvenance;
  const ready = session.pendingReadyInputEvents;
  if (feed === undefined || drain === undefined || ready === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark artifact does not expose input provenance",
    );
  }
  const acknowledgement = feed.call(session, bytes);
  if (acknowledgement.count === 0 || acknowledgement.admissionId === null) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark input was not admitted",
    );
  }
  waitForNativeReadyCount(ready, `input ${acknowledgement.admissionId}`);
  const result = drain.call(session, acknowledgement.count);
  if (result.events === undefined || result.events.length !== acknowledgement.count) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark input did not publish lossless records",
    );
  }
  if (
    result.admissions.length !== acknowledgement.count ||
    result.admissions.some(
      (admission) =>
        admission.admissionId !== acknowledgement.admissionId ||
        admission.transaction !== transaction,
    )
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark input receipt does not match the applied commit",
    );
  }
  return result;
}

export function nativeInputProof(drain: NativeInputDrain): JsonValue {
  const proofs: JsonValue[] = [];
  for (const record of drain.events ?? []) {
    const target =
      record.target === null
        ? null
        : {
            generation: record.target.generation,
            node: record.target.node,
            session: record.target.session,
          };
    proofs.push({
      kind: record.event.type,
      routeGeneration: record.routeGeneration,
      sequence: record.sequence,
      target,
      ...(record.event.type === "focus" ? { focused: record.event.focused } : {}),
      ...(record.event.type === "mouse"
        ? {
            action: record.event.action,
            button: record.event.button,
            column: record.event.column,
            row: record.event.row,
          }
        : {}),
    });
  }
  return Object.freeze(proofs);
}

export function nativeInputRecord(
  drain: NativeInputDrain,
  kind: NativeInputRecord["event"]["type"],
): NativeInputRecord {
  const record = (drain.events ?? []).find((candidate) => candidate.event.type === kind);
  if (record === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark input did not publish a ${kind} receipt`,
    );
  }
  return record;
}

type NativeRect = Readonly<{
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}>;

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
  readonly overlaySpan: NativeFrameSnapshot["spans"][number];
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

function frameHasEmptyCell(frame: NativeFrameSnapshot, rect: NativeRect): boolean {
  const startColumn = Math.max(0, rect.column);
  const endColumn = Math.min(frame.columns, rect.column + rect.width);
  const startRow = Math.max(0, rect.row);
  const endRow = Math.min(frame.rows, rect.row + rect.height);
  for (let row = startRow; row < endRow; row += 1) {
    for (let column = startColumn; column < endColumn; column += 1) {
      const cell = frame.cells[row * frame.columns + column];
      if (cell?.kind === "empty") return true;
    }
  }
  return false;
}

export function nativeW01FrameEvidence(
  applied: NativeAppliedCommit,
  clipped: NativeRect,
): NativeW01FrameEvidence {
  const frame = nativeFrameEvidence(applied);
  const overlaySpan = frame.spans.find(
    (span) => span.text === "界" && span.width === 2 && frameSpanIntersects(span, clipped),
  );
  if (overlaySpan === undefined || !frameHasEmptyCell(frame, clipped)) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W01 frame did not prove a wide overlay span and transparent cells",
    );
  }
  const overlayCell = frame.cells[overlaySpan.row * frame.columns + overlaySpan.column];
  if (overlayCell?.kind !== "head" || overlayCell.spanId !== overlaySpan.id) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W01 frame span and cell witnesses were inconsistent",
    );
  }
  return Object.freeze({ frame, overlaySpan });
}

export function nativeFrameProof(frame: NativeFrameSnapshot, texts: readonly string[]): JsonValue {
  const spans = frame.spans
    .filter((span) => texts.includes(span.text))
    .map((span) => ({
      column: span.column,
      id: span.id,
      row: span.row,
      text: span.text,
      width: span.width,
    }));
  return {
    cellCount: frame.cells.length,
    columns: frame.columns,
    frameHash: frame.frameHash,
    rows: frame.rows,
    spanCount: frame.spans.length,
    spans,
  };
}

function nativeInteractionGeometry(commit: NativeWorkloadCommit): NativeInteractionGeometry {
  const geometry = commit.applied.geometry;
  if (geometry === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native benchmark commit ${commit.applied.transaction} did not publish geometry evidence`,
    );
  }
  return geometry;
}

function nativeW07GeometryEvidence(
  geometry: NativeInteractionGeometry,
  popover: NativeOverlay,
  modal: NativeOverlay,
): NativeW07GeometryEvidence {
  const popoverPlacement = geometry.placements.find(
    (placement) => placement.nativeNode === popover.id && placement.isOverlay,
  );
  const modalPlacement = geometry.placements.find(
    (placement) => placement.nativeNode === modal.id && placement.isOverlay,
  );
  const scrollContainer = geometry.placements.find(
    (placement) => placement.nativeNode === "2" && !placement.isOverlay,
  );
  const popoverClipped = popoverPlacement?.clippedRect;
  const modalClipped = modalPlacement?.clippedRect;
  if (
    popoverPlacement === undefined ||
    modalPlacement === undefined ||
    popoverClipped === null ||
    popoverClipped === undefined ||
    modalClipped === null ||
    modalClipped === undefined ||
    scrollContainer === undefined
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 overlays or scroll geometry were not published",
    );
  }
  if (
    popoverClipped.column <= popoverPlacement.rect.column ||
    popoverClipped.width >= popoverPlacement.rect.width ||
    scrollContainer.scrollExtent.height <= scrollContainer.contentRect.height ||
    modalPlacement.zIndex <= popoverPlacement.zIndex
  ) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 receipt did not prove clipping, scrolling, and overlay order",
    );
  }
  const overlap = nativeRectIntersection(popoverClipped, modalClipped);
  if (overlap === null) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native W07 overlays did not overlap in their visible geometry",
    );
  }
  return {
    modalClipped,
    modalPlacement,
    overlap,
    popoverClipped,
    popoverPlacement,
    scrollContainer,
  };
}

export function runNativeW07Interaction(
  nowMicros: () => number,
  measure: NativePhase,
  commit: NativeW07Commit,
): NativeW07Interaction {
  const popover: NativeOverlay = Object.freeze({
    clipToOwner: true,
    height: 12,
    id: "100",
    owner: "1",
    width: 36,
    x: -4,
    y: 2,
    zIndex: 4,
  });
  const modal: NativeOverlay = Object.freeze({
    clipToOwner: false,
    height: 10,
    id: "101",
    owner: "2",
    width: 40,
    x: 30,
    y: 8,
    zIndex: 8,
  });
  const session = createNativeSession();
  try {
    const applied = commit(session, [modal, popover]);
    const geometry = nativeInteractionGeometry(applied);
    const evidence = nativeW07GeometryEvidence(geometry, popover, modal);
    const [overlapColumn, overlapRow] = nativeRectCenter(evidence.overlap);
    const firstInput = measure("interaction", () =>
      nativeInput(
        session,
        nativeInputBytes(overlapColumn, overlapRow),
        applied.applied.transaction,
      ),
    );
    const focus = nativeInputRecord(firstInput, "focus");
    const modalPointer = nativeInputRecord(firstInput, "mouse");
    if (
      focus.event.type !== "focus" ||
      !focus.event.focused ||
      modalPointer.event.type !== "mouse" ||
      modalPointer.target?.node !== "2"
    ) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native W07 modal receipt did not win the overlapping pointer route",
      );
    }
    const [popoverColumn, popoverRow] = nativeRectCenter(evidence.popoverClipped);
    const secondInput = measure("interaction", () =>
      nativeInput(
        session,
        new TextEncoder().encode(nativePointerBytes(popoverColumn, popoverRow)),
        applied.applied.transaction,
      ),
    );
    const popoverPointer = nativeInputRecord(secondInput, "mouse");
    if (popoverPointer.target?.node !== "1") {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native W07 clipped popover receipt did not route to its owner",
      );
    }
    return Object.freeze({
      commit: applied,
      focus,
      input: Object.freeze([firstInput, secondInput]),
      modalPlacement: evidence.modalPlacement,
      modalPointer,
      popoverPlacement: evidence.popoverPlacement,
      popoverPointer,
      scrollContainer: evidence.scrollContainer,
    });
  } finally {
    session.dispose();
  }
}
