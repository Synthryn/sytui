import {
  cx,
  type UIChild,
  type UIElement,
  type UIKey,
  type UIPropValue,
  type UIStyle,
} from "@sytui/jsx";

import {
  MAX_DATA_GRID_QUERY_ROWS,
  MAX_DATA_GRID_SOURCE_ROWS,
  type DataGridQueryRequest,
  type DataGridQueryResult,
} from "./data-grid-source.ts";
import {
  isDataGridArray,
  readBoundedDataGridArrayLength,
  readBoundedDataGridProperties,
  readDataGridArrayElement,
  readDataGridProperty,
  type DataGridPropertyEntry,
} from "./data-grid-boundary.ts";
import { normalizeDataGridIdentity, normalizeDataGridIdentifier } from "./data-grid-identity.ts";
import type {
  DataGridCell,
  DataGridCellMap,
  DataGridCellValue,
  DataGridRichCell,
  DataGridRow,
} from "./data-grid-types.ts";

const MAX_DATA_GRID_QUERY_COLUMNS = 256;
const MAX_DATA_GRID_CHILDREN = 65_536;
const MAX_DATA_GRID_VALUE_DEPTH = 32;
const MAX_DATA_GRID_PROPS = 256;
const MAX_DATA_GRID_RESULT_PROPERTIES = 16;
const MAX_DATA_GRID_ROW_PROPERTIES = 16;

export function normalizeDataGridResult(
  value: unknown,
  request: DataGridQueryRequest,
): DataGridQueryResult {
  try {
    const requestWindow = normalizeRequestWindow(request);
    if (!isRecord(value)) {
      throw new TypeError("DataGrid query must return a bounded result");
    }
    const properties = readBoundedDataGridProperties(
      value,
      "DataGrid query result",
      MAX_DATA_GRID_RESULT_PROPERTIES,
    );
    const totalCount = readDataGridProperty(properties, "totalCount");
    if (!isBoundedInteger(totalCount, 0, MAX_DATA_GRID_SOURCE_ROWS)) {
      throw new RangeError("DataGrid query totalCount is out of bounds");
    }
    const sourceRows = readDataGridProperty(properties, "rows");
    if (!isDataGridArray(sourceRows)) {
      throw new TypeError("DataGrid query result rows must be an array");
    }
    const rowCount = readBoundedDataGridArrayLength(sourceRows, "rows", MAX_DATA_GRID_SOURCE_ROWS);
    const seen = new WeakSet<object>();
    const rows = withSnapshotObject(sourceRows, seen, "rows", () => {
      const count = Math.min(requestWindow.limit, totalCount, rowCount);
      const normalized: DataGridRow[] = [];
      for (let index = 0; index < count; index += 1) {
        normalized.push(
          normalizeRow(
            readDataGridArrayElement(sourceRows, index, "rows"),
            `rows[${String(index)}]`,
            seen,
          ),
        );
      }
      return Object.freeze(normalized);
    });
    const maxStart = Math.max(
      0,
      totalCount - (rows.length === 0 ? requestWindow.limit : rows.length),
    );
    const sourceStart = readDataGridProperty(properties, "start");
    const start = isBoundedInteger(sourceStart, 0, MAX_DATA_GRID_SOURCE_ROWS)
      ? Math.min(maxStart, sourceStart)
      : Math.min(maxStart, requestWindow.offset);
    const end = start + rows.length;
    const activeIndex = readDataGridProperty(properties, "activeIndex");
    const boundedActiveIndex =
      isBoundedInteger(activeIndex, start, Math.max(start, end - 1)) && activeIndex < end
        ? activeIndex
        : undefined;
    const truncated = readDataGridProperty(properties, "truncated") === true;
    return Object.freeze({
      totalCount,
      start,
      rows,
      ...(boundedActiveIndex === undefined ? {} : { activeIndex: boundedActiveIndex }),
      ...(truncated ? { truncated: true as const } : {}),
    });
  } catch (cause: unknown) {
    throw normalizeBoundaryFailure(cause);
  }
}

interface DataGridRequestWindow {
  readonly limit: number;
  readonly offset: number;
}

function normalizeRequestWindow(request: DataGridQueryRequest): DataGridRequestWindow {
  if (!isRecord(request)) throw new TypeError("DataGrid query request must be a record");
  const properties = readBoundedDataGridProperties(request, "DataGrid query request", 16);
  return {
    limit: boundedRequestLimit(readDataGridProperty(properties, "limit")),
    offset: boundedRequestOffset(readDataGridProperty(properties, "offset")),
  };
}

function boundedRequestLimit(value: unknown): number {
  if (isBoundedInteger(value, 1, MAX_DATA_GRID_QUERY_ROWS)) return value;
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(1, Math.min(MAX_DATA_GRID_QUERY_ROWS, Math.trunc(value)));
  }
  return MAX_DATA_GRID_QUERY_ROWS;
}

function boundedRequestOffset(value: unknown): number {
  return isBoundedInteger(value, 0, MAX_DATA_GRID_SOURCE_ROWS) ? value : 0;
}

function normalizeRow(value: unknown, path: string, seen: WeakSet<object>): DataGridRow {
  if (!isRecord(value)) throw new TypeError(`${path} must be a DataGrid row`);
  return withSnapshotObject(value, seen, path, () => {
    const properties = readBoundedDataGridProperties(value, path, MAX_DATA_GRID_ROW_PROPERTIES);
    const id = normalizeRequiredIdentity(readDataGridProperty(properties, "id"), `${path}.id`);
    const cells = normalizeCells(readDataGridProperty(properties, "cells"), `${path}.cells`, seen);
    const label = normalizeOptionalString(
      readDataGridProperty(properties, "label"),
      `${path}.label`,
    );
    const disabled = normalizeOptionalBoolean(
      readDataGridProperty(properties, "disabled"),
      `${path}.disabled`,
    );
    const selected = normalizeOptionalBoolean(
      readDataGridProperty(properties, "selected"),
      `${path}.selected`,
    );
    const active = normalizeOptionalBoolean(
      readDataGridProperty(properties, "active"),
      `${path}.active`,
    );
    const commandId = normalizeDataGridIdentifier(
      readDataGridProperty(properties, "commandId"),
      `${path}.commandId`,
    );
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
    const length = readBoundedDataGridArrayLength(value, path, MAX_DATA_GRID_QUERY_COLUMNS);
    return withSnapshotObject(value, seen, path, () => {
      const cells: DataGridCell[] = [];
      for (let index = 0; index < length; index += 1) {
        cells.push(
          normalizeCell(
            readDataGridArrayElement(value, index, path),
            `${path}[${String(index)}]`,
            seen,
          ),
        );
      }
      return Object.freeze(cells);
    });
  }
  if (!isRecord(value)) throw new TypeError(`${path} must be a cell array or map`);
  return withSnapshotObject(value, seen, path, () => {
    const properties = readBoundedDataGridProperties(value, path, MAX_DATA_GRID_QUERY_COLUMNS);
    const entries: Array<[string, DataGridCell]> = [];
    for (const [key, cell] of properties) {
      entries.push([key, normalizeCell(cell, `${path}.${key}`, seen)]);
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
  const properties = readBoundedDataGridProperties(value, path, MAX_DATA_GRID_PROPS);
  return looksLikeUIElement(properties)
    ? normalizeElement(value, properties, path, seen, 0)
    : normalizeRichCell(value, properties, path, seen);
}

function normalizeRichCell(
  value: Readonly<Record<string, unknown>>,
  properties: readonly DataGridPropertyEntry[],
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
    if (properties.some(([key]) => !allowed.has(key))) {
      throw new TypeError(`${path} contains unknown fields`);
    }
    const content = readDataGridProperty(properties, "content");
    const text = normalizeOptionalString(readDataGridProperty(properties, "text"), `${path}.text`);
    const cellValue = normalizeCellValue(
      readDataGridProperty(properties, "value"),
      `${path}.value`,
    );
    const sortValue = normalizeCellValue(
      readDataGridProperty(properties, "sortValue"),
      `${path}.sortValue`,
    );
    const label = normalizeOptionalString(
      readDataGridProperty(properties, "label"),
      `${path}.label`,
    );
    const className = normalizeClassName(
      readDataGridProperty(properties, "className"),
      `${path}.className`,
    );
    const tone = normalizeTone(readDataGridProperty(properties, "tone"), `${path}.tone`);
    const style = normalizeStyle(readDataGridProperty(properties, "style"), `${path}.style`, seen);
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
  if (isRecord(value)) {
    const properties = readBoundedDataGridProperties(value, path, MAX_DATA_GRID_PROPS);
    if (looksLikeUIElement(properties)) {
      return normalizeElement(value, properties, path, seen, depth + 1);
    }
  }
  throw new TypeError(`${path} must be a UI child`);
}

function normalizeChildArray(
  value: readonly unknown[],
  path: string,
  seen: WeakSet<object>,
  depth: number,
): UIChild {
  const length = readBoundedDataGridArrayLength(value, path, MAX_DATA_GRID_CHILDREN);
  return withSnapshotObject(value, seen, path, () => {
    const children: UIChild[] = [];
    for (let index = 0; index < length; index += 1) {
      children.push(
        normalizeChild(
          readDataGridArrayElement(value, index, path),
          `${path}[${String(index)}]`,
          seen,
          depth,
        ),
      );
    }
    return Object.freeze(children);
  });
}

function normalizeElement(
  value: Readonly<Record<string, unknown>>,
  properties: readonly DataGridPropertyEntry[],
  path: string,
  seen: WeakSet<object>,
  depth: number,
): UIElement {
  if (depth >= MAX_DATA_GRID_VALUE_DEPTH) throw new RangeError(`${path} exceeds element depth`);
  return withSnapshotObject(value, seen, path, () => {
    const kind = normalizeElementKind(readDataGridProperty(properties, "kind"), `${path}.kind`);
    const key = readDataGridProperty(properties, "key");
    if (typeof key !== "string" && key !== null) {
      throw new TypeError(`${path}.key must be text or null`);
    }
    const rawProps = readDataGridProperty(properties, "props");
    if (!isRecord(rawProps)) throw new TypeError(`${path}.props must be a record`);
    const rawChildren = readDataGridProperty(properties, "children");
    const childrenLength = readBoundedDataGridArrayLength(
      rawChildren,
      `${path}.children`,
      MAX_DATA_GRID_CHILDREN,
    );
    const props = normalizeProps(rawProps, `${path}.props`, seen, depth + 1);
    const children: UIElement[] = [];
    for (let index = 0; index < childrenLength; index += 1) {
      const child = readDataGridArrayElement(rawChildren, index, `${path}.children`);
      if (!isRecord(child)) throw new TypeError(`${path}.children must contain elements`);
      const childProperties = readBoundedDataGridProperties(
        child,
        `${path}.children[${String(index)}]`,
        MAX_DATA_GRID_PROPS,
      );
      children.push(
        normalizeElement(
          child,
          childProperties,
          `${path}.children[${String(index)}]`,
          seen,
          depth + 1,
        ),
      );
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
    const properties = readBoundedDataGridProperties(value, path, MAX_DATA_GRID_PROPS);
    const entries: Array<[string, UIPropValue]> = [];
    for (const [key, property] of properties) {
      entries.push([key, normalizePropValue(property, `${path}.${key}`, seen, depth)]);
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
    const length = readBoundedDataGridArrayLength(value, path, MAX_DATA_GRID_CHILDREN);
    return withSnapshotObject(value, seen, path, () =>
      Object.freeze(
        Array.from({ length }, (_, index) =>
          normalizePropValue(
            readDataGridArrayElement(value, index, path),
            `${path}[${String(index)}]`,
            seen,
            depth + 1,
          ),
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
    const properties = readBoundedDataGridProperties(value, path, MAX_DATA_GRID_PROPS);
    const entries: Array<[string, unknown]> = [];
    for (const [key, property] of properties) {
      entries.push([key, snapshotValue(property, `${path}.${key}`, seen, depth + 1)]);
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
    const length = readBoundedDataGridArrayLength(value, path, MAX_DATA_GRID_CHILDREN);
    return withSnapshotObject(value, seen, path, () =>
      Object.freeze(
        Array.from({ length }, (_, index) =>
          snapshotValue(
            readDataGridArrayElement(value, index, path),
            `${path}[${String(index)}]`,
            seen,
            depth + 1,
          ),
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
  if (!hasOnlyAllowedProperties(value, allowed)) return false;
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
    hasOnlyAllowedProperties(value, allowed) &&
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
    hasOnlyAllowedProperties(value, allowed) &&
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
      return hasOnlyAllowedProperties(value, new Set(["kind"]));
    case "cells":
      return (
        hasOnlyAllowedProperties(value, new Set(["kind", "value"])) && isFiniteNumber(value.value)
      );
    case "percent":
      return (
        hasOnlyAllowedProperties(value, new Set(["kind", "basisPoints"])) &&
        isFiniteNumber(value.basisPoints)
      );
    case "fraction":
      return (
        hasOnlyAllowedProperties(value, new Set(["kind", "weight"])) && isFiniteNumber(value.weight)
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
    hasOnlyAllowedProperties(value, allowed) &&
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
    hasOnlyAllowedProperties(value, allowed) &&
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
  const normalized = normalizeDataGridIdentity(value, path, true);
  if (normalized === undefined) {
    throw new TypeError(`${path} must be a string, number, or bigint`);
  }
  return normalized;
}

function looksLikeUIElement(properties: readonly DataGridPropertyEntry[]): boolean {
  return properties.some(
    ([key]) => key === "kind" || key === "key" || key === "props" || key === "children",
  );
}

function hasOnlyAllowedProperties(
  value: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>,
): boolean {
  return readBoundedDataGridProperties(value, "DataGrid style", MAX_DATA_GRID_PROPS).every(
    ([key]) => allowed.has(key),
  );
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
  return isDataGridArray(value);
}

function isBoundedInteger(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === "number" && Number.isSafeInteger(value) && value >= minimum && value <= maximum
  );
}

function normalizeBoundaryFailure(cause: unknown): TypeError | RangeError {
  if (cause instanceof TypeError || cause instanceof RangeError) return cause;
  return new TypeError("DataGrid query result contains unreadable data");
}
