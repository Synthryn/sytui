import { invalid, unsafe } from "./custom-surface-errors.ts";
import type {
  CustomSurfaceCell,
  CustomSurfaceContent,
  CustomSurfaceStyle,
  CustomSurfaceRun,
  CustomSurfaceSemanticContent,
} from "./custom-surface.ts";
import type { StyleAttribute } from "./style.ts";

interface NativeRecord {
  readonly [key: string]: unknown;
}

const I32_MIN = -2_147_483_648;
const I32_MAX = 2_147_483_647;

/**
 * Validate only the semantic descriptor before handing it to the native
 * renderer. Text measurement and visual expansion stay native.
 */
export function normalizeCustomSurfaceContent(
  content: CustomSurfaceContent,
): CustomSurfaceSemanticContent {
  const source = nativeRecord(content, "custom surface content");
  const cells = readNativeArray(nativeProperty(source, "cells"), "custom surface cells");
  const runs = readNativeArray(nativeProperty(source, "runs"), "custom surface runs");
  const normalizedCells: CustomSurfaceCell[] = [];
  const normalizedRuns: CustomSurfaceRun[] = [];
  for (const entryValue of cells) {
    normalizedCells.push(normalizeSemanticCell(entryValue));
  }
  for (const entryValue of runs) {
    normalizedRuns.push(normalizeSemanticRun(entryValue));
  }
  return Object.freeze({
    cells: Object.freeze(normalizedCells),
    runs: Object.freeze(normalizedRuns),
  });
}

function normalizeSemanticCell(value: unknown): CustomSurfaceCell {
  const cell = nativeRecord(value, "custom surface cell");
  const column = nativeCoordinate(nativeProperty(cell, "column"), "custom surface cell column");
  const row = nativeCoordinate(nativeProperty(cell, "row"), "custom surface cell row");
  const text = semanticString(nativeProperty(cell, "text"), "custom surface cell text");
  const style = normalizeSemanticStyle(nativeProperty(cell, "style"));
  const semanticOwner = normalizeSemanticOwner(
    nativeProperty(cell, "semanticOwner"),
    "cell semantic owner",
  );
  const hitOwner = normalizeSemanticHitOwner(nativeProperty(cell, "hitOwner"));
  return Object.freeze({
    column,
    ...(hitOwner === undefined ? {} : { hitOwner }),
    row,
    ...(semanticOwner === undefined ? {} : { semanticOwner }),
    ...(style === undefined ? {} : { style }),
    text,
  });
}

function normalizeSemanticRun(value: unknown): CustomSurfaceRun {
  const run = nativeRecord(value, "custom surface run");
  const column = nativeCoordinate(nativeProperty(run, "column"), "custom surface run column");
  const row = nativeCoordinate(nativeProperty(run, "row"), "custom surface run row");
  const text = semanticString(nativeProperty(run, "text"), "custom surface run text");
  const wrap = nativeProperty(run, "wrap");
  if (wrap !== undefined && typeof wrap !== "boolean") {
    invalid("a boolean custom surface run wrap flag", typeof wrap);
  }
  const style = normalizeSemanticStyle(nativeProperty(run, "style"));
  const semanticOwner = normalizeSemanticOwner(
    nativeProperty(run, "semanticOwner"),
    "run semantic owner",
  );
  const hitOwner = normalizeSemanticHitOwner(nativeProperty(run, "hitOwner"));
  return Object.freeze({
    column,
    ...(hitOwner === undefined ? {} : { hitOwner }),
    row,
    ...(semanticOwner === undefined ? {} : { semanticOwner }),
    ...(style === undefined ? {} : { style }),
    text,
    ...(wrap === undefined ? {} : { wrap }),
  });
}

function semanticString(value: unknown, label: string): string {
  if (typeof value !== "string") invalid(`a string ${label}`, typeof value);
  return value;
}

function normalizeSemanticStyle(value: unknown): CustomSurfaceStyle | undefined {
  if (value === undefined) return undefined;
  const style = nativeRecord(value, "custom surface style");
  const foreground = nativeProperty(style, "foreground");
  const background = nativeProperty(style, "background");
  if (foreground !== undefined && typeof foreground !== "string") {
    invalid("a string style foreground", typeof foreground);
  }
  if (background !== undefined && typeof background !== "string") {
    invalid("a string style background", typeof background);
  }
  const attributesValue = nativeProperty(style, "attributes");
  const attributes =
    attributesValue === undefined ? undefined : normalizeSemanticAttributes(attributesValue);
  return Object.freeze({
    ...(attributes === undefined ? {} : { attributes: Object.freeze(attributes) }),
    ...(background === undefined ? {} : { background }),
    ...(foreground === undefined ? {} : { foreground }),
  });
}

function normalizeSemanticAttributes(value: unknown): StyleAttribute[] {
  const values = readNativeArray(value, "style attributes");
  const attributes: StyleAttribute[] = [];
  for (const attribute of values) {
    if (!isStyleAttributeString(attribute)) invalid("string style attributes", typeof attribute);
    attributes.push(attribute);
  }
  return attributes;
}

function normalizeSemanticOwner(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") invalid(`a string ${label}`, typeof value);
  return value;
}

function normalizeSemanticHitOwner(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return value;
  return normalizeSemanticOwner(value, "hit owner");
}

function isNativeRecord(value: unknown): value is NativeRecord {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Reflect.getPrototypeOf(value) === Object.prototype || Reflect.getPrototypeOf(value) === null)
  );
}

function nativeRecord(value: unknown, label: string): NativeRecord {
  if (!isNativeRecord(value)) {
    invalid(`a plain object for ${label}`, value === null ? "null" : typeof value);
  }
  return value;
}

function nativeProperty(record: NativeRecord, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor))
    invalid(`a data property for native custom surface ${key}`, "accessor");
  return descriptor.value;
}

function readNativeArray(value: unknown, label: string): readonly unknown[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) invalid(`an array for ${label}`, typeof value);
  const descriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    typeof descriptor.value !== "number"
  ) {
    invalid(`a data length for ${label}`, "accessor");
  }
  if (!Number.isSafeInteger(descriptor.value) || descriptor.value < 0) {
    unsafe(`${label} length`, descriptor.value);
  }
  const entries: unknown[] = [];
  for (let index = 0; index < descriptor.value; index += 1) {
    const entry = Object.getOwnPropertyDescriptor(value, String(index));
    if (entry === undefined || !("value" in entry)) {
      invalid(`dense ${label}`, `missing or accessor entry ${index}`);
    }
    entries.push(entry.value);
  }
  return entries;
}

function nativeCoordinate(value: unknown, label: string): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < I32_MIN ||
    value > I32_MAX
  ) {
    unsafe(label, typeof value === "number" ? value : Number.NaN);
  }
  return value;
}

function isStyleAttributeString(value: unknown): value is StyleAttribute {
  return typeof value === "string";
}
