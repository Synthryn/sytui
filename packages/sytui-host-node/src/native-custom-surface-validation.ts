import type { NativeCustomSurfaceRenderRequest } from "./native-custom-surface-private.ts";

const MAX_CUSTOM_SURFACE_DIMENSION = 32_768;
const MAX_CUSTOM_SURFACE_CELLS = 65_536;
const MAX_CUSTOM_SURFACE_RUNS = 4_096;
const MAX_CUSTOM_SURFACE_OUTPUT_SPANS = 65_536;
const MAX_CUSTOM_SURFACE_TEXT_BYTES = 4_194_304;
const MAX_CUSTOM_SURFACE_TEXT_UNITS = 1_000_000;
const MAX_CUSTOM_SURFACE_OWNER_LENGTH = 128;
const MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES = 5;
const CUSTOM_SURFACE_PROFILES = new Set([
  "sytui-unicode-17-narrow-v1",
  "sytui-unicode-17-cjk-wide-v1",
]);
const CUSTOM_SURFACE_OWNER = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const CUSTOM_SURFACE_STYLE_ATTRIBUTES = new Set(["bold", "dim", "inverse", "italic", "underline"]);
const TEXT_ENCODER = new TextEncoder();

interface NativeCustomSurfaceRecord {
  readonly [key: string]: unknown;
}

interface TextBudget {
  textBytes: number;
  textUnits: number;
}

function nativeDataProperty(
  value: Readonly<Record<string, unknown>>,
  key: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) {
    throw invalidArtifact(
      `the artifact returned an accessor custom surface field (${key})`,
      artifactPath,
    );
  }
  return descriptor.value;
}

function isPlainRecord(value: unknown): value is NativeCustomSurfaceRecord {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Reflect.getPrototypeOf(value) === Object.prototype || Reflect.getPrototypeOf(value) === null)
  );
}

function nativeRecord(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): NativeCustomSurfaceRecord {
  if (!isPlainRecord(value))
    throw invalidArtifact(`the ${label} was not a plain object`, artifactPath);
  return value;
}

export function validateNativeCustomSurfaceRequest(
  request: NativeCustomSurfaceRenderRequest,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  const source = nativeRecord(
    request,
    "native custom surface request",
    artifactPath,
    invalidArtifact,
  );
  const columns = requiredSafeNumber(
    nativeDataProperty(source, "columns", artifactPath, invalidArtifact),
    "custom surface columns",
    artifactPath,
    invalidArtifact,
    true,
  );
  const rows = requiredSafeNumber(
    nativeDataProperty(source, "rows", artifactPath, invalidArtifact),
    "custom surface rows",
    artifactPath,
    invalidArtifact,
    true,
  );
  if (columns > MAX_CUSTOM_SURFACE_DIMENSION || rows > MAX_CUSTOM_SURFACE_DIMENSION) {
    throw invalidArtifact(
      "the custom surface viewport exceeds the native dimension bound",
      artifactPath,
    );
  }
  const clip = nativeRecord(
    nativeDataProperty(source, "clip", artifactPath, invalidArtifact),
    "custom surface clip",
    artifactPath,
    invalidArtifact,
  );
  const clipColumn = requiredCoordinate(
    nativeDataProperty(clip, "column", artifactPath, invalidArtifact),
    "custom surface clip column",
    artifactPath,
    invalidArtifact,
  );
  const clipRow = requiredCoordinate(
    nativeDataProperty(clip, "row", artifactPath, invalidArtifact),
    "custom surface clip row",
    artifactPath,
    invalidArtifact,
  );
  const clipWidth = requiredExtent(
    nativeDataProperty(clip, "width", artifactPath, invalidArtifact),
    "custom surface clip width",
    artifactPath,
    invalidArtifact,
  );
  const clipHeight = requiredExtent(
    nativeDataProperty(clip, "height", artifactPath, invalidArtifact),
    "custom surface clip height",
    artifactPath,
    invalidArtifact,
  );
  if (
    clipColumn < 0 ||
    clipRow < 0 ||
    clipColumn + clipWidth > columns ||
    clipRow + clipHeight > rows
  ) {
    throw invalidArtifact("the custom surface clip must remain inside the viewport", artifactPath);
  }
  const origin = nativeRecord(
    nativeDataProperty(source, "origin", artifactPath, invalidArtifact),
    "custom surface origin",
    artifactPath,
    invalidArtifact,
  );
  requiredCoordinate(
    nativeDataProperty(origin, "column", artifactPath, invalidArtifact),
    "custom surface origin column",
    artifactPath,
    invalidArtifact,
  );
  requiredCoordinate(
    nativeDataProperty(origin, "row", artifactPath, invalidArtifact),
    "custom surface origin row",
    artifactPath,
    invalidArtifact,
  );
  const profile = nativeDataProperty(source, "profile", artifactPath, invalidArtifact);
  if (typeof profile !== "string" || !CUSTOM_SURFACE_PROFILES.has(profile)) {
    throw invalidArtifact("the custom surface profile is unsupported", artifactPath);
  }
  validateNativeCustomSurfaceRequestContent(source, artifactPath, invalidArtifact);
}

function validateNativeCustomSurfaceRequestContent(
  source: NativeCustomSurfaceRecord,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  const limits = nativeRecord(
    nativeDataProperty(source, "limits", artifactPath, invalidArtifact),
    "custom surface limits",
    artifactPath,
    invalidArtifact,
  );
  const maxCells = boundedLimit(
    nativeDataProperty(limits, "maxCells", artifactPath, invalidArtifact),
    MAX_CUSTOM_SURFACE_CELLS,
    "custom surface cell limit",
    artifactPath,
    invalidArtifact,
  );
  const maxRuns = boundedLimit(
    nativeDataProperty(limits, "maxRuns", artifactPath, invalidArtifact),
    MAX_CUSTOM_SURFACE_RUNS,
    "custom surface run limit",
    artifactPath,
    invalidArtifact,
  );
  const maxOutputSpans = boundedLimit(
    nativeDataProperty(limits, "maxOutputSpans", artifactPath, invalidArtifact),
    MAX_CUSTOM_SURFACE_OUTPUT_SPANS,
    "custom surface output span limit",
    artifactPath,
    invalidArtifact,
  );
  const maxTextBytes = boundedLimit(
    nativeDataProperty(limits, "maxTextBytes", artifactPath, invalidArtifact),
    MAX_CUSTOM_SURFACE_TEXT_BYTES,
    "custom surface text byte limit",
    artifactPath,
    invalidArtifact,
  );
  const maxTextUnits = boundedLimit(
    nativeDataProperty(limits, "maxTextUnits", artifactPath, invalidArtifact),
    MAX_CUSTOM_SURFACE_TEXT_UNITS,
    "custom surface text unit limit",
    artifactPath,
    invalidArtifact,
  );
  const cells = nativeArray(
    nativeDataProperty(source, "cells", artifactPath, invalidArtifact),
    "custom surface cells",
    maxCells,
    artifactPath,
    invalidArtifact,
  );
  const runs = nativeArray(
    nativeDataProperty(source, "runs", artifactPath, invalidArtifact),
    "custom surface runs",
    maxRuns,
    artifactPath,
    invalidArtifact,
  );
  if (cells.length + runs.length > maxOutputSpans) {
    throw invalidArtifact("custom surface semantic spans exceed the output limit", artifactPath);
  }
  const budget: TextBudget = { textBytes: 0, textUnits: 0 };
  validateNativeInputEntries(
    cells,
    false,
    maxTextUnits,
    maxTextBytes,
    budget,
    artifactPath,
    invalidArtifact,
  );
  validateNativeInputEntries(
    runs,
    true,
    maxTextUnits,
    maxTextBytes,
    budget,
    artifactPath,
    invalidArtifact,
  );
}

function validateNativeInputEntries(
  values: readonly unknown[],
  isRun: boolean,
  maxTextUnits: number,
  maxTextBytes: number,
  budget: TextBudget,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  for (const entryValue of values) {
    const entry = nativeRecord(
      entryValue,
      "custom surface semantic entry",
      artifactPath,
      invalidArtifact,
    );
    validateNativeInputEntry(entry, isRun, artifactPath, invalidArtifact, (units, bytes) => {
      budget.textUnits += units;
      budget.textBytes += bytes;
    });
    if (budget.textUnits > maxTextUnits || budget.textBytes > maxTextBytes) {
      throw invalidArtifact(
        "custom surface semantic text exceeds its resource limit",
        artifactPath,
      );
    }
  }
}

export function validateNativeCustomSurfaceOutput(
  value: Readonly<Record<string, unknown>>,
  request: NativeCustomSurfaceRenderRequest,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  const source = nativeRecord(value, "native custom surface output", artifactPath, invalidArtifact);
  const limits = request.limits;
  const cells = nativeArray(
    nativeDataProperty(source, "cells", artifactPath, invalidArtifact),
    "native custom surface cells",
    limits.maxCells,
    artifactPath,
    invalidArtifact,
  );
  const runs = nativeArray(
    nativeDataProperty(source, "runs", artifactPath, invalidArtifact),
    "native custom surface runs",
    limits.maxRuns,
    artifactPath,
    invalidArtifact,
  );
  if (cells.length + runs.length > limits.maxOutputSpans) {
    throw invalidArtifact(
      "native custom surface output spans exceed the resource limit",
      artifactPath,
    );
  }
  validateNativeOutputEntries(cells, runs, request, artifactPath, invalidArtifact);
  const clipped = nativeDataProperty(source, "clipped", artifactPath, invalidArtifact);
  if (typeof clipped !== "boolean") {
    throw invalidArtifact("native custom surface clipped must be boolean", artifactPath);
  }
  const malformed = nativeDataAlias(
    source,
    "malformedTextClusters",
    "malformed_text_clusters",
    artifactPath,
    invalidArtifact,
  );
  if (
    typeof malformed !== "number" ||
    !Number.isSafeInteger(malformed) ||
    malformed < 0 ||
    malformed > limits.maxTextUnits
  ) {
    throw invalidArtifact(
      "native custom surface malformed text count is out of range",
      artifactPath,
    );
  }
  const profile = nativeDataProperty(source, "profile", artifactPath, invalidArtifact);
  const columns = nativeDataProperty(source, "columns", artifactPath, invalidArtifact);
  const rows = nativeDataProperty(source, "rows", artifactPath, invalidArtifact);
  if (profile !== request.profile || columns !== request.columns || rows !== request.rows) {
    throw invalidArtifact("native custom surface output does not match its request", artifactPath);
  }
  const frameHash = nativeDataAlias(
    source,
    "frameHash",
    "frame_hash",
    artifactPath,
    invalidArtifact,
  );
  if (typeof frameHash !== "string" || !/^(0|[1-9][0-9]*)$/u.test(frameHash)) {
    throw invalidArtifact("native custom surface frame hash is not canonical", artifactPath);
  }
  try {
    if (BigInt(frameHash) > (1n << 64n) - 1n) {
      throw invalidArtifact("native custom surface frame hash is out of range", artifactPath);
    }
  } catch (cause: unknown) {
    if (cause instanceof Error && cause.message.includes("SYTUI_NATIVE_ARTIFACT_INVALID")) {
      throw cause;
    }
    throw invalidArtifact("native custom surface frame hash is not canonical", artifactPath);
  }
  const spans = nativeArray(
    nativeDataProperty(source, "spans", artifactPath, invalidArtifact),
    "native custom surface spans",
    limits.maxOutputSpans,
    artifactPath,
    invalidArtifact,
  );
  for (const [index, spanValue] of spans.entries()) {
    const span = nativeRecord(
      spanValue,
      `native custom surface span ${index}`,
      artifactPath,
      invalidArtifact,
    );
    requiredCoordinate(
      nativeDataProperty(span, "column", artifactPath, invalidArtifact),
      `native custom surface span ${index} column`,
      artifactPath,
      invalidArtifact,
    );
    requiredCoordinate(
      nativeDataProperty(span, "row", artifactPath, invalidArtifact),
      `native custom surface span ${index} row`,
      artifactPath,
      invalidArtifact,
    );
    requiredNonEmptyString(
      nativeDataProperty(span, "text", artifactPath, invalidArtifact),
      `native custom surface span ${index} text`,
      artifactPath,
      invalidArtifact,
    );
    requiredWidth(
      nativeDataProperty(span, "width", artifactPath, invalidArtifact),
      `native custom surface span ${index} width`,
      MAX_CUSTOM_SURFACE_DIMENSION,
      artifactPath,
      invalidArtifact,
    );
  }
}

function validateNativeOutputEntries(
  cells: readonly unknown[],
  runs: readonly unknown[],
  request: NativeCustomSurfaceRenderRequest,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  const budget: TextBudget = { textBytes: 0, textUnits: 0 };
  validateNativeOutputEntryList(cells, false, budget, artifactPath, invalidArtifact);
  validateNativeOutputEntryList(runs, true, budget, artifactPath, invalidArtifact);
  if (
    budget.textUnits > request.limits.maxTextUnits ||
    budget.textBytes > request.limits.maxTextBytes
  ) {
    throw invalidArtifact(
      "native custom surface output text exceeds the resource limit",
      artifactPath,
    );
  }
}

function validateNativeOutputEntryList(
  values: readonly unknown[],
  isRun: boolean,
  budget: TextBudget,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  for (const entryValue of values) {
    const entry = nativeRecord(
      entryValue,
      isRun ? "native custom surface run" : "native custom surface cell",
      artifactPath,
      invalidArtifact,
    );
    validateNativeOutputEntry(entry, isRun, artifactPath, invalidArtifact, (units, bytes) => {
      budget.textUnits += units;
      budget.textBytes += bytes;
    });
  }
}

function validateNativeInputEntry(
  entry: NativeCustomSurfaceRecord,
  isRun: boolean,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
  addText: (units: number, bytes: number) => void,
): void {
  requiredCoordinate(
    nativeDataProperty(entry, "column", artifactPath, invalidArtifact),
    "custom surface semantic column",
    artifactPath,
    invalidArtifact,
  );
  requiredCoordinate(
    nativeDataProperty(entry, "row", artifactPath, invalidArtifact),
    "custom surface semantic row",
    artifactPath,
    invalidArtifact,
  );
  const text = requiredString(
    nativeDataProperty(entry, "text", artifactPath, invalidArtifact),
    "custom surface semantic text",
    artifactPath,
    invalidArtifact,
  );
  const rawUtf16 = nativeDataProperty(entry, "textUtf16", artifactPath, invalidArtifact);
  if (rawUtf16 !== undefined) {
    const units = nativeArray(
      rawUtf16,
      "custom surface raw UTF-16 text",
      text.length,
      artifactPath,
      invalidArtifact,
    );
    if (units.length !== text.length) {
      throw invalidArtifact("custom surface raw UTF-16 text does not match text", artifactPath);
    }
    for (const [index, value] of units.entries()) {
      if (
        typeof value !== "number" ||
        !Number.isSafeInteger(value) ||
        value < 0 ||
        value > 0xffff
      ) {
        throw invalidArtifact("custom surface raw UTF-16 text is malformed", artifactPath);
      }
      const unit = value;
      if (unit !== text.charCodeAt(index)) {
        throw invalidArtifact("custom surface raw UTF-16 text does not match text", artifactPath);
      }
    }
  }
  addText(text.length, TEXT_ENCODER.encode(text).byteLength);
  if (isRun) {
    const wrap = nativeDataProperty(entry, "wrap", artifactPath, invalidArtifact);
    if (wrap !== undefined && typeof wrap !== "boolean") {
      throw invalidArtifact("custom surface run wrap must be boolean", artifactPath);
    }
  }
  validateNativeMetadata(entry, artifactPath, invalidArtifact);
}

function validateNativeOutputEntry(
  entry: NativeCustomSurfaceRecord,
  isRun: boolean,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
  addText: (units: number, bytes: number) => void,
): void {
  requiredCoordinate(
    nativeDataProperty(entry, "column", artifactPath, invalidArtifact),
    "native custom surface output column",
    artifactPath,
    invalidArtifact,
  );
  requiredCoordinate(
    nativeDataProperty(entry, "row", artifactPath, invalidArtifact),
    "native custom surface output row",
    artifactPath,
    invalidArtifact,
  );
  const text = requiredNonEmptyString(
    nativeDataProperty(entry, "text", artifactPath, invalidArtifact),
    "native custom surface output text",
    artifactPath,
    invalidArtifact,
  );
  requiredWidth(
    nativeDataProperty(entry, "width", artifactPath, invalidArtifact),
    "native custom surface output width",
    isRun ? MAX_CUSTOM_SURFACE_DIMENSION : 2,
    artifactPath,
    invalidArtifact,
  );
  addText(text.length, TEXT_ENCODER.encode(text).byteLength);
  validateNativeMetadata(entry, artifactPath, invalidArtifact);
}

function validateNativeMetadata(
  entry: NativeCustomSurfaceRecord,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  for (const key of ["semanticOwner", "semantic_owner", "hitOwner", "hit_owner"] as const) {
    const owner = nativeDataProperty(entry, key, artifactPath, invalidArtifact);
    if (owner !== undefined && owner !== null)
      validateOwner(owner, key, artifactPath, invalidArtifact);
  }
  const style = nativeDataProperty(entry, "style", artifactPath, invalidArtifact);
  if (style === undefined) return;
  const source = nativeRecord(style, "custom surface style", artifactPath, invalidArtifact);
  for (const key of ["foreground", "background"] as const) {
    const color = nativeDataProperty(source, key, artifactPath, invalidArtifact);
    if (color !== undefined && typeof color !== "string") {
      throw invalidArtifact(`custom surface ${key} must be a string`, artifactPath);
    }
  }
  const attributes = nativeDataProperty(source, "attributes", artifactPath, invalidArtifact);
  if (attributes === undefined) return;
  for (const attribute of nativeArray(
    attributes,
    "custom surface style attributes",
    MAX_CUSTOM_SURFACE_STYLE_ATTRIBUTES,
    artifactPath,
    invalidArtifact,
  )) {
    if (typeof attribute !== "string" || !CUSTOM_SURFACE_STYLE_ATTRIBUTES.has(attribute)) {
      throw invalidArtifact("custom surface style attributes are unsupported", artifactPath);
    }
  }
}

function validateOwner(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): void {
  if (
    typeof value !== "string" ||
    value.length < 1 ||
    value.length > MAX_CUSTOM_SURFACE_OWNER_LENGTH ||
    !CUSTOM_SURFACE_OWNER.test(value)
  ) {
    throw invalidArtifact(`custom surface ${label} is not a bounded identifier`, artifactPath);
  }
}

function nativeArray(
  value: unknown,
  label: string,
  maximum: number,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): readonly unknown[] {
  if (!Array.isArray(value)) throw invalidArtifact(`the ${label} was not an array`, artifactPath);
  const length = Object.getOwnPropertyDescriptor(value, "length");
  if (length === undefined || !("value" in length) || typeof length.value !== "number") {
    throw invalidArtifact(`the ${label} length was not data`, artifactPath);
  }
  if (!Number.isSafeInteger(length.value) || length.value < 0 || length.value > maximum) {
    throw invalidArtifact(`the ${label} length exceeds its resource limit`, artifactPath);
  }
  const entries: unknown[] = [];
  for (let index = 0; index < length.value; index += 1) {
    const entry = Object.getOwnPropertyDescriptor(value, String(index));
    if (entry === undefined || !("value" in entry)) {
      throw invalidArtifact(`the ${label} was sparse or accessor-backed`, artifactPath);
    }
    entries.push(entry.value);
  }
  return entries;
}

function requiredSafeNumber(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
  allowZero: boolean,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    (!allowZero && value < 1) ||
    (allowZero && value < 0)
  ) {
    throw invalidArtifact(`the ${label} was not a bounded integer`, artifactPath);
  }
  return value;
}

function requiredCoordinate(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    Math.abs(value) > MAX_CUSTOM_SURFACE_DIMENSION
  ) {
    throw invalidArtifact(`the ${label} was not a bounded coordinate`, artifactPath);
  }
  return value;
}

function requiredExtent(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_CUSTOM_SURFACE_DIMENSION
  ) {
    throw invalidArtifact(`the ${label} was not a bounded extent`, artifactPath);
  }
  return value;
}

function requiredWidth(
  value: unknown,
  label: string,
  maximum: number,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw invalidArtifact(`the ${label} was not a bounded width`, artifactPath);
  }
  return value;
}

function requiredString(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): string {
  if (typeof value !== "string")
    throw invalidArtifact(`the ${label} was not a string`, artifactPath);
  return value;
}

function requiredNonEmptyString(
  value: unknown,
  label: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): string {
  const text = requiredString(value, label, artifactPath, invalidArtifact);
  if (text.length === 0) throw invalidArtifact(`the ${label} was empty`, artifactPath);
  return text;
}

function boundedLimit(
  value: unknown,
  maximum: number,
  label: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): number {
  const result = requiredSafeNumber(value, label, artifactPath, invalidArtifact, true);
  if (result < 1 || result > maximum)
    throw invalidArtifact(`the ${label} was out of range`, artifactPath);
  return result;
}

function nativeDataAlias(
  record: NativeCustomSurfaceRecord,
  preferred: string,
  alternate: string,
  artifactPath: string,
  invalidArtifact: (message: string, artifactPath: string) => Error,
): unknown {
  const value = nativeDataProperty(record, preferred, artifactPath, invalidArtifact);
  return value === undefined
    ? nativeDataProperty(record, alternate, artifactPath, invalidArtifact)
    : value;
}
