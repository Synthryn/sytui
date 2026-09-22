import {
  cx,
  type UIChild,
  type UIElement,
  type UIKey,
  type UIPropValue,
  type UIStyle,
} from "@sytui/jsx";

import {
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
import {
  MAX_DATA_GRID_CHILDREN,
  MAX_DATA_GRID_PROPS,
  MAX_DATA_GRID_QUERY_COLUMNS,
  MAX_DATA_GRID_ROW_PROPERTIES,
  MAX_DATA_GRID_VALUE_DEPTH,
  isRecord,
  isUnknownArray,
  withSnapshotObject,
} from "./data-grid-resource-validation-bounds.ts";
import { isUIStyleRecord } from "./data-grid-resource-validation-schema.ts";

export function normalizeRow(value: unknown, path: string, seen: WeakSet<object>): DataGridRow {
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
