import { invalid, limit, unsafe } from "./custom-surface-errors.ts";
import type {
  CustomSurfaceCell,
  CustomSurfaceContent,
  CustomSurfaceLimits,
  CustomSurfaceStyle,
  CustomSurfaceRun,
  CustomSurfaceSemanticContent,
} from "./custom-surface.ts";
import { validateColorReference } from "./style-validation.ts";
import type { StyleAttribute } from "./style.ts";

const MAX_DIMENSION = 32_768;
const MAX_OWNER_LENGTH = 128;
const MAX_STYLE_ATTRIBUTES = 5;
const TEXT_ENCODER = new TextEncoder();
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;
const STYLE_ATTRIBUTE_SET = new Set<string>(STYLE_ATTRIBUTES);

interface NativeRecord {
  readonly [key: string]: unknown;
}

/**
 * Validate only the semantic descriptor before handing it to the native
 * renderer. Text measurement and visual expansion stay native.
 */
export function normalizeCustomSurfaceContent(
  content: CustomSurfaceContent,
  limits: Required<CustomSurfaceLimits>,
): CustomSurfaceSemanticContent {
  const source = nativeRecord(content, "custom surface content");
  const cells = readNativeArray(
    nativeProperty(source, "cells"),
    "custom surface cells",
    limits.maxCells,
  );
  const runs = readNativeArray(
    nativeProperty(source, "runs"),
    "custom surface runs",
    limits.maxRuns,
  );
  if (cells.length > limits.maxCells) limit("custom surface cell count", cells.length);
  if (runs.length > limits.maxRuns) limit("custom surface run count", runs.length);
  let textUnits = 0;
  let textBytes = 0;
  const normalizedCells: CustomSurfaceCell[] = [];
  const normalizedRuns: CustomSurfaceRun[] = [];
  for (const entryValue of cells) {
    const normalized = normalizeSemanticCell(entryValue);
    textUnits += normalized.text.length;
    textBytes += TEXT_ENCODER.encode(normalized.text).byteLength;
    if (textUnits > limits.maxTextUnits) limit("custom surface text units", textUnits);
    if (textBytes > limits.maxTextBytes) limit("custom surface text bytes", textBytes);
    normalizedCells.push(normalized);
  }
  for (const entryValue of runs) {
    const normalized = normalizeSemanticRun(entryValue);
    textUnits += normalized.text.length;
    textBytes += TEXT_ENCODER.encode(normalized.text).byteLength;
    if (textUnits > limits.maxTextUnits) limit("custom surface text units", textUnits);
    if (textBytes > limits.maxTextBytes) limit("custom surface text bytes", textBytes);
    normalizedRuns.push(normalized);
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
  if (foreground !== undefined) validateColorReference(foreground, "custom surface foreground");
  if (background !== undefined) validateColorReference(background, "custom surface background");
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
  const values = readNativeArray(value, "style attributes", MAX_STYLE_ATTRIBUTES);
  const attributes: StyleAttribute[] = [];
  for (const attribute of values) {
    if (!isStyleAttribute(attribute)) {
      invalid("bold, dim, inverse, italic, or underline style attributes", typeof attribute);
    }
    if (attributes.includes(attribute)) invalid("unique style attributes", attribute);
    attributes.push(attribute);
  }
  return attributes;
}

function normalizeSemanticOwner(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length < 1 || value.length > MAX_OWNER_LENGTH) {
    invalid(`a bounded ${label}`, typeof value);
  }
  if (!IDENTIFIER_PATTERN.test(value)) invalid(`a safe ${label}`, value);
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

function readNativeArray(value: unknown, label: string, maximum: number): readonly unknown[] {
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
  if (descriptor.value > maximum) limit(label, descriptor.value);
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
    Math.abs(value) > MAX_DIMENSION
  ) {
    unsafe(label, typeof value === "number" ? value : Number.NaN);
  }
  return value;
}

function isStyleAttribute(value: unknown): value is StyleAttribute {
  return typeof value === "string" && STYLE_ATTRIBUTE_SET.has(value);
}
