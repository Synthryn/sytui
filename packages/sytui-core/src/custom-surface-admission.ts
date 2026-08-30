import type {
  CustomSurfaceNativeEvidence,
  CustomSurfaceNativeSpan,
  CustomSurfaceRect,
  CustomSurfaceRenderedCell,
  CustomSurfaceRenderedRun,
  CustomSurfaceResolvedStyle,
  CustomSurfaceSnapshot,
} from "./custom-surface.ts";
import { customSurfaceFallbackText } from "./custom-surface-fallback.ts";
import { invalid, limit, unsafe } from "./custom-surface-errors.ts";
import {
  consumeCustomSurfaceNativeReceipt,
  customSurfaceDescriptorData,
  customSurfaceNativeReceiptData,
  isIssuedCustomSurfaceNativeCapability,
  isRegisteredCustomSurfaceNativeSession,
  type CustomSurfaceNativeSessionCapability,
} from "./custom-surface-authority.ts";
import { validateColorReference } from "./style-validation.ts";
import type { StyleAttribute } from "./style.ts";
import {
  DEFAULT_UNICODE_PROFILE,
  isUnicodeProfileId,
  type UnicodeProfileId,
} from "./unicode-profile.ts";

const SAFE_ARRAY_IS_ARRAY = Array.isArray;
const SAFE_ARRAY_TO_SORTED: {
  <Value>(this: readonly Value[], compare: (left: Value, right: Value) => number): Value[];
} = Array.prototype.toSorted;
const SAFE_MAP = Map;
const SAFE_NUMBER_IS_SAFE_INTEGER = Number.isSafeInteger;
const SAFE_OBJECT_FREEZE = Object.freeze;
const SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const SAFE_OBJECT_PROTOTYPE = Object.prototype;
const SAFE_REFLECT_GET_PROTOTYPE_OF = Reflect.getPrototypeOf;
const SAFE_TEXT_ENCODER = TextEncoder;
const SAFE_WEAK_SET = WeakSet;

const MAX_DIMENSION = 32_768;
const MAX_ALT_LENGTH = 16_384;
const MAX_OWNER_LENGTH = 128;
const MAX_STYLE_ATTRIBUTES = 5;
const MAX_CELLS = 65_536;
const MAX_OUTPUT_SPANS = 65_536;
const MAX_TEXT_UNITS = 1_000_000;
const MAX_TEXT_BYTES = 4_194_304;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
const STYLE_ATTRIBUTES = ["bold", "dim", "inverse", "italic", "underline"] as const;
const STYLE_ATTRIBUTE_SET = new Set<string>(STYLE_ATTRIBUTES);
const TEXT_ENCODER = new SAFE_TEXT_ENCODER();
interface SnapshotRecord {
  readonly [key: string]: unknown;
}

interface CustomSurfaceSnapshotBinding {
  readonly alt: string;
  readonly protocol: string;
}

interface SnapshotAdmissionMetadata {
  readonly alt: string;
  readonly clipped: boolean;
  readonly clip: CustomSurfaceRect;
  readonly columns: number;
  readonly fallbackReason: "disposed" | "explicit" | null;
  readonly malformedTextClusters: number;
  readonly nativeEvidence: CustomSurfaceNativeEvidence | null;
  readonly origin: Readonly<{ readonly column: number; readonly row: number }>;
  readonly profile: UnicodeProfileId;
  readonly protocol: string;
  readonly rows: number;
  readonly status: "fallback" | "rendered";
}

interface SnapshotEntryOptions {
  readonly clip: CustomSurfaceRect;
}

interface SnapshotInterval {
  readonly start: number;
  readonly end: number;
}

interface AdmissionState {
  readonly occupied: Map<number, SnapshotInterval[]>;
  outputSpans: number;
  textBytes: number;
  textUnits: number;
}

const ADMITTED_SNAPSHOTS = new SAFE_WEAK_SET<object>();
const USED_NATIVE_CAPABILITIES = new SAFE_WEAK_SET<object>();

function isObjectLike(value: unknown): value is object {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

/** Admit native output only after exact descriptor, receipt, and session checks. */
export function admitNativeCustomSurfaceSnapshot(
  descriptor: unknown,
  input: unknown,
  receipt: unknown,
  session: CustomSurfaceNativeSessionCapability,
): CustomSurfaceSnapshot {
  if (!isObjectLike(descriptor)) {
    invalid("a registered custom surface render descriptor", "missing or forged");
  }
  const binding = customSurfaceDescriptorData(descriptor);
  if (binding === undefined) {
    invalid("a registered custom surface render descriptor", "missing or forged");
  }
  if (!isObjectLike(receipt)) {
    invalid("a native custom surface receipt", "missing or malformed");
  }
  if (!isRegisteredCustomSurfaceNativeSession(session)) {
    invalid("a registered native custom surface session capability", "missing or forged");
  }
  const record = customSurfaceNativeReceiptData(receipt);
  if (record === undefined) {
    invalid("a native custom surface receipt issued by the loaded session", "missing or replayed");
  }
  if (record.descriptor !== descriptor) {
    invalid("a native custom surface receipt for this render descriptor", "different descriptor");
  }
  if (record.session !== session) {
    invalid("a native custom surface receipt for this session", "different session");
  }
  const consumed = consumeCustomSurfaceNativeReceipt(receipt);
  if (consumed === undefined) {
    invalid("a native custom surface receipt issued by the loaded session", "missing or replayed");
  }
  return admitCustomSurfaceSnapshot(input, binding, consumed.capability, consumed.token);
}

export function admitCustomSurfaceSnapshot(
  input: unknown,
  binding: CustomSurfaceSnapshotBinding,
  nativeCapability?: unknown,
  expectedNativeToken?: object,
): CustomSurfaceSnapshot {
  const source = snapshotRecordValue(input, "custom surface snapshot");
  const metadata = readSnapshotMetadata(source, binding);
  if (metadata.status === "rendered") {
    consumeNativeCapability(nativeCapability, expectedNativeToken);
  }
  const rawCells = readSnapshotArray(
    snapshotProperty(source, "cells"),
    "custom surface cells",
    MAX_OUTPUT_SPANS,
  );
  const rawRuns = readSnapshotArray(
    snapshotProperty(source, "runs"),
    "custom surface runs",
    MAX_OUTPUT_SPANS,
  );
  if (rawCells.length + rawRuns.length > MAX_OUTPUT_SPANS) {
    limit("custom surface output spans", rawCells.length + rawRuns.length);
  }

  const state: AdmissionState = {
    occupied: new SAFE_MAP<number, SnapshotInterval[]>(),
    outputSpans: 0,
    textBytes: 0,
    textUnits: 0,
  };
  const cells: CustomSurfaceRenderedCell[] = [];
  const runs: CustomSurfaceRenderedRun[] = [];
  for (const rawCell of rawCells) {
    admitSnapshotCell(rawCell, metadata, state, cells);
  }
  for (const rawRun of rawRuns) {
    admitSnapshotRun(rawRun, metadata, state, runs);
  }
  validateNoOverlaps(state);
  if (metadata.nativeEvidence !== null) {
    validateNativeEvidence(metadata.nativeEvidence, [...cells, ...runs], state);
  }

  const accessibleText = requiredSnapshotString(
    source,
    "accessibleText",
    "custom surface accessible text",
  );
  validateTextBudget(accessibleText, "custom surface accessible text");
  const projectedText = accessibleTextForSnapshot(
    cells,
    runs,
    customSurfaceFallbackText(metadata.protocol, metadata.alt),
  );
  if (accessibleText !== projectedText) {
    invalid("accessible text matching custom surface content", accessibleText);
  }
  validateSnapshotStatus(metadata, cells, runs);
  const admitted: CustomSurfaceSnapshot = SAFE_OBJECT_FREEZE({
    accessibleText,
    alt: metadata.alt,
    cells: SAFE_OBJECT_FREEZE(cells),
    clipped: metadata.clipped,
    clip: metadata.clip,
    columns: metadata.columns,
    fallbackReason: metadata.fallbackReason,
    kind: "custom-surface",
    malformedTextClusters: metadata.malformedTextClusters,
    nativeEvidence: metadata.nativeEvidence,
    origin: metadata.origin,
    profile: metadata.profile,
    protocol: metadata.protocol,
    rows: metadata.rows,
    runs: SAFE_OBJECT_FREEZE(runs),
    status: metadata.status,
  });
  ADMITTED_SNAPSHOTS.add(admitted);
  return admitted;
}

/** Return true only for snapshots admitted by this core instance. */
export function isAdmittedCustomSurfaceSnapshot(value: unknown): value is CustomSurfaceSnapshot {
  return value !== null && (typeof value === "object" || typeof value === "function")
    ? ADMITTED_SNAPSHOTS.has(value)
    : false;
}

export function bindCustomSurfaceSnapshotDimensions(
  snapshot: CustomSurfaceSnapshot,
  columns: number,
  rows: number,
): CustomSurfaceSnapshot {
  validateDimension(columns, "custom surface node columns", MAX_CELLS);
  validateDimension(rows, "custom surface node rows", MAX_CELLS);
  if (snapshot.columns !== columns || snapshot.rows !== rows) {
    invalid(
      "custom surface snapshot dimensions matching the scene node",
      `${snapshot.columns}x${snapshot.rows} != ${columns}x${rows}`,
    );
  }
  return snapshot;
}

function readSnapshotMetadata(
  source: SnapshotRecord,
  binding: CustomSurfaceSnapshotBinding,
): SnapshotAdmissionMetadata {
  const kind = requiredSnapshotString(source, "kind", "custom surface snapshot kind");
  if (kind !== "custom-surface") invalid("a custom-surface snapshot kind", kind);
  const status = requiredSnapshotString(source, "status", "custom surface snapshot status");
  if (status !== "rendered" && status !== "fallback") {
    invalid("a rendered or fallback custom surface snapshot status", status);
  }
  const protocol = requiredSnapshotString(source, "protocol", "custom surface protocol");
  const alt = requiredSnapshotString(source, "alt", "custom surface alt text");
  validateIdentifier(protocol, "custom surface protocol");
  if (alt.length < 1 || alt.length > MAX_ALT_LENGTH) {
    invalid(`alt text between 1 and ${MAX_ALT_LENGTH} characters`, alt);
  }
  if (protocol !== binding.protocol) {
    invalid("a custom surface protocol matching the scene node", protocol);
  }
  if (alt !== binding.alt) {
    invalid("custom surface alt text matching the scene node", alt);
  }

  const columns = requiredSnapshotNumber(source, "columns", "custom surface columns");
  const rows = requiredSnapshotNumber(source, "rows", "custom surface rows");
  validateDimension(columns, "custom surface snapshot columns", MAX_CELLS);
  validateDimension(rows, "custom surface snapshot rows", MAX_CELLS);
  const clip = normalizeSnapshotRect(snapshotProperty(source, "clip"), "surface clip");
  const origin = normalizeSnapshotPoint(snapshotProperty(source, "origin"), "surface origin");
  if (
    clip.column < 0 ||
    clip.row < 0 ||
    clip.column + clip.width > columns ||
    clip.row + clip.height > rows
  ) {
    invalid("a custom surface clip inside its dimensions", "outside snapshot dimensions");
  }

  const profileValue = snapshotProperty(source, "profile");
  const profile = profileValue === undefined ? DEFAULT_UNICODE_PROFILE : profileValue;
  if (!isUnicodeProfileId(profile)) invalid("a supported native Unicode profile", typeof profile);
  const malformedTextClusters = requiredSnapshotNumber(
    source,
    "malformedTextClusters",
    "custom surface malformed text count",
  );
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(malformedTextClusters) || malformedTextClusters < 0) {
    unsafe("custom surface malformed text count", malformedTextClusters);
  }
  if (malformedTextClusters > MAX_TEXT_UNITS) {
    limit("custom surface malformed text count", malformedTextClusters);
  }
  const clipped = snapshotProperty(source, "clipped");
  if (typeof clipped !== "boolean") invalid("a custom surface clipped flag", typeof clipped);
  const fallbackReason = readFallbackReason(source, status);
  const nativeEvidence = readNativeEvidence(
    snapshotProperty(source, "nativeEvidence"),
    status,
    profile,
    columns,
    rows,
  );
  return {
    alt,
    clipped,
    clip,
    columns,
    fallbackReason,
    malformedTextClusters,
    nativeEvidence,
    origin,
    profile,
    protocol,
    rows,
    status,
  };
}

function consumeNativeCapability(value: unknown, expectedToken: object | undefined): void {
  if (!isNativeCapability(value)) {
    invalid("a frozen, host-issued native custom surface capability", "missing or mutable");
  }
  if (expectedToken === undefined) {
    invalid("a host-issued native custom surface capability", "missing core token");
  }
  let verified = false;
  try {
    verified = value(expectedToken) === true;
  } catch {
    invalid("a host-issued native custom surface capability", "verification failed");
  }
  if (!verified) {
    invalid("a host-issued native custom surface capability", "verification failed");
  }
  if (USED_NATIVE_CAPABILITIES.has(value)) {
    invalid("a single-use native custom surface capability", "already consumed");
  }
  USED_NATIVE_CAPABILITIES.add(value);
}

function isNativeCapability(value: unknown): value is (token: object) => unknown {
  return (
    typeof value === "function" &&
    Object.isFrozen(value) &&
    isIssuedCustomSurfaceNativeCapability(value)
  );
}

function readFallbackReason(
  source: SnapshotRecord,
  status: "fallback" | "rendered",
): "disposed" | "explicit" | null {
  const reason = snapshotProperty(source, "fallbackReason");
  if (status === "fallback") {
    if (reason !== "disposed" && reason !== "explicit") {
      invalid("a disposed or explicit fallback reason", typeof reason);
    }
    return reason;
  }
  if (reason !== null) invalid("a null fallback reason for a rendered snapshot", typeof reason);
  return null;
}

function readNativeEvidence(
  value: unknown,
  status: "fallback" | "rendered",
  profile: UnicodeProfileId,
  columns: number,
  rows: number,
): CustomSurfaceNativeEvidence | null {
  if (status === "fallback") {
    if (value !== undefined && value !== null) {
      invalid("null native evidence for a fallback custom surface snapshot", typeof value);
    }
    return null;
  }

  const source = snapshotRecordValue(value, "native custom surface evidence");
  const evidenceProfile = snapshotProperty(source, "profile");
  if (!isUnicodeProfileId(evidenceProfile) || evidenceProfile !== profile) {
    invalid("native evidence for the selected Unicode profile", String(evidenceProfile));
  }
  const evidenceColumns = requiredSnapshotNumber(
    source,
    "columns",
    "native custom surface evidence columns",
  );
  const evidenceRows = requiredSnapshotNumber(
    source,
    "rows",
    "native custom surface evidence rows",
  );
  if (evidenceColumns !== columns || evidenceRows !== rows) {
    invalid(
      "native evidence dimensions matching the snapshot viewport",
      `${String(evidenceColumns)}x${String(evidenceRows)}`,
    );
  }
  const frameHash = requiredSnapshotString(source, "frameHash", "native custom surface frame hash");
  validateNativeFrameHash(frameHash);
  const rawSpans = readSnapshotArray(
    snapshotProperty(source, "spans"),
    "native custom surface spans",
    MAX_OUTPUT_SPANS,
  );
  const spans = rawSpans.map((entry, index) => normalizeNativeSpan(entry, index));
  return SAFE_OBJECT_FREEZE({
    columns,
    frameHash,
    profile,
    rows,
    spans: SAFE_OBJECT_FREEZE(spans),
  });
}

function validateNativeFrameHash(value: string): void {
  if (!/^(0|[1-9][0-9]*)$/u.test(value)) {
    invalid("a canonical native custom surface frame hash", value);
  }
  try {
    if (BigInt(value) > (1n << 64n) - 1n) {
      invalid("a canonical native custom surface frame hash", value);
    }
  } catch {
    invalid("a canonical native custom surface frame hash", value);
  }
}

function normalizeNativeSpan(value: unknown, index: number): CustomSurfaceNativeSpan {
  const span = snapshotRecordValue(value, `native custom surface span ${index}`);
  const column = requiredSnapshotNumber(
    span,
    "column",
    `native custom surface span ${index} column`,
  );
  const row = requiredSnapshotNumber(span, "row", `native custom surface span ${index} row`);
  const text = requiredSnapshotString(span, "text", `native custom surface span ${index} text`);
  const width = requiredSnapshotNumber(span, "width", `native custom surface span ${index} width`);
  validateCoordinate(column, `native custom surface span ${index} column`);
  validateCoordinate(row, `native custom surface span ${index} row`);
  validateNativeWidth(width, `native custom surface span ${index} width`, MAX_DIMENSION);
  if (text.length === 0) invalid("non-empty native custom surface span text", "empty");
  return SAFE_OBJECT_FREEZE({ column, row, text, width });
}

function validateSnapshotStatus(
  metadata: SnapshotAdmissionMetadata,
  cells: readonly CustomSurfaceRenderedCell[],
  runs: readonly CustomSurfaceRenderedRun[],
): void {
  if (
    metadata.status === "fallback" &&
    (cells.length > 0 ||
      runs.length > 0 ||
      metadata.clipped ||
      metadata.malformedTextClusters !== 0)
  ) {
    invalid("an empty, unclipped fallback custom surface snapshot", "rendered content");
  }
  if (metadata.status === "rendered" && metadata.nativeEvidence === null) {
    invalid("native evidence for a rendered custom surface snapshot", "missing");
  }
}

function snapshotRecordValue(value: unknown, label: string): SnapshotRecord {
  if (!isSnapshotRecord(value)) {
    invalid(`a plain object for ${label}`, value === null ? "null" : typeof value);
  }
  return value;
}

function isSnapshotRecord(value: unknown): value is SnapshotRecord {
  if (value === null || typeof value !== "object" || SAFE_ARRAY_IS_ARRAY(value)) return false;
  return (
    SAFE_REFLECT_GET_PROTOTYPE_OF(value) === SAFE_OBJECT_PROTOTYPE ||
    SAFE_REFLECT_GET_PROTOTYPE_OF(value) === null
  );
}

function snapshotProperty(record: SnapshotRecord, key: string): unknown {
  const descriptor = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(record, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) invalid(`a data property for custom surface ${key}`, "accessor");
  return descriptor.value;
}

function requiredSnapshotString(record: SnapshotRecord, key: string, label: string): string {
  const value = snapshotProperty(record, key);
  if (typeof value !== "string") {
    invalid(`a string ${label}`, value === null ? "null" : typeof value);
  }
  return value;
}

function requiredSnapshotNumber(record: SnapshotRecord, key: string, label: string): number {
  const value = snapshotProperty(record, key);
  if (typeof value !== "number") unsafe(label, Number.NaN);
  return value;
}

function normalizeSnapshotPoint(
  value: unknown,
  label: string,
): Readonly<{ readonly column: number; readonly row: number }> {
  const point = snapshotRecordValue(value, label);
  const column = requiredSnapshotNumber(point, "column", `${label} column`);
  const row = requiredSnapshotNumber(point, "row", `${label} row`);
  validateCoordinate(column, `${label} column`);
  validateCoordinate(row, `${label} row`);
  return SAFE_OBJECT_FREEZE({ column, row });
}

function normalizeSnapshotRect(value: unknown, label: string): CustomSurfaceRect {
  const rect = snapshotRecordValue(value, label);
  const column = requiredSnapshotNumber(rect, "column", `${label} column`);
  const row = requiredSnapshotNumber(rect, "row", `${label} row`);
  const width = requiredSnapshotNumber(rect, "width", `${label} width`);
  const height = requiredSnapshotNumber(rect, "height", `${label} height`);
  validateCoordinate(column, `${label} column`);
  validateCoordinate(row, `${label} row`);
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(width) || width < 0) unsafe(`${label} width`, width);
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(height) || height < 0) unsafe(`${label} height`, height);
  if (width > MAX_DIMENSION) limit(`${label} width`, width);
  if (height > MAX_DIMENSION) limit(`${label} height`, height);
  return SAFE_OBJECT_FREEZE({ column, height, row, width });
}

function readSnapshotArray(value: unknown, label: string, maximum: number): readonly unknown[] {
  if (!SAFE_ARRAY_IS_ARRAY(value)) {
    invalid(`an array for ${label}`, value === null ? "null" : typeof value);
  }
  const descriptor = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, "length");
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    typeof descriptor.value !== "number"
  ) {
    invalid(`a data length for ${label}`, "accessor");
  }
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(descriptor.value) || descriptor.value < 0) {
    unsafe(`${label} length`, descriptor.value);
  }
  if (descriptor.value > maximum) limit(label, descriptor.value);
  const entries: unknown[] = [];
  for (let index = 0; index < descriptor.value; index += 1) {
    const entry = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, String(index));
    if (entry === undefined || !("value" in entry)) {
      invalid(`dense ${label}`, `missing or accessor entry ${index}`);
    }
    entries.push(entry.value);
  }
  return entries;
}

function admitSnapshotCell(
  value: unknown,
  options: SnapshotEntryOptions,
  state: AdmissionState,
  output: CustomSurfaceRenderedCell[],
): void {
  const cell = snapshotRecordValue(value, "custom surface cell");
  const text = requiredSnapshotString(cell, "text", "custom surface cell text");
  if (text.length === 0) invalid("non-empty custom surface cell text", "empty");
  addTextBudget(state, text);
  const width = requiredSnapshotNumber(cell, "width", "custom surface cell width");
  validateNativeWidth(width, "custom surface cell width", 2);
  const column = requiredSnapshotNumber(cell, "column", "custom surface cell column");
  const row = requiredSnapshotNumber(cell, "row", "custom surface cell row");
  validateCoordinate(column, "cell column");
  validateCoordinate(row, "cell row");
  validateVisible(options.clip, row, column, width, "cells");
  reserve(state, row, column, width);
  pushOutput(state, output.length + 1);
  output.push(
    SAFE_OBJECT_FREEZE({
      column,
      hitOwner: normalizeHitOwner(snapshotProperty(cell, "hitOwner")),
      row,
      semanticOwner: normalizeOwner(snapshotProperty(cell, "semanticOwner"), "cell semantic owner"),
      style: normalizeSnapshotStyle(snapshotProperty(cell, "style")),
      text,
      width,
    }),
  );
}

function admitSnapshotRun(
  value: unknown,
  options: SnapshotEntryOptions,
  state: AdmissionState,
  output: CustomSurfaceRenderedRun[],
): void {
  const run = snapshotRecordValue(value, "custom surface run");
  const text = requiredSnapshotString(run, "text", "custom surface run text");
  if (text.length === 0) invalid("non-empty custom surface run text", "empty");
  addTextBudget(state, text);
  const width = requiredSnapshotNumber(run, "width", "custom surface run width");
  validateNativeWidth(width, "custom surface run width", MAX_DIMENSION);
  const column = requiredSnapshotNumber(run, "column", "custom surface run column");
  const row = requiredSnapshotNumber(run, "row", "custom surface run row");
  validateCoordinate(column, "run column");
  validateCoordinate(row, "run row");
  validateVisible(options.clip, row, column, width, "runs");
  reserve(state, row, column, width);
  pushOutput(state, output.length + 1);
  output.push(
    SAFE_OBJECT_FREEZE({
      column,
      hitOwner: normalizeHitOwner(snapshotProperty(run, "hitOwner")),
      row,
      semanticOwner: normalizeOwner(snapshotProperty(run, "semanticOwner"), "run semantic owner"),
      style: normalizeSnapshotStyle(snapshotProperty(run, "style")),
      text,
      width,
    }),
  );
}

function validateNativeWidth(value: number, label: string, maximum: number): void {
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(value) || value < 1 || value > maximum) unsafe(label, value);
}

function addTextBudget(state: AdmissionState, text: string): void {
  if (text.length > MAX_TEXT_UNITS - state.textUnits) {
    limit("custom surface text units", state.textUnits + text.length);
  }
  const bytes = TEXT_ENCODER.encode(text).byteLength;
  if (bytes > MAX_TEXT_BYTES - state.textBytes) {
    limit("custom surface text bytes", state.textBytes + bytes);
  }
  state.textUnits += text.length;
  state.textBytes += bytes;
}

function validateTextBudget(text: string, label: string): void {
  if (text.length > MAX_TEXT_UNITS) limit(`${label} units`, text.length);
  const bytes = TEXT_ENCODER.encode(text).byteLength;
  if (bytes > MAX_TEXT_BYTES) limit(`${label} bytes`, bytes);
}

function normalizeSnapshotStyle(value: unknown): CustomSurfaceResolvedStyle {
  if (value === undefined) {
    return SAFE_OBJECT_FREEZE({
      attributes: SAFE_OBJECT_FREEZE([]),
      background: "default",
      foreground: "default",
    });
  }
  const style = snapshotRecordValue(value, "custom surface style");
  const foreground = snapshotProperty(style, "foreground");
  const background = snapshotProperty(style, "background");
  if (foreground !== undefined && typeof foreground !== "string") {
    invalid("a string style foreground", typeof foreground);
  }
  if (background !== undefined && typeof background !== "string") {
    invalid("a string style background", typeof background);
  }
  const rawAttributes = snapshotProperty(style, "attributes");
  const attributes = normalizeSnapshotAttributes(rawAttributes);
  const normalizedForeground = foreground ?? "default";
  const normalizedBackground = background ?? "default";
  try {
    validateColorReference(normalizedForeground, "custom surface foreground");
    validateColorReference(normalizedBackground, "custom surface background");
  } catch (cause: unknown) {
    if (cause instanceof Error) {
      invalid("a valid terminal color or semantic color token", `<${cause.name}>`);
    }
    throw cause;
  }
  return SAFE_OBJECT_FREEZE({
    attributes: SAFE_OBJECT_FREEZE(attributes),
    background: normalizedBackground,
    foreground: normalizedForeground,
  });
}

function normalizeSnapshotAttributes(value: unknown): StyleAttribute[] {
  if (value === undefined) return [];
  if (!SAFE_ARRAY_IS_ARRAY(value)) invalid("a style attribute array", typeof value);
  const descriptor = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, "length");
  if (
    descriptor === undefined ||
    !("value" in descriptor) ||
    typeof descriptor.value !== "number"
  ) {
    invalid("a data style attribute length", "accessor");
  }
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(descriptor.value) || descriptor.value < 0) {
    unsafe("style attributes length", descriptor.value);
  }
  if (descriptor.value > MAX_STYLE_ATTRIBUTES) limit("style attributes", descriptor.value);
  const attributes: StyleAttribute[] = [];
  for (let index = 0; index < descriptor.value; index += 1) {
    const attributeDescriptor = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, String(index));
    const attribute =
      typeof attributeDescriptor?.value === "string" ? attributeDescriptor.value : undefined;
    if (
      attributeDescriptor === undefined ||
      !("value" in attributeDescriptor) ||
      !isStyleAttribute(attribute)
    ) {
      invalid("bold, dim, inverse, italic, or underline style attributes", typeof attribute);
    }
    if (attributes.includes(attribute)) invalid("unique style attributes", attribute);
    attributes.push(attribute);
  }
  return attributes;
}

function isStyleAttribute(value: unknown): value is StyleAttribute {
  return typeof value === "string" && STYLE_ATTRIBUTE_SET.has(value);
}

function normalizeOwner(value: unknown, label: string): string {
  if (value === undefined) return "custom-surface";
  if (typeof value !== "string" || value.length < 1 || value.length > MAX_OWNER_LENGTH) {
    invalid(`a bounded ${label}`, typeof value);
  }
  if (!IDENTIFIER_PATTERN.test(value)) invalid(`a safe ${label}`, value);
  return value;
}

function normalizeHitOwner(value: unknown): string | null {
  return value === null || value === undefined ? null : normalizeOwner(value, "hit owner");
}

function validateIdentifier(value: string, label: string): void {
  if (!IDENTIFIER_PATTERN.test(value)) invalid(`a safe ${label}`, value);
}

function validateDimension(value: number, label: string, maximum: number): void {
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(value) || value < 0) unsafe(label, value);
  if (value > MAX_DIMENSION || value > maximum) limit(label, value);
}

function validateCoordinate(value: number, label: string): void {
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(value)) unsafe(label, value);
  if (Math.abs(value) > MAX_DIMENSION) limit(label, value);
}

function validateVisible(
  clip: CustomSurfaceRect,
  row: number,
  column: number,
  width: number,
  label: string,
): void {
  if (
    row < clip.row ||
    row >= clip.row + clip.height ||
    column < clip.column ||
    column + width > clip.column + clip.width
  ) {
    invalid(`custom surface ${label} inside the snapshot clip`, `${column},${row}`);
  }
}

function reserve(state: AdmissionState, row: number, column: number, width: number): void {
  const intervals = state.occupied.get(row) ?? [];
  intervals.push({ end: column + width, start: column });
  state.occupied.set(row, intervals);
}

function validateNoOverlaps(state: AdmissionState): void {
  for (const [row, intervals] of state.occupied) {
    intervals.sort((left, right) => left.start - right.start || left.end - right.end);
    for (let index = 1; index < intervals.length; index += 1) {
      const previous = intervals[index - 1];
      const current = intervals[index];
      if (previous !== undefined && current !== undefined && current.start < previous.end) {
        invalid("non-overlapping custom surface paints", String(row) + ":" + String(current.start));
      }
    }
  }
}

function pushOutput(state: AdmissionState, next: number): void {
  if (next > MAX_OUTPUT_SPANS) limit("custom surface output spans", next);
  state.outputSpans = next;
}

function validateNativeEvidence(
  evidence: CustomSurfaceNativeEvidence,
  entries: readonly (CustomSurfaceRenderedCell | CustomSurfaceRenderedRun)[],
  state: AdmissionState,
): void {
  if (evidence.spans.length !== entries.length) {
    invalid(
      "native evidence matching every custom surface output span",
      String(evidence.spans.length) + " != " + String(entries.length),
    );
  }
  for (const [index, entry] of entries.entries()) {
    const span = evidence.spans[index];
    if (
      span === undefined ||
      span.column !== entry.column ||
      span.row !== entry.row ||
      span.width !== entry.width ||
      span.text !== entry.text
    ) {
      invalid(
        "native evidence matching custom surface output in order",
        span === undefined ? "missing span " + String(index) : nativeSpanKey(span),
      );
    }
    addTextBudget(state, span.text);
  }
  addTextBudget(state, evidence.profile);
  addTextBudget(state, evidence.frameHash);
}

function nativeSpanKey(
  value: Pick<CustomSurfaceNativeSpan, "column" | "row" | "text" | "width">,
): string {
  return JSON.stringify([value.row, value.column, value.width, value.text]);
}

function accessibleTextForSnapshot(
  cells: readonly CustomSurfaceRenderedCell[],
  runs: readonly CustomSurfaceRenderedRun[],
  fallbackText: string,
): string {
  const entries = safeToSorted(
    [...cells, ...runs],
    (left, right) => left.row - right.row || left.column - right.column,
  );
  const text = entries.map((entry) => entry.text).join("");
  return text.length > 0 ? text : fallbackText;
}

function safeToSorted<Value>(
  values: readonly Value[],
  compare: (left: Value, right: Value) => number,
): Value[] {
  return SAFE_ARRAY_TO_SORTED.call<readonly Value[], [typeof compare], Value[]>(values, compare);
}
