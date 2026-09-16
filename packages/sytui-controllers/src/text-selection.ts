import { graphemeMetrics } from "./text-input-graphemes.ts";
import { wordRangeAt, type TextInputWordPolicy } from "./text-input-navigation.ts";
import { normalizeFrame, type TextSelectionFrame } from "./text-selection-frame.ts";
import {
  ControllerInputError,
  describeCause,
  errorRecord,
  MAX_CONTROLLER_LISTENERS,
  success,
  type ControllerError,
  type ControllerResult,
} from "./shared.ts";

export type {
  TextSelectionCell,
  TextSelectionFrame,
  TextSelectionSpan,
} from "./text-selection-frame.ts";

export type TextSelectionGranularity = "cell" | "word" | "line";

export interface TextSelectionPoint {
  readonly column: number;
  readonly row: number;
}

export interface TextSelectionRange {
  readonly anchor: TextSelectionPoint;
  readonly extent: TextSelectionPoint;
}

export interface TextSelectionSnapshot {
  readonly revision: bigint;
  readonly frame: TextSelectionFrame | null;
  readonly selection: TextSelectionRange | null;
  readonly anchor: TextSelectionPoint | null;
  readonly extent: TextSelectionPoint | null;
  readonly granularity: TextSelectionGranularity;
  readonly selectedText: string;
  readonly hasSelection: boolean;
  readonly dragging: boolean;
  readonly active: boolean;
  readonly focused: boolean;
}

export interface TextSelectionControllerOptions {
  readonly frame?: TextSelectionFrame | null;
  readonly selection?: TextSelectionRange | null;
  readonly granularity?: TextSelectionGranularity;
  readonly wordPolicy?: TextInputWordPolicy;
  /** Keyboard/pointer fallback is inert until explicitly activated. */
  readonly active?: boolean;
  readonly focused?: boolean;
  readonly onChange?: (snapshot: TextSelectionSnapshot) => void;
}

export interface TextSelectionPointerInput {
  readonly action?: "cancel" | "move" | "press" | "release" | "wheel";
  readonly button?: "none" | "primary" | "middle" | "secondary";
  readonly column: number;
  readonly row: number;
  readonly clickCount?: number;
  readonly modifiers?: readonly string[];
}

export interface TextSelectionKeyboardInput {
  readonly key: string;
  readonly modifiers?: readonly string[];
  readonly eventType?: "press" | "repeat" | "release";
}

export interface TextSelectionDispatch {
  readonly handled: boolean;
  readonly changed: boolean;
  readonly snapshot: TextSelectionSnapshot;
}

interface SelectionUnit {
  readonly row: number;
  readonly column: number;
  readonly width: number;
  readonly text: string;
  readonly selectable: boolean;
}

interface SelectionRow {
  readonly text: string;
  readonly units: readonly Readonly<{
    readonly unit: SelectionUnit;
    readonly start: number;
    readonly end: number;
  }>[];
}

const DEFAULT_GRANULARITY: TextSelectionGranularity = "cell";
const DEFAULT_WORD_POLICY: TextInputWordPolicy = "unicode";

/**
 * Renderer-wide selection state. It consumes already materialized grapheme
 * spans, so pointer and copy operations never split a wide or combining glyph.
 */
export class TextSelectionController {
  readonly #wordPolicy: TextInputWordPolicy;
  #onChange: ((snapshot: TextSelectionSnapshot) => void) | undefined;
  readonly #listeners = new Set<(snapshot: TextSelectionSnapshot) => void>();
  readonly #listenerSubscriptions = new Map<(snapshot: TextSelectionSnapshot) => void, number>();
  #frame: TextSelectionFrame | null;
  #selection: TextSelectionRange | null;
  #granularity: TextSelectionGranularity;
  #dragAnchor: TextSelectionPoint | null = null;
  #dragRange: TextSelectionRange | null = null;
  #dragging = false;
  #lastClick: TextSelectionPoint | null = null;
  #lastClickCount = 0;
  #active: boolean;
  #focused: boolean;
  #revision = 0n;
  #listenerFailure: ControllerError | null = null;
  #disposed = false;
  #subscriptionCount = 0;

  constructor(options: TextSelectionControllerOptions = {}) {
    this.#wordPolicy = options.wordPolicy ?? DEFAULT_WORD_POLICY;
    if (this.#wordPolicy !== "unicode" && this.#wordPolicy !== "whitespace") {
      throw new TypeError("text selection word policy must be unicode or whitespace");
    }
    this.#granularity = normalizeGranularity(options.granularity ?? DEFAULT_GRANULARITY);
    this.#frame = normalizeFrame(options.frame ?? null);
    this.#selection = normalizeSelection(options.selection ?? null, this.#frame);
    this.#active = options.active === true || options.focused === true;
    this.#focused = options.focused === true;
    if (options.onChange !== undefined && typeof options.onChange !== "function") {
      throw new TypeError("text selection onChange must be a function");
    }
    this.#onChange = options.onChange;
  }

  get snapshot(): TextSelectionSnapshot {
    const selection = this.#selection;
    return Object.freeze({
      revision: this.#revision,
      frame: this.#frame,
      selection,
      anchor: selection?.anchor ?? null,
      extent: selection?.extent ?? null,
      granularity: this.#granularity,
      selectedText:
        selection === null || this.#frame === null ? "" : extractSelection(this.#frame, selection),
      hasSelection: selection !== null,
      dragging: this.#dragging,
      active: this.#active,
      focused: this.#focused,
    });
  }

  get frame(): TextSelectionFrame | null {
    return this.#frame;
  }

  get active(): boolean {
    return this.#active;
  }

  get focused(): boolean {
    return this.#focused;
  }

  get listenerFailure(): ControllerError | null {
    return this.#listenerFailure;
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /** Explicitly give renderer-wide interaction precedence over no other input. */
  focus(): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    if (this.#active && this.#focused) return this.snapshot;
    this.#active = true;
    this.#focused = true;
    return this.#commit();
  }

  /** Return keyboard/pointer fallback to the focused widget or host. */
  blur(): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    if (!this.#active && !this.#focused && !this.#dragging) return this.snapshot;
    this.#active = false;
    this.#focused = false;
    this.#dragAnchor = null;
    this.#dragRange = null;
    this.#dragging = false;
    return this.#commit();
  }

  activate(): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    if (this.#active) return this.snapshot;
    this.#active = true;
    return this.#commit();
  }

  deactivate(): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    if (!this.#active && !this.#focused) return this.snapshot;
    this.#active = false;
    this.#focused = false;
    this.#dragAnchor = null;
    this.#dragRange = null;
    this.#dragging = false;
    return this.#commit();
  }

  subscribe(listener: (snapshot: TextSelectionSnapshot) => void): () => void {
    if (this.#disposed) return () => undefined;
    if (typeof listener !== "function")
      throw new ControllerInputError("text selection listener must be a function");
    if (this.#subscriptionCount >= MAX_CONTROLLER_LISTENERS) {
      throw new ControllerInputError(`at most ${MAX_CONTROLLER_LISTENERS} listeners are supported`);
    }
    const subscriptions = this.#listenerSubscriptions.get(listener) ?? 0;
    this.#listeners.add(listener);
    this.#listenerSubscriptions.set(listener, subscriptions + 1);
    this.#subscriptionCount += 1;
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      this.#removeListenerSubscription(listener);
    };
  }

  dispose(): ControllerResult<null> {
    if (this.#disposed) return success(null);
    this.#disposed = true;
    this.#onChange = undefined;
    this.#listeners.clear();
    this.#listenerSubscriptions.clear();
    this.#subscriptionCount = 0;
    return success(null);
  }

  setFrame(frame: TextSelectionFrame | null): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    const normalized = normalizeFrame(frame);
    this.#frame = normalized;
    this.#selection = normalizeSelection(this.#selection, normalized);
    this.#dragAnchor = null;
    this.#dragRange = null;
    this.#dragging = false;
    return this.#commit();
  }

  setGranularity(granularity: TextSelectionGranularity): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    const normalized = normalizeGranularity(granularity);
    if (normalized === this.#granularity) return this.snapshot;
    this.#granularity = normalized;
    return this.#commit();
  }

  setSelection(selection: TextSelectionRange | null): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    this.#selection = normalizeSelection(selection, this.#frame);
    this.#dragAnchor = null;
    this.#dragRange = null;
    this.#dragging = false;
    if (this.#selection !== null) this.#active = true;
    return this.#commit();
  }

  clear(): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    if (this.#selection === null && !this.#dragging && !this.#active && !this.#focused) {
      return this.snapshot;
    }
    this.#selection = null;
    this.#dragAnchor = null;
    this.#dragRange = null;
    this.#dragging = false;
    this.#active = false;
    this.#focused = false;
    return this.#commit();
  }

  copy(): string {
    return this.snapshot.selectedText;
  }

  select(point: TextSelectionPoint, granularity = this.#granularity): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    const checked = checkedPoint(point, this.#frame);
    if (this.#frame === null || checked === null) return this.snapshot;
    this.#granularity = normalizeGranularity(granularity);
    const clickedUnit = unitAt(selectionRow(this.#frame, checked.row).units, checked.column);
    if (clickedUnit === undefined || !clickedUnit.unit.selectable) return this.snapshot;
    this.#selection = selectionAt(this.#frame, checked, this.#granularity, this.#wordPolicy);
    this.#dragAnchor = this.#selection.anchor;
    this.#dragRange = this.#selection;
    this.#dragging = false;
    this.#active = true;
    return this.#commit();
  }

  extend(point: TextSelectionPoint): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    const checked = checkedPoint(point, this.#frame);
    if (this.#frame === null || checked === null) return this.snapshot;
    const anchor = this.#selection?.anchor ?? checked;
    this.#selection = selectionBetween(
      this.#frame,
      anchor,
      checked,
      this.#granularity,
      this.#wordPolicy,
    );
    this.#active = true;
    return this.#commit();
  }

  dispatchPointer(input: TextSelectionPointerInput): TextSelectionDispatch {
    const before = this.snapshot;
    if (this.#disposed) return Object.freeze({ handled: false, changed: false, snapshot: before });
    const after = this.pointer(input);
    const action = input.action ?? "release";
    const point =
      this.#frame === null
        ? null
        : checkedPoint({ column: input.column, row: input.row }, this.#frame);
    const selectablePoint =
      point !== null && this.#frame !== null
        ? unitAt(selectionRow(this.#frame, point.row).units, point.column)?.unit.selectable === true
        : false;
    return Object.freeze({
      handled:
        before.frame !== null &&
        action !== "wheel" &&
        (action === "cancel"
          ? before.dragging
          : action === "move" || action === "release"
            ? before.dragging
            : selectablePoint) &&
        (input.button === undefined || input.button === "none" || input.button === "primary"),
      changed: after.revision !== before.revision,
      snapshot: after,
    });
  }

  pointer(input: TextSelectionPointerInput): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    const action = input.action ?? "release";
    if (this.#frame === null || !validPointer(input)) return this.snapshot;
    if (action === "cancel") {
      this.#dragAnchor = null;
      this.#dragRange = null;
      this.#dragging = false;
      return this.#commit();
    }
    if (input.button !== undefined && input.button !== "none" && input.button !== "primary") {
      return this.snapshot;
    }
    const point = checkedPoint({ column: input.column, row: input.row }, this.#frame);
    if (point === null) return this.snapshot;
    if (action === "press") {
      const clickCount = clickCountFor(input, point, this.#lastClick, this.#lastClickCount);
      const granularity = clickCount >= 3 ? "line" : clickCount >= 2 ? "word" : "cell";
      this.#granularity = granularity;
      const shift = hasModifier(input.modifiers, "shift");
      const clickedUnit = unitAt(selectionRow(this.#frame, point.row).units, point.column);
      if (clickedUnit === undefined || !clickedUnit.unit.selectable) return this.snapshot;
      const anchor = shift && this.#selection !== null ? this.#selection.anchor : null;
      this.#selection =
        anchor === null
          ? selectionAt(this.#frame, point, granularity, this.#wordPolicy)
          : selectionBetween(this.#frame, anchor, point, granularity, this.#wordPolicy);
      this.#dragAnchor = this.#selection.anchor;
      this.#dragRange = this.#selection;
      this.#dragging = true;
      this.#active = true;
      this.#focused = true;
      this.#lastClick = point;
      this.#lastClickCount = clickCount;
      return this.#commit();
    }
    if (action === "move") {
      if (!this.#dragging || this.#dragAnchor === null) return this.snapshot;
      this.#lastClick = null;
      this.#lastClickCount = 0;
      this.#selection = selectionBetween(
        this.#frame,
        this.#dragRange?.anchor ?? this.#dragAnchor,
        point,
        this.#granularity,
        this.#wordPolicy,
      );
      return this.#commit();
    }
    if (action === "release") {
      if (!this.#dragging) return this.snapshot;
      this.#selection = selectionBetween(
        this.#frame,
        this.#dragRange?.anchor ?? this.#dragAnchor ?? point,
        point,
        this.#granularity,
        this.#wordPolicy,
      );
      this.#dragging = false;
      this.#dragAnchor = null;
      this.#dragRange = null;
      return this.#commit();
    }
    return this.snapshot;
  }

  dispatchKeyboard(input: TextSelectionKeyboardInput): TextSelectionDispatch {
    const before = this.snapshot;
    if (this.#disposed) return Object.freeze({ handled: false, changed: false, snapshot: before });
    const after = this.keyboard(input);
    const key = input.key.toLowerCase();
    const handled =
      (key === "c" || key === "insert") &&
      input.eventType !== "release" &&
      this.#engaged() &&
      this.#selection !== null &&
      (hasModifier(input.modifiers, "control") || hasModifier(input.modifiers, "meta"));
    return Object.freeze({
      handled: handled || after.revision !== before.revision,
      changed: after.revision !== before.revision,
      snapshot: after,
    });
  }

  keyboard(input: TextSelectionKeyboardInput): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    if (input === null || typeof input !== "object" || typeof input.key !== "string") {
      throw new TypeError("text selection keyboard input must include a key");
    }
    if (input.eventType === "release") return this.snapshot;
    const key = input.key.toLowerCase();
    const modifiers = input.modifiers;
    if (
      (key === "c" || key === "insert") &&
      (hasModifier(modifiers, "control") || hasModifier(modifiers, "meta"))
    ) {
      if (!this.#engaged()) return this.snapshot;
      return this.snapshot;
    }
    if (key === "escape") return this.#engaged() ? this.clear() : this.snapshot;
    if (this.#frame === null) return this.snapshot;
    if (!this.#engaged()) return this.snapshot;
    if (
      (key === "a" || key === "selectall") &&
      (hasModifier(modifiers, "control") || hasModifier(modifiers, "meta"))
    ) {
      return this.selectAll();
    }
    return this.#keyboardNavigate(key, modifiers);
  }

  #keyboardNavigate(key: string, modifiers: readonly string[] | undefined): TextSelectionSnapshot {
    const frame = this.#frame;
    if (frame === null) return this.snapshot;
    const point = this.#selection?.extent ?? firstPoint(frame);
    if (point === null) return this.snapshot;
    const shift = hasModifier(modifiers, "shift");
    if (key === "home" || key === "end") {
      const target =
        key === "home" ? firstPointOnRow(frame, point.row) : lastPointOnRow(frame, point.row);
      if (target === null) return this.snapshot;
      return shift ? this.extend(target) : this.select(target, "cell");
    }
    const direction =
      key === "arrowleft" || key === "arrowup"
        ? -1
        : key === "arrowright" || key === "arrowdown"
          ? 1
          : 0;
    if (direction === 0) return this.snapshot;
    const target = adjacentPoint(frame, point, key, direction);
    if (target === null) return this.snapshot;
    if (shift) return this.extend(target);
    return this.select(target, "cell");
  }

  private selectAll(): TextSelectionSnapshot {
    if (this.#frame === null) return this.snapshot;
    const first = firstPoint(this.#frame);
    const last = lastPoint(this.#frame);
    if (first === null || last === null) return this.snapshot;
    this.#granularity = "cell";
    this.#selection = Object.freeze({ anchor: first, extent: last });
    this.#active = true;
    return this.#commit();
  }

  #engaged(): boolean {
    return this.#active || this.#focused;
  }

  #commit(): TextSelectionSnapshot {
    if (this.#disposed) return this.snapshot;
    this.#revision += 1n;
    const snapshot = this.snapshot;
    const onChange = this.#onChange;
    if (onChange !== undefined) {
      try {
        onChange(snapshot);
      } catch (cause: unknown) {
        this.#recordListenerFailure(cause);
        if (this.#onChange === onChange) this.#onChange = undefined;
      }
    }
    for (const listener of Array.from(this.#listeners)) {
      try {
        listener(snapshot);
      } catch (cause: unknown) {
        this.#recordListenerFailure(cause);
        this.#removeListener(listener);
      }
    }
    return snapshot;
  }

  #recordListenerFailure(cause: unknown): void {
    this.#listenerFailure ??= errorRecord(
      "controller-listener-failed",
      "text-selection.notify",
      ["a non-throwing subscriber"],
      [describeCause(cause)],
      "repair or remove the subscriber before dispatching again",
    );
  }

  #removeListenerSubscription(listener: (snapshot: TextSelectionSnapshot) => void): void {
    const subscriptions = this.#listenerSubscriptions.get(listener);
    if (subscriptions === undefined) return;
    this.#subscriptionCount -= 1;
    if (subscriptions === 1) {
      this.#listenerSubscriptions.delete(listener);
      this.#listeners.delete(listener);
    } else {
      this.#listenerSubscriptions.set(listener, subscriptions - 1);
    }
  }

  #removeListener(listener: (snapshot: TextSelectionSnapshot) => void): void {
    const subscriptions = this.#listenerSubscriptions.get(listener) ?? 0;
    this.#subscriptionCount -= subscriptions;
    this.#listenerSubscriptions.delete(listener);
    this.#listeners.delete(listener);
  }
}

export type RendererTextSelectionController = TextSelectionController;
export type RendererSelectionController = TextSelectionController;

function normalizeGranularity(value: TextSelectionGranularity): TextSelectionGranularity {
  if (value !== "cell" && value !== "word" && value !== "line") {
    throw new TypeError("text selection granularity must be cell, word, or line");
  }
  return value;
}

function normalizeSelection(
  selection: TextSelectionRange | null,
  frame: TextSelectionFrame | null,
): TextSelectionRange | null {
  if (selection === null || frame === null) return null;
  const anchor = checkedPoint(selection.anchor, frame);
  const extent = checkedPoint(selection.extent, frame);
  return anchor === null || extent === null ? null : Object.freeze({ anchor, extent });
}

function checkedPoint(
  point: TextSelectionPoint,
  frame: TextSelectionFrame | null,
): TextSelectionPoint | null {
  if (
    point === null ||
    typeof point !== "object" ||
    !Number.isSafeInteger(point.column) ||
    !Number.isSafeInteger(point.row) ||
    frame === null
  )
    return null;
  return Object.freeze({
    column: Math.min(Math.max(0, point.column), frame.columns - 1),
    row: Math.min(Math.max(0, point.row), frame.rows - 1),
  });
}

function selectionAt(
  frame: TextSelectionFrame,
  point: TextSelectionPoint,
  granularity: TextSelectionGranularity,
  policy: TextInputWordPolicy,
): TextSelectionRange {
  if (granularity === "line") {
    return Object.freeze({
      anchor: Object.freeze({ column: 0, row: point.row }),
      extent: Object.freeze({ column: frame.columns - 1, row: point.row }),
    });
  }
  if (granularity === "word") {
    const row = selectionRow(frame, point.row);
    const unit = unitAt(row.units, point.column);
    if (unit !== undefined) {
      const range = wordRangeAt(row.text, unit.start, undefined, policy);
      if (range !== undefined) {
        const selected = row.units.filter(
          (candidate) => candidate.start < range.end && range.start < candidate.end,
        );
        if (selected.length > 0) return rangeForUnits(selected, point);
      }
    }
  }
  const unit = unitAt(selectionRow(frame, point.row).units, point.column);
  if (unit === undefined) return Object.freeze({ anchor: point, extent: point });
  return Object.freeze({
    anchor: Object.freeze({ column: unit.unit.column, row: unit.unit.row }),
    extent: Object.freeze({ column: unit.unit.column + unit.unit.width - 1, row: unit.unit.row }),
  });
}

function selectionBetween(
  frame: TextSelectionFrame,
  anchor: TextSelectionPoint,
  point: TextSelectionPoint,
  granularity: TextSelectionGranularity,
  policy: TextInputWordPolicy,
): TextSelectionRange {
  const base = selectionAt(frame, anchor, granularity, policy);
  const targetUnit = unitAt(selectionRow(frame, point.row).units, point.column);
  if (targetUnit === undefined || !targetUnit.unit.selectable) return base;
  const target = selectionAt(frame, point, granularity, policy);
  if (comparePoint(target.extent, base.anchor) < 0) {
    return Object.freeze({ anchor: base.extent, extent: target.anchor });
  }
  if (comparePoint(target.anchor, base.extent) > 0) {
    return Object.freeze({ anchor: base.anchor, extent: target.extent });
  }
  return base;
}

function rangeForUnits(
  units: readonly SelectionRow["units"][number][],
  fallback: TextSelectionPoint,
): TextSelectionRange {
  const first = units[0]?.unit;
  const last = units.at(-1)?.unit;
  if (first === undefined || last === undefined)
    return Object.freeze({ anchor: fallback, extent: fallback });
  return Object.freeze({
    anchor: Object.freeze({ column: first.column, row: first.row }),
    extent: Object.freeze({ column: last.column + last.width - 1, row: last.row }),
  });
}

function selectionRow(frame: TextSelectionFrame, row: number): SelectionRow {
  const units: Readonly<{
    readonly unit: SelectionUnit;
    readonly start: number;
    readonly end: number;
  }>[] = [];
  const spans = frame.spans.filter((span) => span.row === row);
  let column = 0;
  let text = "";
  for (const span of spans) {
    if (span.column > column) {
      const gap = " ".repeat(span.column - column);
      text += gap;
      column = span.column;
    }
    const metrics = graphemeMetrics(span.text, frame.unicodeProfile);
    let localColumn = span.column;
    for (let index = 0; index < metrics.widths.length; index += 1) {
      const start = metrics.boundaries[index];
      const end = metrics.boundaries[index + 1];
      if (start === undefined || end === undefined) continue;
      const width =
        metrics.widths.length === 1 ? span.width : Math.max(1, metrics.widths[index] ?? 1);
      const value = span.text.slice(start, end);
      const unit = Object.freeze({
        row,
        column: localColumn,
        width,
        text: value,
        selectable: span.selectable !== false,
      });
      const unitStart = text.length;
      text += value;
      units.push(Object.freeze({ unit, start: unitStart, end: text.length }));
      localColumn += width;
    }
    column = Math.max(column, span.column + span.width);
  }
  return Object.freeze({ text, units: Object.freeze(units) });
}

function unitAt(
  units: readonly Readonly<{
    readonly unit: SelectionUnit;
    readonly start: number;
    readonly end: number;
  }>[],
  column: number,
):
  | Readonly<{ readonly unit: SelectionUnit; readonly start: number; readonly end: number }>
  | undefined {
  return units.find(({ unit }) => column >= unit.column && column < unit.column + unit.width);
}

function extractSelection(frame: TextSelectionFrame, selection: TextSelectionRange): string {
  const start = orderedPoint(selection.anchor, selection.extent);
  const end =
    comparePoint(selection.anchor, selection.extent) <= 0 ? selection.extent : selection.anchor;
  const lines: string[] = [];
  for (let row = start.row; row <= end.row; row += 1) {
    const left = row === start.row ? start.column : 0;
    const right = row === end.row ? end.column : frame.columns - 1;
    const line: string[] = [];
    let cursor = left;
    for (const entry of selectionRow(frame, row).units) {
      const unit = entry.unit;
      if (!unit.selectable || unit.column + unit.width <= left || unit.column > right) continue;
      if (unit.column > cursor) line.push(" ".repeat(unit.column - cursor));
      line.push(unit.text);
      cursor = Math.max(cursor, unit.column + unit.width);
    }
    lines.push(line.join("").trimEnd());
  }
  return lines.join("\n");
}

function orderedPoint(left: TextSelectionPoint, right: TextSelectionPoint): TextSelectionPoint {
  return comparePoint(left, right) <= 0 ? left : right;
}

function comparePoint(left: TextSelectionPoint, right: TextSelectionPoint): number {
  return left.row - right.row || left.column - right.column;
}

function firstPoint(frame: TextSelectionFrame): TextSelectionPoint | null {
  const unit = frame.spans.find((span) => span.selectable !== false);
  return unit === undefined ? null : Object.freeze({ column: unit.column, row: unit.row });
}

function lastPoint(frame: TextSelectionFrame): TextSelectionPoint | null {
  const spans = frame.spans.filter((span) => span.selectable !== false);
  const span = spans.at(-1);
  return span === undefined
    ? null
    : Object.freeze({ column: span.column + span.width - 1, row: span.row });
}

function firstPointOnRow(frame: TextSelectionFrame, row: number): TextSelectionPoint | null {
  const unit = selectionRow(frame, row).units.find(({ unit: candidate }) => candidate.selectable);
  return unit === undefined
    ? null
    : Object.freeze({ column: unit.unit.column, row: unit.unit.row });
}

function lastPointOnRow(frame: TextSelectionFrame, row: number): TextSelectionPoint | null {
  const units = selectionRow(frame, row).units.filter(
    ({ unit: candidate }) => candidate.selectable,
  );
  const unit = units.at(-1)?.unit;
  return unit === undefined
    ? null
    : Object.freeze({ column: unit.column + unit.width - 1, row: unit.row });
}

function adjacentPoint(
  frame: TextSelectionFrame,
  point: TextSelectionPoint,
  key: string,
  direction: -1 | 1,
): TextSelectionPoint | null {
  if (key === "arrowup" || key === "arrowdown") {
    const row = point.row + direction;
    if (row < 0 || row >= frame.rows) return null;
    const units = selectionRow(frame, row).units.filter(({ unit }) => unit.selectable);
    const candidate = units.reduce<SelectionUnit | null>((closest, entry) => {
      const current = entry.unit;
      if (closest === null) return current;
      const currentDistance = Math.abs(current.column - point.column);
      const closestDistance = Math.abs(closest.column - point.column);
      return currentDistance < closestDistance ? current : closest;
    }, null);
    return candidate === null
      ? null
      : Object.freeze({ column: candidate.column, row: candidate.row });
  }
  const units = selectionRow(frame, point.row).units.filter(({ unit }) => unit.selectable);
  const currentIndex = units.findIndex(
    ({ unit }) => point.column >= unit.column && point.column < unit.column + unit.width,
  );
  const index =
    currentIndex < 0 ? (direction < 0 ? units.length - 1 : 0) : currentIndex + direction;
  const candidate = units[index]?.unit;
  return candidate === undefined
    ? null
    : Object.freeze({ column: candidate.column, row: candidate.row });
}

function clickCountFor(
  input: TextSelectionPointerInput,
  point: TextSelectionPoint,
  previous: TextSelectionPoint | null,
  previousCount: number,
): number {
  if (input.clickCount !== undefined) {
    if (!Number.isSafeInteger(input.clickCount) || input.clickCount < 1) {
      throw new RangeError("text selection click count must be positive");
    }
    return input.clickCount;
  }
  if (previous !== null && thisPointEqual(point, previous)) return Math.min(3, previousCount + 1);
  return 1;
}

function thisPointEqual(left: TextSelectionPoint, right: TextSelectionPoint): boolean {
  return left.column === right.column && left.row === right.row;
}

function validPointer(input: TextSelectionPointerInput): boolean {
  return (
    input !== null &&
    typeof input === "object" &&
    Number.isSafeInteger(input.column) &&
    Number.isSafeInteger(input.row) &&
    input.column >= 0 &&
    input.row >= 0 &&
    (input.action === undefined ||
      ["cancel", "move", "press", "release", "wheel"].includes(input.action))
  );
}

function hasModifier(modifiers: readonly string[] | undefined, value: string): boolean {
  return (
    modifiers?.some(
      (modifier) => modifier === value || (value === "control" && modifier === "ctrl"),
    ) ?? false
  );
}
