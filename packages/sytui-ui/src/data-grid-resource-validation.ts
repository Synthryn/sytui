import {
  cx,
  type UIChild,
  type UIElement,
  type UIKey,
  type UIPropValue,
  type UIStyle,
} from "@sytui/jsx";

import {
  MAX_DATA_GRID_SOURCE_ROWS,
  type DataGridQueryRequest,
  type DataGridQueryResult,
} from "./data-grid-source.ts";
import type {
  DataGridCell,
  DataGridCellMap,
  DataGridCellValue,
  DataGridRichCell,
  DataGridRow,
} from "./data-grid-types.ts";

const MAX_DATA_GRID_QUERY_COLUMNS = 256;
const MAX_DATA_GRID_QUERY_IDENTIFIER_LENGTH = 256;
const MAX_DATA_GRID_CHILDREN = 65_536;
const MAX_DATA_GRID_VALUE_DEPTH = 32;
const MAX_DATA_GRID_PROPS = 256;

export function normalizeDataGridResult(
  value: unknown,
  request: DataGridQueryRequest,
): DataGridQueryResult {
  if (!isRecord(value) || !Array.isArray(value.rows)) {
    throw new TypeError("DataGrid query must return a bounded result");
  }
  const totalCount = value.totalCount;
  if (!isBoundedInteger(totalCount, 0, MAX_DATA_GRID_SOURCE_ROWS)) {
    throw new RangeError("DataGrid query totalCount is out of bounds");
  }
  const sourceRows = value.rows;
  const seen = new WeakSet<object>();
  const rows = withSnapshotObject(sourceRows, seen, "rows", () => {
    const count = Math.min(request.limit, totalCount, sourceRows.length);
    const normalized: DataGridRow[] = [];
    for (let index = 0; index < count; index += 1) {
      normalized.push(normalizeRow(sourceRows[index], `rows[${String(index)}]`, seen));
    }
    return Object.freeze(normalized);
  });
  const maxStart = Math.max(0, totalCount - (rows.length === 0 ? request.limit : rows.length));
  const sourceStart = value.start;
  const start = isBoundedInteger(sourceStart, 0, MAX_DATA_GRID_SOURCE_ROWS)
    ? Math.min(maxStart, sourceStart)
    : Math.min(maxStart, request.offset);
  const end = start + rows.length;
  const activeIndex = value.activeIndex;
  const boundedActiveIndex =
    isBoundedInteger(activeIndex, start, Math.max(start, end - 1)) && activeIndex < end
      ? activeIndex
      : undefined;
  const truncated = value.truncated === true;
  return Object.freeze({
    totalCount,
    start,
    rows,
    ...(boundedActiveIndex === undefined ? {} : { activeIndex: boundedActiveIndex }),
    ...(truncated ? { truncated: true as const } : {}),
  });
}

function normalizeRow(value: unknown, path: string, seen: WeakSet<object>): DataGridRow {
  if (!isRecord(value)) throw new TypeError(`${path} must be a DataGrid row`);
  return withSnapshotObject(value, seen, path, () => {
    const id = normalizeRequiredIdentity(value.id, `${path}.id`);
    const cells = normalizeCells(value.cells, `${path}.cells`, seen);
    const label = normalizeOptionalString(value.label, `${path}.label`);
    const disabled = normalizeOptionalBoolean(value.disabled, `${path}.disabled`);
    const selected = normalizeOptionalBoolean(value.selected, `${path}.selected`);
    const active = normalizeOptionalBoolean(value.active, `${path}.active`);
    const commandId = normalizeOptionalString(value.commandId, `${path}.commandId`);
    return Object.freeze({
      id,
      cells,
      ...(label === undefined ? {} : { label }),
      ...(disabled === undefined ? {} : { disabled }),
      ...(selected === undefined ? {} : { selected }),
      ...(active === undefined ? {} : { active }),
      ...(commandId === undefined ? {} : { commandId }),
    });
  });
}

function normalizeCells(
  value: unknown,
  path: string,
  seen: WeakSet<object>,
): readonly DataGridCell[] | DataGridCellMap {
  if (isUnknownArray(value)) {
    if (value.length > MAX_DATA_GRID_QUERY_COLUMNS) {
      throw new RangeError(`${path} exceeds ${MAX_DATA_GRID_QUERY_COLUMNS} cells`);
    }
    return withSnapshotObject(value, seen, path, () => {
      const cells: DataGridCell[] = [];
      for (let index = 0; index < value.length; index += 1) {
        cells.push(normalizeCell(value[index], `${path}[${String(index)}]`, seen));
      }
      return Object.freeze(cells);
    });
  }
  if (!isRecord(value)) throw new TypeError(`${path} must be a cell array or map`);
  return withSnapshotObject(value, seen, path, () => {
    const keys = Object.keys(value);
    if (keys.length > MAX_DATA_GRID_QUERY_COLUMNS) {
      throw new RangeError(`${path} exceeds ${MAX_DATA_GRID_QUERY_COLUMNS} cells`);
    }
    const entries: Array<[string, DataGridCell]> = [];
    for (const key of keys) {
      entries.push([key, normalizeCell(value[key], `${path}.${key}`, seen)]);
    }
    return Object.freeze(Object.fromEntries(entries));
  });
}

function normalizeCell(value: unknown, path: string, seen: WeakSet<object>): DataGridCell {
  if (
    value === undefined ||
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "bigint"
  ) {
    return value;
  }
  if (isUnknownArray(value)) return normalizeChildArray(value, path, seen, 0);
  if (!isRecord(value)) throw new TypeError(`${path} must be a DataGrid cell`);
  return looksLikeUIElement(value)
    ? normalizeElement(value, path, seen, 0)
    : normalizeRichCell(value, path, seen);
}

function normalizeRichCell(
  value: Readonly<Record<string, unknown>>,
  path: string,
  seen: WeakSet<object>,
): DataGridRichCell {
  return withSnapshotObject(value, seen, path, () => {
    const allowed = new Set([
      "content",
      "text",
      "value",
      "sortValue",
      "label",
      "className",
      "style",
      "tone",
    ]);
    if (Object.keys(value).some((key) => !allowed.has(key))) {
      throw new TypeError(`${path} contains unknown fields`);
    }
    const content = value.content;
    const text = normalizeOptionalString(value.text, `${path}.text`);
    const cellValue = normalizeCellValue(value.value, `${path}.value`);
    const sortValue = normalizeCellValue(value.sortValue, `${path}.sortValue`);
    const label = normalizeOptionalString(value.label, `${path}.label`);
    const className = normalizeClassName(value.className, `${path}.className`);
    const tone = normalizeTone(value.tone, `${path}.tone`);
    const style = normalizeStyle(value.style, `${path}.style`, seen);
    const normalized: {
      content?: UIChild;
      text?: string;
      value?: DataGridCellValue;
      sortValue?: DataGridCellValue;
      label?: string;
      className?: DataGridRichCell["className"];
      style?: UIStyle;
      tone?: DataGridRichCell["tone"];
    } = {};
    if (content !== undefined)
      normalized.content = normalizeChild(content, `${path}.content`, seen, 0);
    if (text !== undefined) normalized.text = text;
    if (cellValue !== undefined) normalized.value = cellValue;
    if (sortValue !== undefined) normalized.sortValue = sortValue;
    if (label !== undefined) normalized.label = label;
    if (className !== undefined) normalized.className = className;
    if (style !== undefined) normalized.style = style;
    if (tone !== undefined) normalized.tone = tone;
    return Object.freeze(normalized);
  });
}

function normalizeCellValue(value: unknown, path: string): DataGridCellValue | undefined {
  if (
    value === undefined ||
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "bigint"
  ) {
    return value;
  }
  throw new TypeError(`${path} must be a DataGrid cell value`);
}

function normalizeChild(
  value: unknown,
  path: string,
  seen: WeakSet<object>,
  depth: number,
): UIChild {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "bigint"
  ) {
    return value;
  }
  if (depth >= MAX_DATA_GRID_VALUE_DEPTH) {
    throw new RangeError(`${path} exceeds child depth`);
  }
  if (isUnknownArray(value)) return normalizeChildArray(value, path, seen, depth + 1);
  if (isRecord(value) && looksLikeUIElement(value)) {
    return normalizeElement(value, path, seen, depth + 1);
  }
  throw new TypeError(`${path} must be a UI child`);
}

function normalizeChildArray(
  value: readonly unknown[],
  path: string,
  seen: WeakSet<object>,
  depth: number,
): UIChild {
  if (value.length > MAX_DATA_GRID_CHILDREN) {
    throw new RangeError(`${path} exceeds ${MAX_DATA_GRID_CHILDREN} children`);
  }
  return withSnapshotObject(value, seen, path, () => {
    const children: UIChild[] = [];
    for (let index = 0; index < value.length; index += 1) {
      children.push(normalizeChild(value[index], `${path}[${String(index)}]`, seen, depth));
    }
    return Object.freeze(children);
  });
}

function normalizeElement(
  value: Readonly<Record<string, unknown>>,
  path: string,
  seen: WeakSet<object>,
  depth: number,
): UIElement {
  if (depth >= MAX_DATA_GRID_VALUE_DEPTH) throw new RangeError(`${path} exceeds element depth`);
  return withSnapshotObject(value, seen, path, () => {
    const kind = normalizeElementKind(value.kind, `${path}.kind`);
    const key = value.key;
    if (typeof key !== "string" && key !== null) {
      throw new TypeError(`${path}.key must be text or null`);
    }
    if (!isRecord(value.props)) throw new TypeError(`${path}.props must be a record`);
    if (!isUnknownArray(value.children)) throw new TypeError(`${path}.children must be an array`);
    if (value.children.length > MAX_DATA_GRID_CHILDREN) {
      throw new RangeError(`${path}.children exceeds ${MAX_DATA_GRID_CHILDREN}`);
    }
    const props = normalizeProps(value.props, `${path}.props`, seen, depth + 1);
    const children: UIElement[] = [];
    for (let index = 0; index < value.children.length; index += 1) {
      const child = value.children[index];
      if (!isRecord(child)) throw new TypeError(`${path}.children must contain elements`);
      children.push(normalizeElement(child, `${path}.children[${String(index)}]`, seen, depth + 1));
    }
    return Object.freeze({ kind, key, props, children: Object.freeze(children) });
  });
}

function normalizeProps(
  value: Readonly<Record<string, unknown>>,
  path: string,
  seen: WeakSet<object>,
  depth: number,
): Readonly<Record<string, UIPropValue>> {
  return withSnapshotObject(value, seen, path, () => {
    const keys = Object.keys(value);
    if (keys.length > MAX_DATA_GRID_PROPS) throw new RangeError(`${path} exceeds property bound`);
    const entries: Array<[string, UIPropValue]> = [];
    for (const key of keys) {
      if (key.length > MAX_DATA_GRID_QUERY_IDENTIFIER_LENGTH) {
        throw new RangeError(`${path} contains an oversized key`);
      }
      entries.push([key, normalizePropValue(value[key], `${path}.${key}`, seen, depth)]);
    }
    return Object.freeze(Object.fromEntries(entries));
  });
}

function normalizePropValue(
  value: unknown,
  path: string,
  seen: WeakSet<object>,
  depth: number,
): UIPropValue {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "bigint"
  ) {
    return value;
  }
  if (depth >= MAX_DATA_GRID_VALUE_DEPTH) throw new RangeError(`${path} exceeds property depth`);
  if (isUnknownArray(value)) {
    if (value.length > MAX_DATA_GRID_CHILDREN) throw new RangeError(`${path} exceeds child bound`);
    return withSnapshotObject(value, seen, path, () =>
      Object.freeze(
        value.map((item, index) =>
          normalizePropValue(item, `${path}[${String(index)}]`, seen, depth + 1),
        ),
      ),
    );
  }
  if (!isRecord(value)) throw new TypeError(`${path} must be terminal-safe`);
  return normalizeProps(value, path, seen, depth + 1);
}

function normalizeStyle(value: unknown, path: string, seen: WeakSet<object>): UIStyle | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new TypeError(`${path} must be a style record`);
  const normalized = snapshotRecord(value, path, seen, 0);
  if (!isUIStyleRecord(normalized)) throw new TypeError(`${path} is invalid`);
  return normalized;
}

function snapshotRecord(
  value: Readonly<Record<string, unknown>>,
  path: string,
  seen: WeakSet<object>,
  depth: number,
): Readonly<Record<string, unknown>> {
  if (depth >= MAX_DATA_GRID_VALUE_DEPTH) throw new RangeError(`${path} exceeds value depth`);
  return withSnapshotObject(value, seen, path, () => {
    const keys = Object.keys(value);
    if (keys.length > MAX_DATA_GRID_PROPS) throw new RangeError(`${path} exceeds property bound`);
    const entries: Array<[string, unknown]> = [];
    for (const key of keys) {
      entries.push([key, snapshotValue(value[key], `${path}.${key}`, seen, depth + 1)]);
    }
    return Object.freeze(Object.fromEntries(entries));
  });
}

function snapshotValue(
  value: unknown,
  path: string,
  seen: WeakSet<object>,
  depth: number,
): unknown {
  if (
    value === undefined ||
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string" ||
    typeof value === "bigint"
  ) {
    return value;
  }
  if (isUnknownArray(value)) {
    if (value.length > MAX_DATA_GRID_CHILDREN) throw new RangeError(`${path} exceeds child bound`);
    return withSnapshotObject(value, seen, path, () =>
      Object.freeze(
        value.map((item, index) =>
          snapshotValue(item, `${path}[${String(index)}]`, seen, depth + 1),
        ),
      ),
    );
  }
  if (!isRecord(value)) throw new TypeError(`${path} must be a bounded record`);
  return snapshotRecord(value, path, seen, depth + 1);
}

function normalizeElementKind(value: unknown, path: string): UIElement["kind"] {
  if (
    value === "custom-surface" ||
    value === "fragment" ||
    value === "input" ||
    value === "overlay" ||
    value === "portal" ||
    value === "scroll-area" ||
    value === "text" ||
    value === "view"
  ) {
    return value;
  }
  throw new TypeError(`${path} is invalid`);
}

function normalizeTone(value: unknown, path: string): DataGridRichCell["tone"] | undefined {
  if (value === undefined) return undefined;
  if (
    value === "default" ||
    value === "muted" ||
    value === "accent" ||
    value === "danger" ||
    value === "success"
  ) {
    return value;
  }
  throw new TypeError(`${path} is invalid`);
}

function normalizeClassName(
  value: unknown,
  path: string,
): DataGridRichCell["className"] | undefined {
  const text = normalizeOptionalString(value, path);
  if (text === undefined) return undefined;
  if (text.length > 16_384) throw new RangeError(`${path} exceeds its length bound`);
  return cx(text);
}

function isUIStyleRecord(
  value: Readonly<Record<string, unknown>>,
): value is UIStyle & Readonly<Record<string, unknown>> {
  const allowed = new Set([
    "layout",
    "paint",
    "interaction",
    "glyphProfile",
    "utilities",
    "recipe",
    "variant",
    "conditions",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return false;
  return (
    isStyleLayout(value.layout) &&
    isStylePaint(value.paint) &&
    isStyleInteraction(value.interaction) &&
    isOptionalEnum(value.glyphProfile, ["unicode", "ascii"]) &&
    (typeof value.utilities === "undefined" ||
      typeof value.utilities === "string" ||
      isStringArray(value.utilities)) &&
    (typeof value.recipe === "undefined" || typeof value.recipe === "string") &&
    isStylePatch(value.variant) &&
    (typeof value.conditions === "undefined" || isStringArray(value.conditions))
  );
}

function isStylePatch(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  const allowed = new Set(["layout", "paint", "interaction", "glyphProfile"]);
  return (
    !Object.keys(value).some((key) => !allowed.has(key)) &&
    isStyleLayout(value.layout) &&
    isStylePaint(value.paint) &&
    isStyleInteraction(value.interaction) &&
    isOptionalEnum(value.glyphProfile, ["unicode", "ascii"])
  );
}

function isStyleLayout(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  const allowed = new Set([
    "direction",
    "width",
    "height",
    "gap",
    "padding",
    "overflow",
    "minWidth",
    "minHeight",
  ]);
  return (
    !Object.keys(value).some((key) => !allowed.has(key)) &&
    isOptionalEnum(value.direction, ["column", "row"]) &&
    isStyleLength(value.width) &&
    isStyleLength(value.height) &&
    isOptionalFiniteNumber(value.gap) &&
    isOptionalFiniteNumber(value.padding) &&
    isOptionalEnum(value.overflow, ["clip", "scroll", "visible"]) &&
    isOptionalFiniteNumber(value.minWidth) &&
    isOptionalFiniteNumber(value.minHeight)
  );
}

function isStyleLength(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case "auto":
      return Object.keys(value).every((key) => key === "kind");
    case "cells":
      return (
        Object.keys(value).every((key) => key === "kind" || key === "value") &&
        isFiniteNumber(value.value)
      );
    case "percent":
      return (
        Object.keys(value).every((key) => key === "kind" || key === "basisPoints") &&
        isFiniteNumber(value.basisPoints)
      );
    case "fraction":
      return (
        Object.keys(value).every((key) => key === "kind" || key === "weight") &&
        isFiniteNumber(value.weight)
      );
    default:
      return false;
  }
}

function isStylePaint(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  const allowed = new Set(["foreground", "background", "emphasis", "border", "truncate"]);
  return (
    !Object.keys(value).some((key) => !allowed.has(key)) &&
    isOptionalString(value.foreground) &&
    isOptionalString(value.background) &&
    isOptionalString(value.border) &&
    (value.emphasis === undefined ||
      (isStringArray(value.emphasis) &&
        value.emphasis.every((item) =>
          ["bold", "dim", "inverse", "italic", "underline"].includes(item),
        ))) &&
    isOptionalBoolean(value.truncate)
  );
}

function isStyleInteraction(value: unknown): boolean {
  if (value === undefined) return true;
  if (!isRecord(value)) return false;
  const allowed = new Set(["disabled", "focusable", "pointerEvents"]);
  return (
    !Object.keys(value).some((key) => !allowed.has(key)) &&
    isOptionalBoolean(value.disabled) &&
    isOptionalBoolean(value.focusable) &&
    isOptionalEnum(value.pointerEvents, ["auto", "none"])
  );
}

function isOptionalEnum(value: unknown, values: readonly string[]): boolean {
  return value === undefined || (typeof value === "string" && values.includes(value));
}

function isStringArray(value: unknown): value is readonly string[] {
  return isUnknownArray(value) && value.every((item) => typeof item === "string");
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === "string";
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === "boolean";
}

function isOptionalFiniteNumber(value: unknown): boolean {
  return value === undefined || isFiniteNumber(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function normalizeOptionalString(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new TypeError(`${path} must be text`);
  return value;
}

function normalizeOptionalBoolean(value: unknown, path: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new TypeError(`${path} must be boolean`);
  return value;
}

function normalizeRequiredIdentity(value: unknown, path: string): UIKey {
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") {
    throw new TypeError(`${path} must be a string, number, or bigint`);
  }
  return value;
}

function looksLikeUIElement(value: Readonly<Record<string, unknown>>): boolean {
  return "kind" in value || "key" in value || "props" in value || "children" in value;
}

function withSnapshotObject<Value>(
  value: object,
  seen: WeakSet<object>,
  path: string,
  callback: () => Value,
): Value {
  if (seen.has(value)) throw new TypeError(`${path} contains a cycle`);
  seen.add(value);
  try {
    return callback();
  } finally {
    seen.delete(value);
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isBoundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}
