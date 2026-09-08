import { graphemeMetrics } from "@sytui/controllers";
import { validateContractValue } from "@sytui/spec";
import type { CellSurface } from "@sytui/core";
import { DEFAULT_COLUMNS, DEFAULT_ROWS } from "./catalogue/shell-policy.ts";

import {
  MAX_TERMINAL_SURFACE_COLUMNS,
  MAX_TERMINAL_SURFACE_INPUT_BYTES,
  MAX_TERMINAL_SURFACE_LINE_LENGTH,
  MAX_TERMINAL_SURFACE_POINTER_CAPTURES,
  MAX_TERMINAL_SURFACE_ROWS,
  MAX_TERMINAL_SURFACE_SCROLLBACK_ROWS,
  type TerminalSurfaceControllerOptions,
  type TerminalSurfaceFrame,
  type TerminalSurfacePoint,
  type TerminalSurfaceSelection,
  type TerminalSurfaceSize,
  type TerminalSurfaceSnapshot,
  type TerminalSurfaceState,
  type TerminalSurfaceViewport,
} from "./terminal-surface-types.ts";

export type {
  TerminalSurfaceControllerOptions,
  TerminalSurfaceFrame,
  TerminalSurfacePoint,
  TerminalSurfaceSelection,
  TerminalSurfaceSize,
  TerminalSurfaceSnapshot,
  TerminalSurfaceState,
  TerminalSurfaceViewport,
} from "./terminal-surface-types.ts";

/**
 * Headless state for a child terminal presentation. It delegates input,
 * resize, copy, and cleanup to caller-owned boundaries; it never parses ANSI,
 * starts a process, owns a PTY, or emits parent-terminal protocol bytes.
 */
export class TerminalSurfaceController {
  readonly #onInput: ((bytes: Uint8Array) => void) | undefined;
  readonly #onResize: ((size: TerminalSurfaceSize) => void) | undefined;
  readonly #onCopy: ((selection: TerminalSurfaceSelection | null) => string) | undefined;
  readonly #onCleanup: (() => void) | undefined;
  readonly #maxInputBytes: number;
  #state: TerminalSurfaceState;
  #surface: CellSurface | undefined;
  #frame: TerminalSurfaceFrame | null;
  #scrollback: readonly string[];
  #viewport: TerminalSurfaceViewport;
  #selection: TerminalSurfaceSelection | null;
  #focused: boolean;
  #capturedPointerIds = new Set<number>();
  #surfaceCleanupComplete = false;
  #callerCleanupComplete = false;
  #cleaned = false;

  constructor(options: TerminalSurfaceControllerOptions = {}) {
    this.#surface = options.surface;
    this.#frame = normalizeFrame(options.surface?.frame ?? options.frame ?? null);
    this.#state = normalizeState(options.state ?? options.status ?? defaultState(this.#frame));
    this.#scrollback = normalizeScrollback(options.scrollback);
    this.#viewport = viewport(
      options.columns ?? this.#frame?.columns ?? DEFAULT_COLUMNS,
      options.rows ?? this.#frame?.rows ?? DEFAULT_ROWS,
      options.offsetColumn ?? 0,
      options.offsetRow ?? 0,
      this.#frame,
      this.#scrollback,
    );
    this.#selection = normalizeSelection(options.selection, this.#frame, this.#scrollback);
    this.#focused = options.focused === true && isInteractiveState(this.#state);
    this.#maxInputBytes = normalizeInputLimit(options.maxInputBytes);
    this.#onInput = validateCallback(options.onInput, "onInput");
    this.#onResize = validateCallback(options.onResize, "onResize");
    this.#onCopy = validateCallback(options.onCopy, "onCopy");
    this.#onCleanup = validateCallback(options.onCleanup, "onCleanup");
    this.#surfaceCleanupComplete = this.#surface === undefined;
    this.#callerCleanupComplete = this.#onCleanup === undefined;
  }

  get snapshot(): TerminalSurfaceSnapshot {
    return Object.freeze({
      state: this.#state,
      status: this.#state,
      frame: this.#frame,
      surface: this.#surface,
      cursor: this.#frame?.cursor ?? null,
      scrollback: this.#scrollback,
      viewport: this.#viewport,
      selection: this.#selection,
      focused: this.#focused,
      capturedPointerIds: Object.freeze([...this.#capturedPointerIds]),
      inputSupported: this.#onInput !== undefined,
      resizeSupported: this.#onResize !== undefined,
    });
  }

  /** Replace the current child frame without changing child-owned semantics. */
  replaceFrame(frame: TerminalSurfaceFrame | null): TerminalSurfaceSnapshot {
    this.assertOpen();
    if (this.#state !== "running" && this.#state !== "loading") {
      throw new Error("terminal surface frame replacement requires a live child");
    }
    if (this.#surface !== undefined) {
      const replaced = frame === null ? null : this.#surface.replace(frame);
      if (replaced === null || !replaced.ok) {
        throw new Error("terminal surface frame is not accepted by the canonical CellSurface");
      }
      this.#frame = this.#surface.frame;
    } else {
      this.#frame = normalizeFrame(frame);
    }
    if (this.#state === "loading" && this.#frame !== null) this.#state = "running";
    this.#selection = normalizeSelection(this.#selection, this.#frame, this.#scrollback);
    this.#viewport = viewport(
      this.#viewport.columns,
      this.#viewport.rows,
      this.#viewport.offsetColumn,
      this.#viewport.offsetRow,
      this.#frame,
      this.#scrollback,
    );
    return this.snapshot;
  }

  setState(state: TerminalSurfaceState): TerminalSurfaceSnapshot {
    this.assertOpen();
    const next = normalizeState(state);
    if (next === "closed") return this.unmount();
    this.#state = next;
    if (!isInteractiveState(next)) {
      this.#focused = false;
      this.#capturedPointerIds.clear();
    }
    return this.snapshot;
  }

  setScrollback(lines: readonly string[]): TerminalSurfaceSnapshot {
    this.assertOpen();
    this.#scrollback = normalizeScrollback(lines);
    this.#selection = normalizeSelection(this.#selection, this.#frame, this.#scrollback);
    this.#viewport = viewport(
      this.#viewport.columns,
      this.#viewport.rows,
      this.#viewport.offsetColumn,
      this.#viewport.offsetRow,
      this.#frame,
      this.#scrollback,
    );
    return this.snapshot;
  }

  setSelection(selection: TerminalSurfaceSelection | null): TerminalSurfaceSnapshot {
    this.assertOpen();
    this.#selection = normalizeSelection(selection, this.#frame, this.#scrollback);
    return this.snapshot;
  }

  focus(focused = true): TerminalSurfaceSnapshot {
    this.assertOpen();
    if (focused && !isInteractiveState(this.#state)) {
      throw new Error("terminal surface focus requires a live child surface");
    }
    this.#focused = focused;
    if (!focused) this.#capturedPointerIds.clear();
    return this.snapshot;
  }

  scrollTo(offsetRow: number, offsetColumn = this.#viewport.offsetColumn): TerminalSurfaceSnapshot {
    this.assertOpen();
    this.#viewport = viewport(
      this.#viewport.columns,
      this.#viewport.rows,
      offsetColumn,
      offsetRow,
      this.#frame,
      this.#scrollback,
    );
    return this.snapshot;
  }

  scrollBy(rowDelta: number, columnDelta = 0): TerminalSurfaceSnapshot {
    if (!Number.isSafeInteger(rowDelta) || !Number.isSafeInteger(columnDelta)) {
      throw new RangeError("terminal surface scroll deltas must be safe integers");
    }
    return this.scrollTo(
      this.#viewport.offsetRow + rowDelta,
      this.#viewport.offsetColumn + columnDelta,
    );
  }

  /** Forward opaque child input only while this surface owns focus. */
  input(input: string | Uint8Array): number {
    this.assertOpen();
    if (this.#state !== "running")
      throw new Error("terminal surface input requires a running child");
    if (!this.#focused) throw new Error("terminal surface input requires focus");
    const bytes = inputBytes(input);
    if (bytes.byteLength > this.#maxInputBytes) {
      throw new RangeError("terminal surface input exceeds its bounded handoff");
    }
    if (this.#onInput === undefined) {
      throw new Error("terminal surface input is unsupported without an authoritative callback");
    }
    this.#onInput(bytes.slice());
    return bytes.byteLength;
  }

  /** Delegate the authoritative dimensions to the child PTY/model owner. */
  resize(columns: number, rows: number): TerminalSurfaceSnapshot {
    this.assertOpen();
    if (this.#state !== "running") {
      throw new Error("terminal surface resize requires a running child");
    }
    if (this.#onResize === undefined) {
      throw new Error("terminal surface resize is unsupported without an authoritative callback");
    }
    const size = normalizedSize(columns, rows);
    this.#onResize(size);
    this.#viewport = viewport(
      size.columns,
      size.rows,
      this.#viewport.offsetColumn,
      this.#viewport.offsetRow,
      this.#frame,
      this.#scrollback,
    );
    return this.snapshot;
  }

  /** Return bounded selected text; the child owner may provide exact copy semantics. */
  copy(): string {
    this.assertOpen();
    const selection = this.#selection;
    if (this.#onCopy !== undefined) {
      const copied = this.#onCopy(selection);
      if (typeof copied !== "string") throw new TypeError("terminal surface copy must return text");
      assertCopySize(copied);
      return copied;
    }
    const copied =
      selection === null ? "" : copySelection(this.#frame, this.#scrollback, selection);
    assertCopySize(copied);
    return copied;
  }

  capture(pointerId: number): TerminalSurfaceSnapshot {
    this.assertOpen();
    if (!this.#focused) throw new Error("terminal surface pointer capture requires focus");
    if (!Number.isSafeInteger(pointerId) || pointerId <= 0) {
      throw new RangeError("terminal surface pointer IDs must be positive safe integers");
    }
    if (
      !this.#capturedPointerIds.has(pointerId) &&
      this.#capturedPointerIds.size >= MAX_TERMINAL_SURFACE_POINTER_CAPTURES
    ) {
      throw new RangeError("terminal surface pointer capture limit exceeded");
    }
    this.#capturedPointerIds.add(pointerId);
    return this.snapshot;
  }

  releaseCapture(pointerId: number): TerminalSurfaceSnapshot {
    this.assertOpen();
    this.#capturedPointerIds.delete(pointerId);
    return this.snapshot;
  }

  cancelCapture(pointerId?: number): TerminalSurfaceSnapshot {
    this.assertOpen();
    if (pointerId === undefined) this.#capturedPointerIds.clear();
    else this.#capturedPointerIds.delete(pointerId);
    return this.snapshot;
  }

  /** Release focus/capture and all child presentation state, retaining failures for retry. */
  unmount(): TerminalSurfaceSnapshot {
    if (this.#cleaned) return this.snapshot;
    this.#cleaned = true;
    if (this.#state !== "closed") {
      this.#state = "closed";
      this.#frame = null;
      this.#scrollback = Object.freeze([]);
      this.#selection = null;
      this.#focused = false;
      this.#capturedPointerIds.clear();
    }
    const failures: unknown[] = [];
    if (!this.#surfaceCleanupComplete) {
      try {
        const result = this.#surface?.dispose();
        if (result?.ok === true) {
          this.#surface = undefined;
          this.#surfaceCleanupComplete = true;
        } else if (result !== undefined) {
          failures.push(result.error);
        }
      } catch (cause: unknown) {
        failures.push(cause);
      }
    }
    if (!this.#callerCleanupComplete) {
      try {
        this.#onCleanup?.();
        this.#callerCleanupComplete = true;
      } catch (cause: unknown) {
        failures.push(cause);
      }
    }
    if (failures.length > 0) {
      this.#cleaned = false;
      if (failures.length === 1) {
        const [failure] = failures;
        if (failure instanceof Error) throw failure;
        throw new Error("terminal surface cleanup failed", { cause: failure });
      }
      throw new AggregateError(failures, "terminal surface cleanup failed");
    }
    return this.snapshot;
  }

  close(): TerminalSurfaceSnapshot {
    return this.unmount();
  }

  cleanup(): TerminalSurfaceSnapshot {
    return this.unmount();
  }

  dispose(): TerminalSurfaceSnapshot {
    return this.unmount();
  }

  private assertOpen(): void {
    if (this.#state === "closed") throw new Error("terminal surface is closed");
  }
}

export function normalizeState(value: TerminalSurfaceState): TerminalSurfaceState {
  if (!["loading", "running", "exited", "failed", "unsupported", "closed"].includes(value)) {
    throw new TypeError("terminal surface state is unsupported");
  }
  return value;
}

function isInteractiveState(state: TerminalSurfaceState): boolean {
  return state === "running" || state === "exited";
}

export function normalizeScrollback(lines: readonly string[] | undefined): readonly string[] {
  if (lines === undefined) return Object.freeze([]);
  if (lines.length > MAX_TERMINAL_SURFACE_SCROLLBACK_ROWS) {
    throw new RangeError("terminal surface scrollback exceeds its bounded row limit");
  }
  const normalized: string[] = [];
  for (const line of lines) normalized.push(boundedMessage(line, ""));
  return Object.freeze(normalized);
}

export function normalizeFrame(frame: TerminalSurfaceFrame | null): TerminalSurfaceFrame | null {
  if (frame === null) return null;
  const result = validateContractValue("CellFrame", frame);
  if (!result.ok) throw new TypeError(`terminal surface frame is invalid: ${result.error.code}`);
  if (frame.columns > MAX_TERMINAL_SURFACE_COLUMNS || frame.rows > MAX_TERMINAL_SURFACE_ROWS) {
    throw new RangeError("terminal surface frame dimensions exceed the child bound");
  }
  return freezeFrame(structuredClone(frame));
}

function freezeFrame(frame: TerminalSurfaceFrame): TerminalSurfaceFrame {
  Object.freeze(frame.spec);
  for (const style of frame.styles) {
    Object.freeze(style.attributes);
    Object.freeze(style);
  }
  Object.freeze(frame.styles);
  for (const link of frame.links) Object.freeze(link);
  Object.freeze(frame.links);
  for (const span of frame.spans) Object.freeze(span);
  Object.freeze(frame.spans);
  for (const cell of frame.cells) Object.freeze(cell);
  Object.freeze(frame.cells);
  if (frame.cursor !== null) Object.freeze(frame.cursor);
  return Object.freeze(frame);
}

export function normalizeSelection(
  selection: TerminalSurfaceSelection | null | undefined,
  frame: TerminalSurfaceFrame | null,
  scrollback: readonly string[],
): TerminalSurfaceSelection | null {
  if (selection === null || selection === undefined) return null;
  const columns = frame?.columns ?? MAX_TERMINAL_SURFACE_COLUMNS;
  const rows = scrollback.length + (frame?.rows ?? 0);
  if (rows < 1) return null;
  return Object.freeze({
    anchor: normalizePoint(selection.anchor, columns, rows),
    extent: normalizePoint(selection.extent, columns, rows),
  });
}

export function resolveSelection(
  selection: TerminalSurfaceSelection | SelectionControllerLike | null | undefined,
  frame: TerminalSurfaceFrame | null,
  scrollback: readonly string[],
): TerminalSurfaceSelection | null {
  if (selection === null || selection === undefined) return null;
  if (isSelectionController(selection)) {
    const selected: number[] = [];
    for (const id of selection.snapshot.selectedIds) {
      const row = Number.parseInt(id.replace(/^row-/u, ""), 10);
      if (Number.isSafeInteger(row) && row >= 0) selected.push(row);
    }
    if (selected.length === 0) return null;
    const first = Math.min(...selected);
    const last = Math.max(...selected);
    return normalizeSelection(
      {
        anchor: { column: 0, row: first },
        extent: { column: MAX_TERMINAL_SURFACE_COLUMNS - 1, row: last },
      },
      frame,
      scrollback,
    );
  }
  return normalizeSelection(selection, frame, scrollback);
}

export interface SelectionControllerLike {
  readonly snapshot: { readonly selectedIds: readonly string[] };
}

export function isSelectionController(value: unknown): value is SelectionControllerLike {
  return value !== null && typeof value === "object" && "snapshot" in value;
}

export function boundedChildDimension(value: number, maximum: number): number {
  if (!Number.isSafeInteger(value))
    throw new RangeError("terminal surface dimensions must be safe integers");
  return Math.min(maximum, Math.max(1, value));
}

export function boundedOffset(value: number, maximum: number): number {
  if (!Number.isSafeInteger(value)) return 0;
  return Math.min(maximum, Math.max(0, value));
}

function defaultState(frame: TerminalSurfaceFrame | null): TerminalSurfaceState {
  return frame === null ? "loading" : "running";
}

function viewport(
  columns: number,
  rows: number,
  offsetColumn: number,
  offsetRow: number,
  frame: TerminalSurfaceFrame | null,
  scrollback: readonly string[],
): TerminalSurfaceViewport {
  const size = normalizedSize(columns, rows);
  const contentColumns = Math.max(1, frame?.columns ?? size.columns);
  const contentRows = Math.max(1, scrollback.length + (frame?.rows ?? 0));
  return Object.freeze({
    ...size,
    offsetColumn: boundedOffset(offsetColumn, Math.max(0, contentColumns - size.columns)),
    offsetRow: boundedOffset(offsetRow, Math.max(0, contentRows - size.rows)),
  });
}

function normalizedSize(columns: number, rows: number): TerminalSurfaceSize {
  return Object.freeze({
    columns: boundedChildDimension(columns, MAX_TERMINAL_SURFACE_COLUMNS),
    rows: boundedChildDimension(rows, MAX_TERMINAL_SURFACE_ROWS),
  });
}

function normalizePoint(
  point: TerminalSurfacePoint,
  columns: number,
  rows: number,
): TerminalSurfacePoint {
  if (point === null || typeof point !== "object")
    throw new TypeError("terminal surface selection point is required");
  if (!Number.isSafeInteger(point.column) || !Number.isSafeInteger(point.row)) {
    throw new RangeError("terminal surface selection coordinates must be safe integers");
  }
  return Object.freeze({
    column: Math.min(Math.max(0, point.column), Math.max(0, columns - 1)),
    row: Math.min(Math.max(0, point.row), Math.max(0, rows - 1)),
  });
}

function orderedPoint(
  left: TerminalSurfacePoint,
  right: TerminalSurfacePoint,
): TerminalSurfacePoint {
  return left.row < right.row || (left.row === right.row && left.column <= right.column)
    ? left
    : right;
}

function endingPoint(
  left: TerminalSurfacePoint,
  right: TerminalSurfacePoint,
): TerminalSurfacePoint {
  return orderedPoint(left, right) === left ? right : left;
}

function copySelection(
  frame: TerminalSurfaceFrame | null,
  scrollback: readonly string[],
  selection: TerminalSurfaceSelection,
): string {
  const start = orderedPoint(selection.anchor, selection.extent);
  const end = endingPoint(selection.anchor, selection.extent);
  const lines: string[] = [];
  const activeOffset = scrollback.length;
  for (let row = start.row; row <= end.row; row += 1) {
    const left = row === start.row ? start.column : 0;
    const right = row === end.row ? end.column : MAX_TERMINAL_SURFACE_COLUMNS - 1;
    const text =
      row < activeOffset
        ? graphemeRangeText(scrollback[row] ?? "", left, right)
        : frameRangeText(frame, row - activeOffset, left, right);
    lines.push(text.trimEnd());
  }
  return lines.join("\n");
}

function frameRangeText(
  frame: TerminalSurfaceFrame | null,
  row: number,
  left: number,
  right: number,
): string {
  if (frame === null || row < 0 || row >= frame.rows) return "";
  let text = "";
  let column = left;
  for (const span of frame.spans
    .filter((candidate) => candidate.row === row)
    .toSorted((first, second) => first.startColumn - second.startColumn)) {
    const spanEnd = span.startColumn + span.width;
    if (spanEnd <= left) continue;
    if (span.startColumn > right) break;
    const metrics = graphemeMetrics(span.text);
    let graphemeColumn = span.startColumn;
    let selected = false;
    for (let index = 0; index < metrics.widths.length; index += 1) {
      const start = metrics.boundaries[index];
      const end = metrics.boundaries[index + 1];
      const width = Math.max(1, metrics.widths[index] ?? 1);
      if (start === undefined || end === undefined) continue;
      const graphemeEnd = graphemeColumn + width;
      if (graphemeEnd > left && graphemeColumn <= right) {
        if (graphemeColumn > column) text += " ".repeat(graphemeColumn - column);
        text += span.text.slice(start, end);
        column = Math.max(column, Math.min(graphemeEnd, right + 1));
        selected = true;
      }
      graphemeColumn = graphemeEnd;
    }
    if (selected) column = Math.max(column, Math.min(spanEnd, right + 1));
  }
  return text;
}

function graphemeRangeText(value: string, left: number, right: number): string {
  const metrics = graphemeMetrics(value);
  let column = 0;
  let start = -1;
  let end = -1;
  for (let index = 0; index < metrics.widths.length; index += 1) {
    const graphemeStart = metrics.boundaries[index];
    const graphemeEnd = metrics.boundaries[index + 1];
    const width = Math.max(1, metrics.widths[index] ?? 1);
    if (graphemeStart === undefined || graphemeEnd === undefined) continue;
    const nextColumn = column + width;
    if (nextColumn > left && column <= right) {
      if (start === -1) start = graphemeStart;
      end = graphemeEnd;
    }
    column = nextColumn;
    if (column > right && end !== -1) break;
  }
  return start === -1 || end === -1 ? "" : value.slice(start, end);
}

function assertCopySize(value: string): void {
  if (new TextEncoder().encode(value).byteLength > MAX_TERMINAL_SURFACE_INPUT_BYTES) {
    throw new RangeError("terminal surface copy exceeds its bounded handoff");
  }
}

function normalizeInputLimit(value: number | undefined): number {
  if (value === undefined) return MAX_TERMINAL_SURFACE_INPUT_BYTES;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_TERMINAL_SURFACE_INPUT_BYTES) {
    throw new RangeError("terminal surface input limit is outside its bound");
  }
  return value;
}

function inputBytes(input: string | Uint8Array): Uint8Array {
  if (typeof input === "string") return new TextEncoder().encode(input);
  if (input instanceof Uint8Array) return input.slice();
  throw new TypeError("terminal surface input must be text or bytes");
}

function validateCallback<Value extends (...args: never[]) => unknown>(
  value: Value | undefined,
  name: string,
): Value | undefined {
  if (value !== undefined && typeof value !== "function")
    throw new TypeError(`${name} must be a function`);
  return value;
}

function boundedMessage(value: string, fallback: string): string {
  if (typeof value !== "string" || value.length === 0) return fallback;
  if (value.length <= MAX_TERMINAL_SURFACE_LINE_LENGTH) return value;
  const bounded = value.slice(0, MAX_TERMINAL_SURFACE_LINE_LENGTH);
  const final = bounded.charCodeAt(bounded.length - 1);
  return final >= 0xd800 && final <= 0xdbff ? bounded.slice(0, -1) : bounded;
}
