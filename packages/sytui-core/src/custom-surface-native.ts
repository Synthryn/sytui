import { brandCustomSurfaceSnapshot } from "./custom-surface-admission.ts";
import { customSurfaceFallbackText } from "./custom-surface-fallback.ts";
import { invalid, limit, unsafe } from "./custom-surface-errors.ts";
import type {
  CustomSurfaceCell,
  CustomSurfaceContent,
  CustomSurfaceLimits,
  CustomSurfaceNativeEvidence,
  CustomSurfaceNativeSpan,
  CustomSurfaceRect,
  CustomSurfaceResolvedStyle,
  CustomSurfaceStyle,
  CustomSurfaceRenderedCell,
  CustomSurfaceRenderedRun,
  CustomSurfaceRun,
  CustomSurfaceSemanticContent,
  CustomSurfaceSnapshot,
} from "./custom-surface.ts";
import { validateColorReference } from "./style-validation.ts";
import type { StyleAttribute } from "./style.ts";
import { isUnicodeProfileId, type UnicodeProfileId } from "./unicode-profile.ts";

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

interface NativeRenderOptions {
  readonly clip: CustomSurfaceRect;
  readonly columns: number;
  readonly origin: Readonly<{ readonly column: number; readonly row: number }>;
  readonly profile: UnicodeProfileId;
  readonly rows: number;
}

interface NativeInterval {
  readonly start: number;
  readonly end: number;
}

interface NativeRenderState {
  readonly occupied: Map<number, NativeInterval[]>;
  outputSpans: number;
  textBytes: number;
  textUnits: number;
}

/**
 * Validate only the semantic descriptor before handing it to the native
 * admission callback. Text measurement and visual expansion stay native.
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

export function normalizeCustomSurfaceNativeOutput(
  protocol: string,
  alt: string,
  options: NativeRenderOptions,
  native: unknown,
  limits: Required<CustomSurfaceLimits>,
): CustomSurfaceSnapshot {
  const output = nativeRecord(native, "native custom surface output");
  const evidence = normalizeNativeEvidence(nativeProperty(output, "evidence"), options, limits);
  const cellsValue = nativeProperty(output, "cells");
  const runsValue = nativeProperty(output, "runs");
  if (cellsValue === undefined) invalid("a native custom surface cell array", "missing");
  if (runsValue === undefined) invalid("a native custom surface run array", "missing");
  const cells = readNativeArray(cellsValue, "native custom surface cells", limits.maxCells);
  const runs = readNativeArray(runsValue, "native custom surface runs", limits.maxRuns);
  if (cells.length + runs.length > limits.maxOutputSpans) {
    limit("custom surface output spans", cells.length + runs.length);
  }
  const clipped = nativeProperty(output, "clipped");
  if (typeof clipped !== "boolean") {
    invalid("a native custom surface clipped flag", typeof clipped);
  }
  const malformedTextClusters = nativeProperty(output, "malformedTextClusters");
  if (
    typeof malformedTextClusters !== "number" ||
    !Number.isSafeInteger(malformedTextClusters) ||
    malformedTextClusters < 0
  ) {
    unsafe(
      "native custom surface malformed text count",
      typeof malformedTextClusters === "number" ? malformedTextClusters : Number.NaN,
    );
  }
  if (malformedTextClusters > limits.maxTextUnits) {
    limit("native custom surface malformed text count", malformedTextClusters);
  }

  const state: NativeRenderState = {
    occupied: new Map<number, NativeInterval[]>(),
    outputSpans: 0,
    textBytes: 0,
    textUnits: 0,
  };
  const normalizedCells: CustomSurfaceRenderedCell[] = [];
  const normalizedRuns: CustomSurfaceRenderedRun[] = [];
  for (const cell of cells) {
    normalizeNativeCell(cell, options, limits, state, normalizedCells);
  }
  for (const run of runs) {
    normalizeNativeRun(run, options, limits, state, normalizedRuns);
  }
  validateNativeEvidence(evidence, [...normalizedCells, ...normalizedRuns]);
  const snapshot = Object.freeze({
    accessibleText: accessibleText(
      normalizedCells,
      normalizedRuns,
      customSurfaceFallbackText(protocol, alt),
    ),
    alt,
    cells: Object.freeze(normalizedCells),
    clipped,
    clip: options.clip,
    columns: options.columns,
    fallbackReason: null,
    kind: "custom-surface",
    malformedTextClusters,
    nativeEvidence: evidence,
    origin: options.origin,
    profile: options.profile,
    protocol,
    rows: options.rows,
    runs: Object.freeze(normalizedRuns),
    status: "rendered",
  });
  return brandCustomSurfaceSnapshot(snapshot);
}

function normalizeNativeCell(
  value: unknown,
  options: Pick<NativeRenderOptions, "clip">,
  limits: Required<CustomSurfaceLimits>,
  state: NativeRenderState,
  output: CustomSurfaceRenderedCell[],
): void {
  const cell = nativeRecord(value, "native custom surface cell");
  const text = nativeString(nativeProperty(cell, "text"), "native custom surface cell text");
  const width = nativeWidth(nativeProperty(cell, "width"), "native custom surface cell width", 2);
  const column = nativeCoordinate(
    nativeProperty(cell, "column"),
    "native custom surface cell column",
  );
  const row = nativeCoordinate(nativeProperty(cell, "row"), "native custom surface cell row");
  addNativeTextBudget(state, text, limits);
  if (!isVisible(options.clip, row, column, width)) {
    invalid("native custom surface cells inside the surface clip", `${column},${row}`);
  }
  reserveNative(state, row, column, width);
  pushNativeOutput(state, limits, output.length + 1);
  output.push(
    Object.freeze({
      column,
      hitOwner: normalizeNativeHitOwner(nativeAlias(cell, "hitOwner", "hit_owner")),
      row,
      semanticOwner: normalizeNativeOwner(
        nativeAlias(cell, "semanticOwner", "semantic_owner"),
        "cell semantic owner",
      ),
      style: normalizeNativeStyle(nativeProperty(cell, "style")),
      text,
      width,
    }),
  );
}

function normalizeNativeRun(
  value: unknown,
  options: Pick<NativeRenderOptions, "clip">,
  limits: Required<CustomSurfaceLimits>,
  state: NativeRenderState,
  output: CustomSurfaceRenderedRun[],
): void {
  const run = nativeRecord(value, "native custom surface run");
  const text = nativeString(nativeProperty(run, "text"), "native custom surface run text");
  const width = nativeWidth(
    nativeProperty(run, "width"),
    "native custom surface run width",
    MAX_DIMENSION,
  );
  const column = nativeCoordinate(
    nativeProperty(run, "column"),
    "native custom surface run column",
  );
  const row = nativeCoordinate(nativeProperty(run, "row"), "native custom surface run row");
  addNativeTextBudget(state, text, limits);
  if (!isVisible(options.clip, row, column, width)) {
    invalid("native custom surface runs inside the surface clip", `${column},${row}`);
  }
  reserveNative(state, row, column, width);
  pushNativeOutput(state, limits, output.length + 1);
  output.push(
    Object.freeze({
      column,
      hitOwner: normalizeNativeHitOwner(nativeAlias(run, "hitOwner", "hit_owner")),
      row,
      semanticOwner: normalizeNativeOwner(
        nativeAlias(run, "semanticOwner", "semantic_owner"),
        "run semantic owner",
      ),
      style: normalizeNativeStyle(nativeProperty(run, "style")),
      text,
      width,
    }),
  );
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
  if (!("value" in descriptor)) {
    invalid(`a data property for native custom surface ${key}`, "accessor");
  }
  return descriptor.value;
}

function nativeAlias(record: NativeRecord, preferred: string, alternate: string): unknown {
  const preferredValue = nativeProperty(record, preferred);
  return preferredValue === undefined ? nativeProperty(record, alternate) : preferredValue;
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

function nativeString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    invalid(`a non-empty string ${label}`, typeof value);
  }
  return value;
}

function nativeWidth(value: unknown, label: string, maximum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    unsafe(label, typeof value === "number" ? value : Number.NaN);
  }
  return value;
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

function addNativeTextBudget(
  state: NativeRenderState,
  text: string,
  limits: Required<CustomSurfaceLimits>,
): void {
  state.textUnits += text.length;
  if (state.textUnits > limits.maxTextUnits) {
    limit("custom surface native text units", state.textUnits);
  }
  state.textBytes += TEXT_ENCODER.encode(text).byteLength;
  if (state.textBytes > limits.maxTextBytes) {
    limit("custom surface native text bytes", state.textBytes);
  }
}

function normalizeNativeOwner(value: unknown, label: string): string {
  if (value !== undefined && typeof value !== "string") {
    invalid(`a string ${label}`, typeof value);
  }
  return normalizeOwner(value, label);
}

function normalizeNativeHitOwner(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") invalid("a string native hit owner", typeof value);
  return normalizeOwner(value, "hit owner");
}

function normalizeNativeStyle(value: unknown): CustomSurfaceResolvedStyle {
  if (value === undefined) return normalizeStyle(undefined);
  const style = nativeRecord(value, "native custom surface style");
  const foreground = nativeProperty(style, "foreground");
  const background = nativeProperty(style, "background");
  const attributes = nativeProperty(style, "attributes");
  return normalizeStyle({
    ...(foreground === undefined
      ? {}
      : { foreground: requireString(foreground, "style foreground") }),
    ...(background === undefined
      ? {}
      : { background: requireString(background, "style background") }),
    ...(attributes === undefined ? {} : { attributes: requireStyleAttributes(attributes) }),
  });
}

function requireString(value: unknown, label: string): string {
  if (typeof value !== "string") invalid(`a string ${label}`, typeof value);
  return value;
}

function requireStyleAttributes(value: unknown): readonly StyleAttribute[] {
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

function normalizeNativeEvidence(
  value: unknown,
  options: Pick<NativeRenderOptions, "columns" | "profile" | "rows">,
  limits: Required<CustomSurfaceLimits>,
): CustomSurfaceNativeEvidence {
  const evidence = nativeRecord(value, "native custom surface evidence");
  if (nativeProperty(evidence, "authority") !== "native") {
    invalid(
      "native custom surface evidence authority",
      String(nativeProperty(evidence, "authority")),
    );
  }
  const profile = nativeProperty(evidence, "profile");
  if (!isUnicodeProfileId(profile) || profile !== options.profile) {
    invalid("native evidence for the selected Unicode profile", typeof profile);
  }
  const columns = nativeProperty(evidence, "columns");
  const rows = nativeProperty(evidence, "rows");
  if (columns !== options.columns || rows !== options.rows) {
    invalid(
      "native evidence dimensions matching the render viewport",
      `${String(columns)}x${String(rows)}`,
    );
  }
  const frameHash = nativeFrameHash(nativeProperty(evidence, "frameHash"));
  const spansValue = nativeProperty(evidence, "spans");
  if (spansValue === undefined) invalid("a native custom surface span array", "missing");
  const rawSpans = readNativeArray(
    spansValue,
    "native custom surface spans",
    limits.maxOutputSpans,
  );
  const spans = rawSpans.map((entry, index) => normalizeNativeSpan(entry, index));
  return Object.freeze({
    authority: "native",
    columns: options.columns,
    frameHash,
    profile: options.profile,
    rows: options.rows,
    spans: Object.freeze(spans),
  });
}

function nativeFrameHash(value: unknown): string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]*)$/u.test(value)) {
    invalid("a canonical native frame hash", typeof value);
  }
  try {
    if (BigInt(value) > (1n << 64n) - 1n) invalid("a canonical native frame hash", value);
  } catch {
    invalid("a canonical native frame hash", value);
  }
  return value;
}

function normalizeNativeSpan(value: unknown, index: number): CustomSurfaceNativeSpan {
  const span = nativeRecord(value, `native custom surface span ${index}`);
  return Object.freeze({
    column: nativeCoordinate(
      nativeProperty(span, "column"),
      `native custom surface span ${index} column`,
    ),
    row: nativeCoordinate(nativeProperty(span, "row"), `native custom surface span ${index} row`),
    text: nativeString(nativeProperty(span, "text"), `native custom surface span ${index} text`),
    width: nativeWidth(
      nativeProperty(span, "width"),
      `native custom surface span ${index} width`,
      MAX_DIMENSION,
    ),
  });
}

function validateNativeEvidence(
  evidence: CustomSurfaceNativeEvidence,
  entries: readonly (CustomSurfaceRenderedCell | CustomSurfaceRenderedRun)[],
): void {
  const expected = new Map<string, number>();
  for (const span of evidence.spans) {
    const key = nativeSpanKey(span);
    expected.set(key, (expected.get(key) ?? 0) + 1);
  }
  for (const entry of entries) {
    const key = nativeSpanKey(entry);
    const count = expected.get(key) ?? 0;
    if (count === 0) invalid("native evidence matching custom surface output", key);
    if (count === 1) expected.delete(key);
    else expected.set(key, count - 1);
  }
  if (expected.size > 0) {
    invalid(
      "native evidence matching every custom surface output span",
      [...expected.keys()][0] ?? "missing span",
    );
  }
}

function nativeSpanKey(
  value: Pick<CustomSurfaceNativeSpan, "column" | "row" | "text" | "width">,
): string {
  return JSON.stringify([value.row, value.column, value.width, value.text]);
}

function normalizeOwner(value: unknown, label: string): string {
  if (value === undefined) return "custom-surface";
  if (typeof value !== "string" || value.length < 1 || value.length > MAX_OWNER_LENGTH) {
    invalid(`a bounded ${label}`, typeof value);
  }
  if (!IDENTIFIER_PATTERN.test(value)) invalid(`a safe ${label}`, value);
  return value;
}

function normalizeStyle(style: CustomSurfaceStyle | undefined): CustomSurfaceResolvedStyle {
  if (style !== undefined && (style === null || typeof style !== "object")) {
    invalid("a custom surface style object", "non-object");
  }
  const foreground = style?.foreground ?? "default";
  const background = style?.background ?? "default";
  if (typeof foreground !== "string") invalid("a string style foreground", typeof foreground);
  if (typeof background !== "string") invalid("a string style background", typeof background);
  try {
    validateColorReference(foreground, "custom surface foreground");
    validateColorReference(background, "custom surface background");
  } catch (cause: unknown) {
    if (cause instanceof Error) {
      invalid("a valid terminal color or semantic color token", `<${cause.name}>`);
    }
    throw cause;
  }
  const rawAttributes: unknown = style?.attributes ?? [];
  if (!Array.isArray(rawAttributes)) invalid("a style attribute array", "non-array");
  if (rawAttributes.length > MAX_STYLE_ATTRIBUTES) limit("style attributes", rawAttributes.length);
  const attributes: StyleAttribute[] = [];
  for (const attribute of rawAttributes) {
    if (!isStyleAttribute(attribute)) {
      invalid(
        "bold, dim, inverse, italic, or underline style attributes",
        typeof attribute === "string" ? attribute : `<${typeof attribute}>`,
      );
    }
    if (attributes.includes(attribute)) invalid("unique style attributes", attribute);
    attributes.push(attribute);
  }
  return Object.freeze({
    attributes: Object.freeze(attributes),
    background,
    foreground,
  });
}

function isStyleAttribute(value: unknown): value is StyleAttribute {
  return typeof value === "string" && STYLE_ATTRIBUTE_SET.has(value);
}

function reserveNative(state: NativeRenderState, row: number, column: number, width: number): void {
  const start = column;
  const end = column + width;
  const intervals = state.occupied.get(row) ?? [];
  if (intervals.some((interval) => start < interval.end && end > interval.start)) {
    invalid("non-overlapping custom surface paints", `${row}:${column}`);
  }
  intervals.push({ end, start });
  state.occupied.set(row, intervals);
}

function pushNativeOutput(
  state: NativeRenderState,
  limits: Required<CustomSurfaceLimits>,
  next: number,
): void {
  if (next > limits.maxOutputSpans) limit("custom surface output spans", next);
  state.outputSpans = next;
}

function isVisible(rect: CustomSurfaceRect, row: number, column: number, width: number): boolean {
  return (
    row >= rect.row &&
    row < rect.row + rect.height &&
    column >= rect.column &&
    column + width <= rect.column + rect.width
  );
}

function accessibleText(
  cells: readonly CustomSurfaceRenderedCell[],
  runs: readonly CustomSurfaceRenderedRun[],
  fallbackText: string,
): string {
  const entries = [...cells, ...runs].toSorted(
    (left, right) => left.row - right.row || left.column - right.column,
  );
  const text = entries.map((entry) => entry.text).join("");
  return text.length > 0 ? text : fallbackText;
}
