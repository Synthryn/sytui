import type { NativeAnsiSpan } from "@sytui/host-node";
import type { CellFrame } from "@sytui/spec";

import type { ComponentTestOutput } from "./component-renderer-types.ts";
import type { DiagnosticNativeAnsiRange } from "./diagnostics-capture.ts";
import {
  createCaptureBudget,
  spendCaptureWork,
  type CaptureBudget,
} from "./diagnostic-capture-bounds.ts";
import { MAX_VISUAL_COORDINATE } from "./diagnostics-visual-utils.ts";

const MAX_SENSITIVE_RANGES = 16_384;
const MAX_SENSITIVE_DIMENSION = 32_768;
const MAX_SENSITIVE_IDENTIFIER = 128;
const MAX_SENSITIVE_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_COHERENT_IDENTIFIER = 128;
const MAX_NATIVE_OUTPUT_BYTES = 4 * 1024 * 1024;

interface SpanInterval {
  readonly end: number;
  readonly owner: string;
  readonly row: number;
  readonly start: number;
}

interface RowIntervalIndex {
  readonly intervals: readonly SpanInterval[];
  readonly prefixEnds: readonly number[];
  readonly starts: readonly number[];
}

interface CaptureDimensions {
  readonly columns: number;
  readonly rows: number;
}

interface CaptureBounds {
  readonly column: number;
  readonly height: number;
  readonly row: number;
  readonly width: number;
}

interface SensitiveSceneNode {
  readonly id: string;
}

type SensitiveOwnerOutput = Readonly<{
  readonly accessibility: Readonly<{ readonly nodes: readonly unknown[] }>;
  readonly frame: CellFrame;
  readonly scene: Readonly<{ readonly nodes: readonly unknown[] }>;
}>;

export function validateVisualSnapshotCoherence(
  output: ComponentTestOutput,
  budget: CaptureBudget,
): void {
  spendCaptureWork(budget, 4);
  if (output.frame !== output.cellFrame || output.frame !== output.rendered.frame) {
    throw new TypeError("visual frame snapshots are incoherent");
  }
  if (output.semantic !== output.semanticSnapshot) {
    throw new TypeError("visual semantic snapshots are incoherent");
  }
  if (output.accessibility !== output.rendered.accessibility) {
    throw new TypeError("visual accessibility snapshots are incoherent");
  }

  const revisions = validateSnapshotRevisions(output, budget);
  const viewportDimensions = validateSnapshotViewports(output, budget);
  validateNativeSnapshot(output, revisions, viewportDimensions, budget);
}

function validateSnapshotRevisions(
  output: ComponentTestOutput,
  budget: CaptureBudget,
): Readonly<{ readonly sceneRevision: string; readonly sceneSession: string }> {
  const sceneRevision = coherentIdentifier(output.scene.revision, budget);
  const sceneSession = coherentIdentifier(output.scene.sessionGeneration, budget);
  if (coherentIdentifier(output.semantic.revision, budget) !== sceneRevision) {
    throw new TypeError("visual semantic revision is incoherent");
  }
  if (coherentIdentifier(output.accessibility.revision, budget) !== sceneRevision) {
    throw new TypeError("visual accessibility revision is incoherent");
  }
  if (coherentIdentifier(output.frame.sceneRevision, budget) !== sceneRevision) {
    throw new TypeError("visual frame revision is incoherent");
  }
  if (coherentIdentifier(output.semantic.sessionGeneration, budget) !== sceneSession) {
    throw new TypeError("visual semantic session is incoherent");
  }
  if (coherentIdentifier(output.accessibility.sessionGeneration, budget) !== sceneSession) {
    throw new TypeError("visual accessibility session is incoherent");
  }

  return { sceneRevision, sceneSession };
}

function validateSnapshotViewports(
  output: ComponentTestOutput,
  budget: CaptureBudget,
): Readonly<{ readonly columns: number; readonly rows: number }> {
  const viewportDimensions = coherentViewportDimensions(output.frame, budget);
  const layoutDimensions = coherentViewportDimensions(output.rendered.layout.viewport, budget);
  if (
    layoutDimensions.columns !== viewportDimensions.columns ||
    layoutDimensions.rows !== viewportDimensions.rows
  ) {
    throw new TypeError("visual layout viewport is incoherent");
  }
  return viewportDimensions;
}

function validateNativeSnapshot(
  output: ComponentTestOutput,
  revisions: Readonly<{ readonly sceneRevision: string; readonly sceneSession: string }>,
  viewportDimensions: Readonly<{ readonly columns: number; readonly rows: number }>,
  budget: CaptureBudget,
): void {
  const applied = output.native.applied;
  if (applied === null || typeof applied !== "object") {
    throw new TypeError("visual native commit is unavailable");
  }
  if (coherentIdentifier(applied.sceneRevision, budget) !== revisions.sceneRevision) {
    throw new TypeError("visual native revision is incoherent");
  }
  if (coherentIdentifier(applied.sessionGeneration, budget) !== revisions.sceneSession) {
    throw new TypeError("visual native session is incoherent");
  }
  validateNativeFrameIdentity(output, applied, budget);
  const nativeDimensions = coherentViewportDimensions(applied, budget);
  if (
    nativeDimensions.columns !== viewportDimensions.columns ||
    nativeDimensions.rows !== viewportDimensions.rows
  ) {
    throw new TypeError("visual native viewport is incoherent");
  }
  if (!strictNativeOutput(output.native.output)) {
    throw new TypeError("visual native output is malformed");
  }
  if (output.native.output.byteLength > MAX_NATIVE_OUTPUT_BYTES) {
    throw new RangeError("visual native output is outside its bounded range");
  }
  validateNativeGeometryWitness(applied, revisions, viewportDimensions, budget);
  validateNativeFrameSnapshot(output, applied, viewportDimensions, budget);
}

function validateNativeFrameIdentity(
  output: ComponentTestOutput,
  applied: ComponentTestOutput["native"]["applied"],
  budget: CaptureBudget,
): void {
  if (applied.frame === undefined) return;
  if (
    coherentIdentifier(applied.frame, budget) !== coherentIdentifier(output.frame.frameId, budget)
  ) {
    throw new TypeError("visual native frame identity is incoherent");
  }
}

function validateNativeGeometryWitness(
  applied: ComponentTestOutput["native"]["applied"],
  revisions: Readonly<{ readonly sceneRevision: string; readonly sceneSession: string }>,
  viewportDimensions: Readonly<{ readonly columns: number; readonly rows: number }>,
  budget: CaptureBudget,
): void {
  const witness = applied.geometry?.witness;
  if (witness === undefined) return;
  if (
    coherentIdentifier(witness.sceneRevision, budget) !== revisions.sceneRevision ||
    coherentIdentifier(witness.sessionGeneration, budget) !== revisions.sceneSession
  ) {
    throw new TypeError("visual native geometry witness is incoherent");
  }
  const witnessDimensions = coherentViewportDimensions(witness, budget);
  if (
    witnessDimensions.columns !== viewportDimensions.columns ||
    witnessDimensions.rows !== viewportDimensions.rows
  ) {
    throw new TypeError("visual native geometry viewport is incoherent");
  }
}

function validateNativeFrameSnapshot(
  output: ComponentTestOutput,
  applied: ComponentTestOutput["native"]["applied"],
  viewportDimensions: Readonly<{ readonly columns: number; readonly rows: number }>,
  budget: CaptureBudget,
): void {
  const nativeFrame = applied.nativeFrame;
  if (nativeFrame === undefined) return;
  if (
    coherentIdentifier(nativeFrame.frameHash, budget) !==
    coherentIdentifier(output.frame.frameId, budget)
  ) {
    throw new TypeError("visual native frame snapshot is incoherent");
  }
  const nativeFrameDimensions = coherentViewportDimensions(nativeFrame, budget);
  if (
    nativeFrameDimensions.columns !== viewportDimensions.columns ||
    nativeFrameDimensions.rows !== viewportDimensions.rows
  ) {
    throw new TypeError("visual native frame viewport is incoherent");
  }
}

function coherentIdentifier(value: unknown, budget: CaptureBudget): string {
  spendCaptureWork(budget);
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_COHERENT_IDENTIFIER) {
    throw new TypeError("visual snapshot identifier is malformed");
  }
  spendCaptureWork(budget, value.length);
  return value;
}

function coherentViewportDimensions(
  value: Readonly<{ readonly columns: number; readonly rows: number }>,
  budget: CaptureBudget,
): Readonly<{ readonly columns: number; readonly rows: number }> {
  spendCaptureWork(budget, 2);
  const columns = value.columns;
  const rows = value.rows;
  if (
    !isSafeInteger(columns) ||
    !isSafeInteger(rows) ||
    columns < 1 ||
    rows < 1 ||
    columns > MAX_VISUAL_COORDINATE ||
    rows > MAX_VISUAL_COORDINATE
  ) {
    throw new RangeError("visual snapshot dimensions are outside their bounded range");
  }
  return { columns, rows };
}

function strictNativeOutput(value: unknown): value is Uint8Array {
  try {
    return (
      value instanceof Uint8Array &&
      Object.getPrototypeOf(value) === Uint8Array.prototype &&
      Object.getOwnPropertyDescriptor(value, "byteLength") === undefined
    );
  } catch {
    return false;
  }
}

/** Resolve sensitive owners without repeatedly scanning the accessibility list. */
export function sensitiveNodeIds(
  output: SensitiveOwnerOutput,
  budget: CaptureBudget = createCaptureBudget(),
): ReadonlySet<string> {
  spendCaptureWork(budget);
  const scene = output.scene;
  const sceneNodes = boundedArray(scene.nodes, MAX_SENSITIVE_RANGES, budget);
  const sensitiveNodes: SensitiveSceneNode[] = [];
  const sceneIds = new Set<string>();
  for (let index = 0; index < sceneNodes.length; index += 1) {
    spendCaptureWork(budget);
    const node = sceneNodes[index];
    if (!isRecord(node)) throw new TypeError("sensitive scene node is malformed");
    const id = boundedIdentifier(node.id, budget);
    if (sceneIds.has(id)) throw new TypeError("sensitive scene node IDs are ambiguous");
    sceneIds.add(id);
    const semantics = readProperty(node, "semantics", budget);
    if (semantics === null) continue;
    if (!isRecord(semantics)) throw new TypeError("sensitive scene semantics are malformed");
    spendCaptureWork(budget);
    const sensitive = semantics.sensitive;
    if (typeof sensitive !== "boolean") {
      throw new TypeError("sensitive scene semantics are malformed");
    }
    if (sensitive) sensitiveNodes.push({ id });
  }
  if (sensitiveNodes.length === 0) return new Set<string>();

  const frame = output.frame;
  const dimensions = frameDimensions(frame, budget);
  const frameSpans = boundedArray(frame.spans, MAX_SENSITIVE_RANGES, budget);
  const allOwners = new Set<string>();
  const rows = new Map<number, SpanInterval[]>();
  for (let index = 0; index < frameSpans.length; index += 1) {
    spendCaptureWork(budget);
    const interval = frameSpanInterval(frameSpans[index], dimensions, budget);
    allOwners.add(interval.owner);
    const row = rows.get(interval.row) ?? [];
    row.push(interval);
    rows.set(interval.row, row);
  }
  if (allOwners.size === 0) throw new TypeError("sensitive frame spans are unavailable");

  const accessibility = output.accessibility;
  const accessibilityNodes = boundedArray(accessibility.nodes, MAX_SENSITIVE_RANGES, budget);
  const accessibilityBounds = new Map<string, CaptureBounds | null>();
  for (let index = 0; index < accessibilityNodes.length; index += 1) {
    spendCaptureWork(budget);
    const node = accessibilityNodes[index];
    if (!isRecord(node)) throw new TypeError("sensitive accessibility node is malformed");
    const id = boundedIdentifier(node.id, budget);
    if (accessibilityBounds.has(id)) {
      throw new TypeError("sensitive accessibility node IDs are ambiguous");
    }
    const boundsValue = readProperty(node, "bounds", budget);
    const bounds = normalizeBounds(boundsValue, dimensions, budget);
    accessibilityBounds.set(id, bounds);
  }

  const indexes = intervalIndexes(rows, budget);
  const ids = new Set<string>();
  let correlationIsUnsafe = false;
  for (const node of sensitiveNodes) {
    spendCaptureWork(budget);
    const bounds = accessibilityBounds.get(node.id);
    if (bounds === undefined || bounds === null) {
      correlationIsUnsafe = true;
      continue;
    }
    const owners = new Set<string>();
    spendCaptureWork(budget, bounds.height);
    for (let row = bounds.row; row < bounds.row + bounds.height; row += 1) {
      spendCaptureWork(budget);
      const index = indexes.get(row);
      if (index === undefined) continue;
      for (const interval of overlappingIntervals(
        index,
        bounds.column,
        bounds.column + bounds.width,
        budget,
      )) {
        spendCaptureWork(budget);
        owners.add(interval.owner);
      }
    }
    if (owners.size !== 1 || !owners.has(node.id)) {
      correlationIsUnsafe = true;
      continue;
    }
    ids.add(node.id);
  }
  if (correlationIsUnsafe) return allOwners;
  if (ids.size !== sensitiveNodes.length) throw new TypeError("sensitive owners are unavailable");
  return ids;
}

/** Map sensitive frame spans to native byte ranges in near-linear indexed scans. */
export function sensitiveCaptureRanges(
  frame: CellFrame,
  ansiSpans: readonly NativeAnsiSpan[] | undefined,
  redactedNodeIds: ReadonlySet<string>,
  outputLength: number,
  budget: CaptureBudget = createCaptureBudget(),
): readonly DiagnosticNativeAnsiRange[] | undefined {
  try {
    spendCaptureWork(budget);
    const owners = normalizeOwnerSet(redactedNodeIds, budget);
    if (owners.size === 0) return undefined;
    const boundedOutputLength = normalizeOutputLength(outputLength, budget);
    if (ansiSpans === undefined) return fullOutputRange(boundedOutputLength);

    spendCaptureWork(budget);
    if (!Array.isArray(ansiSpans)) return fullOutputRange(boundedOutputLength);
    const ansiLength = ansiSpans.length;
    if (!Number.isSafeInteger(ansiLength) || ansiLength < 0) {
      return fullOutputRange(boundedOutputLength);
    }
    spendCaptureWork(budget, Math.min(ansiLength, MAX_SENSITIVE_RANGES));
    if (ansiLength === 0 || ansiLength > MAX_SENSITIVE_RANGES) {
      return fullOutputRange(boundedOutputLength);
    }

    const dimensions = frameDimensions(frame, budget);
    const frameSpans = boundedArray(frame.spans, MAX_SENSITIVE_RANGES, budget);
    const rows = new Map<number, SpanInterval[]>();
    for (let index = 0; index < frameSpans.length; index += 1) {
      spendCaptureWork(budget);
      const candidate = frameSpans[index];
      if (!isRecord(candidate)) return fullOutputRange(boundedOutputLength);
      const owner = boundedIdentifier(readProperty(candidate, "semanticOwner", budget), budget);
      if (!owners.has(owner)) continue;
      const interval = frameSpanInterval(candidate, dimensions, budget, owner);
      const row = rows.get(interval.row) ?? [];
      row.push(interval);
      rows.set(interval.row, row);
    }
    const indexes = intervalIndexes(rows, budget);
    const ranges: DiagnosticNativeAnsiRange[] = [];
    const sourceAnsiSpans = boundedArray(ansiSpans, MAX_SENSITIVE_RANGES, budget);
    for (let index = 0; index < ansiLength; index += 1) {
      spendCaptureWork(budget);
      const candidate = sourceAnsiSpans[index];
      const ansi = nativeSpan(candidate, dimensions, boundedOutputLength, budget);
      const row = indexes.get(ansi.row);
      if (row !== undefined && hasOverlap(row, ansi.column, ansi.column + ansi.width, budget)) {
        ranges.push({ start: ansi.start, end: ansi.end });
      }
    }
    return ranges.length === 0 ? fullOutputRange(boundedOutputLength) : Object.freeze(ranges);
  } catch {
    const boundedOutputLength = normalizeOutputLengthWithoutBudget(outputLength);
    return fullOutputRange(boundedOutputLength);
  }
}

function boundedArray(value: unknown, maximum: number, budget: CaptureBudget): readonly unknown[] {
  spendCaptureWork(budget);
  if (!Array.isArray(value)) throw new TypeError("sensitive record list is malformed");
  const length = value.length;
  if (!Number.isSafeInteger(length) || length < 0 || length > maximum) {
    throw new RangeError("sensitive record list is outside its bounded range");
  }
  spendCaptureWork(budget, length);
  return value as readonly unknown[];
}

function frameDimensions(frame: CellFrame, budget: CaptureBudget): CaptureDimensions {
  spendCaptureWork(budget, 2);
  const columns = frame.columns;
  const rows = frame.rows;
  if (!isDimension(columns) || !isDimension(rows) || columns === 0 || rows === 0) {
    throw new RangeError("sensitive frame dimensions are outside their bounded range");
  }
  return { columns, rows };
}

function isDimension(value: unknown): value is number {
  return isSafeInteger(value) && value >= 0 && value <= MAX_SENSITIVE_DIMENSION;
}

function isSafeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function frameSpanInterval(
  value: unknown,
  dimensions: CaptureDimensions,
  budget: CaptureBudget,
  ownerOverride?: string,
): SpanInterval {
  if (!isRecord(value)) throw new TypeError("sensitive frame span is malformed");
  const owner =
    ownerOverride ?? boundedIdentifier(readProperty(value, "semanticOwner", budget), budget);
  spendCaptureWork(budget, 3);
  const row = value.row;
  const start = value.startColumn;
  const width = value.width;
  if (
    !isSafeInteger(row) ||
    !isSafeInteger(start) ||
    !isSafeInteger(width) ||
    row < 0 ||
    row >= dimensions.rows ||
    start < 0 ||
    start >= dimensions.columns ||
    width < 1 ||
    width > dimensions.columns - start
  ) {
    throw new TypeError("sensitive frame span is malformed");
  }
  return { end: start + width, owner, row, start };
}

function normalizeBounds(
  value: unknown,
  dimensions: CaptureDimensions,
  budget: CaptureBudget,
): CaptureBounds | null {
  if (value === null) return null;
  if (!isRecord(value)) throw new TypeError("sensitive accessibility bounds are malformed");
  spendCaptureWork(budget, 5);
  const column = value.column;
  const row = value.row;
  const width = value.width;
  const height = value.height;
  const coordinateSpace = value.coordinateSpace;
  if (
    coordinateSpace !== "surface-cells" ||
    !isSafeInteger(column) ||
    !isSafeInteger(row) ||
    !isSafeInteger(width) ||
    !isSafeInteger(height) ||
    column < 0 ||
    row < 0 ||
    width < 0 ||
    height < 0 ||
    column > dimensions.columns ||
    row > dimensions.rows ||
    width > dimensions.columns - column ||
    height > dimensions.rows - row
  ) {
    throw new TypeError("sensitive accessibility bounds are malformed");
  }
  return { column, height, row, width };
}

function boundedIdentifier(value: unknown, budget: CaptureBudget): string {
  spendCaptureWork(budget);
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_SENSITIVE_IDENTIFIER) {
    throw new TypeError("sensitive identifier is malformed");
  }
  spendCaptureWork(budget, value.length);
  return value;
}

function readProperty(
  value: Readonly<Record<string, unknown>>,
  key: string,
  budget: CaptureBudget,
): unknown {
  spendCaptureWork(budget);
  return value[key];
}

function intervalIndexes(
  rows: Map<number, SpanInterval[]>,
  budget: CaptureBudget,
): ReadonlyMap<number, RowIntervalIndex> {
  const indexes = new Map<number, RowIntervalIndex>();
  for (const [row, intervals] of rows) {
    spendCaptureWork(budget);
    intervals.sort((left, right) => {
      spendCaptureWork(budget);
      return left.start - right.start || left.end - right.end;
    });
    const starts: number[] = [];
    const prefixEnds: number[] = [];
    let maximumEnd = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < intervals.length; index += 1) {
      spendCaptureWork(budget);
      const interval = intervals[index];
      if (interval === undefined) throw new RangeError("sensitive interval is missing");
      starts.push(interval.start);
      maximumEnd = Math.max(maximumEnd, interval.end);
      prefixEnds.push(maximumEnd);
    }
    indexes.set(row, { intervals, prefixEnds, starts });
  }
  return indexes;
}

function overlappingIntervals(
  index: RowIntervalIndex,
  start: number,
  end: number,
  budget: CaptureBudget,
): readonly SpanInterval[] {
  if (end <= start) return [];
  const limit = upperBound(index.starts, end, budget);
  const first = firstPrefixEndAfter(index.prefixEnds, start, budget);
  if (first >= limit) return [];
  const matches: SpanInterval[] = [];
  for (let position = first; position < limit; position += 1) {
    spendCaptureWork(budget);
    const interval = index.intervals[position];
    if (interval !== undefined && interval.end > start) matches.push(interval);
  }
  return matches;
}

function hasOverlap(
  index: RowIntervalIndex,
  start: number,
  end: number,
  budget: CaptureBudget,
): boolean {
  if (end <= start) return false;
  const limit = upperBound(index.starts, end, budget);
  const first = firstPrefixEndAfter(index.prefixEnds, start, budget);
  return first < limit;
}

function upperBound(values: readonly number[], target: number, budget: CaptureBudget): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    spendCaptureWork(budget);
    const middle = low + Math.floor((high - low) / 2);
    const value = values[middle];
    if (value !== undefined && value < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

function firstPrefixEndAfter(
  values: readonly number[],
  target: number,
  budget: CaptureBudget,
): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    spendCaptureWork(budget);
    const middle = low + Math.floor((high - low) / 2);
    const value = values[middle];
    if (value !== undefined && value <= target) low = middle + 1;
    else high = middle;
  }
  return low;
}

function nativeSpan(
  value: unknown,
  dimensions: CaptureDimensions,
  outputLength: number,
  budget: CaptureBudget,
): NativeAnsiSpan {
  if (!isRecord(value)) throw new TypeError("native ANSI span is malformed");
  spendCaptureWork(budget, 5);
  const row = value.row;
  const column = value.column;
  const width = value.width;
  const start = value.start;
  const end = value.end;
  if (
    !isSafeInteger(row) ||
    !isSafeInteger(column) ||
    !isSafeInteger(width) ||
    !isSafeInteger(start) ||
    !isSafeInteger(end) ||
    row < 0 ||
    row >= dimensions.rows ||
    column < 0 ||
    column >= dimensions.columns ||
    width < 1 ||
    width > dimensions.columns - column ||
    start < 0 ||
    start >= end ||
    end > outputLength
  ) {
    throw new TypeError("native ANSI span is malformed");
  }
  return { row, column, width, start, end };
}

function normalizeOwnerSet(value: ReadonlySet<string>, budget: CaptureBudget): ReadonlySet<string> {
  spendCaptureWork(budget);
  if (!(value instanceof Set) || Object.getPrototypeOf(value) !== Set.prototype) {
    throw new TypeError("sensitive owner set is malformed");
  }
  const size = value.size;
  if (!Number.isSafeInteger(size) || size < 0 || size > MAX_SENSITIVE_RANGES) {
    throw new RangeError("sensitive owner set is outside its bounded range");
  }
  const owners = new Set<string>();
  Set.prototype.forEach.call(value, (candidate: unknown) => {
    spendCaptureWork(budget);
    owners.add(boundedIdentifier(candidate, budget));
  });
  if (owners.size !== size) throw new TypeError("sensitive owner set is ambiguous");
  return owners;
}

function normalizeOutputLength(value: unknown, budget: CaptureBudget): number {
  spendCaptureWork(budget);
  if (!isSafeInteger(value) || value < 0 || value > MAX_SENSITIVE_OUTPUT_BYTES) {
    throw new RangeError("native ANSI output is outside its bounded range");
  }
  return value;
}

function normalizeOutputLengthWithoutBudget(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_SENSITIVE_OUTPUT_BYTES
  ) {
    throw new RangeError("native ANSI output is outside its bounded range");
  }
  return value;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object";
}

function fullOutputRange(outputLength: number): readonly DiagnosticNativeAnsiRange[] {
  return outputLength === 0 ? Object.freeze([]) : Object.freeze([{ start: 0, end: outputLength }]);
}
