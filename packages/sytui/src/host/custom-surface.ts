import {
  admitNativeCustomSurfaceSnapshot,
  customSurfaceDescriptorData,
  type CustomSurfaceDescriptorData,
} from "../core/custom-surface-private.ts";
import {
  type CustomSurfaceRenderDescriptor,
  type CustomSurfaceSnapshot,
  type CustomSurfaceStyle,
} from "../core/index.ts";
import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  type ContractResult,
} from "../spec/index.ts";

import { NativeLoaderError, isLoadedNativeSession, type NativeSessionHandle } from "./native.ts";
import {
  bindNativeCustomSurfaceRequestDescriptor,
  createNativeCustomSurfaceReceiptOperation,
  nativeCustomSurfaceSession,
  type NativeCustomSurfaceSessionAdapter,
  type NativeCustomSurfaceReceiptOperation,
  type NativeCustomSurfaceCell,
  type NativeCustomSurfaceRenderRequest,
  type NativeCustomSurfaceRun,
  type NativeCustomSurfaceStyle,
} from "./native-custom-surface-private.ts";

const SAFE_ARRAY_IS_ARRAY = Array.isArray;
const SAFE_ARRAY_TO_SORTED: {
  <Value>(this: readonly Value[], compare: (left: Value, right: Value) => number): Value[];
} = Array.prototype.toSorted;
const SAFE_NUMBER_IS_SAFE_INTEGER = Number.isSafeInteger;
const SAFE_OBJECT_FREEZE = Object.freeze;
const SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const SAFE_OBJECT_PROTOTYPE = Object.prototype;
const SAFE_REFLECT_GET_PROTOTYPE_OF = Reflect.getPrototypeOf;
const SAFE_TEXT_ENCODER = TextEncoder;

/** Convert a core render descriptor into the native session request shape. */
export function nativeCustomSurfaceRequest(
  descriptor: CustomSurfaceRenderDescriptor,
): NativeCustomSurfaceRenderRequest {
  const data = descriptorData(descriptor);
  const request = SAFE_OBJECT_FREEZE({
    alt: data.alt,
    cells: SAFE_OBJECT_FREEZE(mapArray(data.content.cells, nativeCell)),
    clip: SAFE_OBJECT_FREEZE({
      column: data.context.clip.column,
      height: data.context.clip.height,
      row: data.context.clip.row,
      width: data.context.clip.width,
    }),
    columns: data.context.viewport.columns,
    limits: SAFE_OBJECT_FREEZE({
      maxCells: data.limits.maxCells,
      maxOutputSpans: data.limits.maxOutputSpans,
      maxRuns: data.limits.maxRuns,
      maxTextBytes: data.limits.maxTextBytes,
      maxTextUnits: data.limits.maxTextUnits,
    }),
    origin: SAFE_OBJECT_FREEZE({
      column: data.context.origin.column,
      row: data.context.origin.row,
    }),
    profile: data.context.profile,
    protocol: data.protocol,
    rows: data.context.viewport.rows,
    runs: SAFE_OBJECT_FREEZE(mapArray(data.content.runs, nativeRun)),
  });
  bindNativeCustomSurfaceRequestDescriptor(request, descriptor);
  return request;
}

/** Admit a receipt issued by a loaded native session into a core snapshot. */
export function admitNativeCustomSurfaceReceipt(
  session: Pick<NativeSessionHandle, "isDisposed">,
  descriptor: CustomSurfaceRenderDescriptor,
  receipt: unknown,
): ContractResult<CustomSurfaceSnapshot> {
  assertLoadedNativeSession(session);
  const adapter = nativeSessionAdapter(session);
  const request = nativeCustomSurfaceRequest(descriptor);
  const operation: NativeCustomSurfaceReceiptOperation = createNativeCustomSurfaceReceiptOperation(
    receipt,
    request,
  );
  const output = adapter.render(operation);
  try {
    return contractSuccess(
      admitNativeCustomSurfaceSnapshot(
        descriptor,
        nativeCustomSurfaceSnapshot(descriptor, output),
        receipt,
        adapter.sessionIdentity,
      ),
    );
  } catch (cause: unknown) {
    return nativeCustomSurfaceFailure(cause);
  }
}

/** Render and admit one custom surface through the loaded native session. */
export function renderNativeCustomSurface(
  session: Pick<NativeSessionHandle, "isDisposed">,
  descriptor: CustomSurfaceRenderDescriptor,
): ContractResult<CustomSurfaceSnapshot> {
  assertLoadedNativeSession(session);
  const adapter = nativeSessionAdapter(session);
  const request = nativeCustomSurfaceRequest(descriptor);
  return admitNativeCustomSurfaceReceipt(session, descriptor, adapter.render(request));
}

function assertLoadedNativeSession(session: Pick<NativeSessionHandle, "isDisposed">): void {
  if (!isLoadedNativeSession(session)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "custom surface helpers require a session created by the loaded native binding",
    );
  }
}

function nativeSessionAdapter(
  session: Pick<NativeSessionHandle, "isDisposed">,
): NativeCustomSurfaceSessionAdapter {
  const adapter = nativeCustomSurfaceSession(session);
  if (adapter === undefined) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the loaded native session does not support custom surfaces",
    );
  }
  return adapter;
}

function descriptorData(descriptor: CustomSurfaceRenderDescriptor): CustomSurfaceDescriptorData {
  const data = customSurfaceDescriptorData(descriptor);
  if (data === undefined) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "custom surface descriptor was not created by the loaded core adapter",
    );
  }
  return data;
}

function nativeCell(
  cell: CustomSurfaceDescriptorData["content"]["cells"][number],
): NativeCustomSurfaceCell {
  return SAFE_OBJECT_FREEZE({
    column: cell.column,
    row: cell.row,
    text: cell.text,
    textUtf16: SAFE_OBJECT_FREEZE(encodeUtf16(cell.text)),
    ...(cell.hitOwner === undefined ? {} : { hitOwner: cell.hitOwner }),
    ...(cell.semanticOwner === undefined ? {} : { semanticOwner: cell.semanticOwner }),
    ...(cell.style === undefined ? {} : { style: nativeStyle(cell.style) }),
  });
}

function nativeRun(
  run: CustomSurfaceDescriptorData["content"]["runs"][number],
): NativeCustomSurfaceRun {
  return SAFE_OBJECT_FREEZE({
    column: run.column,
    row: run.row,
    text: run.text,
    textUtf16: SAFE_OBJECT_FREEZE(encodeUtf16(run.text)),
    wrap: run.wrap ?? false,
    ...(run.hitOwner === undefined ? {} : { hitOwner: run.hitOwner }),
    ...(run.semanticOwner === undefined ? {} : { semanticOwner: run.semanticOwner }),
    ...(run.style === undefined ? {} : { style: nativeStyle(run.style) }),
  });
}

function encodeUtf16(value: string): number[] {
  const units = Array.from<number>({ length: value.length });
  for (let index = 0; index < value.length; index += 1) {
    units[index] = value.charCodeAt(index);
  }
  return units;
}

function nativeStyle(style: CustomSurfaceStyle): NativeCustomSurfaceStyle {
  return SAFE_OBJECT_FREEZE({
    attributes: SAFE_OBJECT_FREEZE(style.attributes === undefined ? [] : [...style.attributes]),
    ...(style.background === undefined ? {} : { background: style.background }),
    ...(style.foreground === undefined ? {} : { foreground: style.foreground }),
  });
}

interface NativeRecord {
  readonly [key: string]: unknown;
}

const TEXT_ENCODER = new SAFE_TEXT_ENCODER();

/** Convert one verified host receipt into the core's generic snapshot input. */
function nativeCustomSurfaceSnapshot(
  descriptor: CustomSurfaceRenderDescriptor,
  value: unknown,
): Readonly<Record<string, unknown>> {
  const data = descriptorData(descriptor);
  const output = nativeRecord(value, "native custom surface output");
  const cells = nativeVisualEntries(
    nativeProperty(output, "cells"),
    "native custom surface cells",
    data.limits.maxOutputSpans,
  );
  const runs = nativeVisualEntries(
    nativeProperty(output, "runs"),
    "native custom surface runs",
    data.limits.maxOutputSpans,
  );
  if (cells.length + runs.length > data.limits.maxOutputSpans) {
    nativeLimit("custom surface output spans", cells.length + runs.length);
  }
  validateNativeTextBudget([...cells, ...runs], data.limits);
  validateNativeMalformedTextClusters(output, data.limits.maxTextUnits);
  const evidence = nativeRecord(
    nativeProperty(output, "evidence"),
    "native custom surface evidence",
  );
  const normalizedCells = mapArray(cells, nativeSnapshotEntry);
  const normalizedRuns = mapArray(runs, nativeSnapshotEntry);
  const allEntries = [...normalizedCells, ...normalizedRuns];
  const accessibleText = mapArray(
    safeToSorted(
      allEntries,
      (left, right) =>
        nativeNumber(left, "row") - nativeNumber(right, "row") ||
        nativeNumber(left, "column") - nativeNumber(right, "column"),
    ),
    (entry) => (typeof entry.text === "string" ? entry.text : ""),
  ).join("");
  return {
    accessibleText: accessibleText.length > 0 ? accessibleText : data.context.fallbackText,
    alt: data.alt,
    cells: normalizedCells,
    clipped: nativeProperty(output, "clipped"),
    clip: data.context.clip,
    columns: data.context.viewport.columns,
    fallbackReason: null,
    kind: "custom-surface",
    malformedTextClusters: nativeProperty(output, "malformedTextClusters"),
    nativeEvidence: nativeSnapshotEvidence(evidence, data.limits.maxOutputSpans),
    origin: data.context.origin,
    profile: data.context.profile,
    protocol: data.protocol,
    rows: data.context.viewport.rows,
    runs: normalizedRuns,
    status: "rendered",
  };
}

function safeToSorted<Value>(
  values: readonly Value[],
  compare: (left: Value, right: Value) => number,
): Value[] {
  return SAFE_ARRAY_TO_SORTED.call<readonly Value[], [typeof compare], Value[]>(values, compare);
}

function nativeSnapshotEvidence(
  evidence: NativeRecord,
  maximumSpans: number,
): Readonly<Record<string, unknown>> {
  return SAFE_OBJECT_FREEZE({
    columns: nativeProperty(evidence, "columns"),
    frameHash: nativeProperty(evidence, "frameHash"),
    profile: nativeProperty(evidence, "profile"),
    rows: nativeProperty(evidence, "rows"),
    spans: SAFE_OBJECT_FREEZE(
      mapArray(
        nativeRequiredArray(
          nativeProperty(evidence, "spans"),
          "native custom surface spans",
          maximumSpans,
        ),
        (value) => {
          const span = nativeRecord(value, "native custom surface span");
          return SAFE_OBJECT_FREEZE({
            column: nativeProperty(span, "column"),
            row: nativeProperty(span, "row"),
            text: nativeProperty(span, "text"),
            width: nativeProperty(span, "width"),
          });
        },
      ),
    ),
  });
}

function nativeVisualEntries(
  value: unknown,
  label: string,
  maximum: number,
): readonly NativeRecord[] {
  return mapArray(nativeRequiredArray(value, label, maximum), (entry) =>
    nativeRecord(entry, label),
  );
}

function mapArray<Value, Result>(
  values: readonly Value[],
  callback: (value: Value, index: number) => Result,
): readonly Result[] {
  const mapped: Result[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index];
    if (value === undefined) {
      throw new Error("the native custom surface array was sparse");
    }
    mapped.push(callback(value, index));
  }
  return mapped;
}

function nativeRequiredArray(value: unknown, label: string, maximum: number): readonly unknown[] {
  if (value === undefined) {
    throw new NativeCustomSurfaceBoundaryError(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      `a native custom surface ${label} array`,
      "missing",
      "repair the loaded native custom surface renderer and retry",
    );
  }
  return nativeArray(value, label, maximum);
}

function validateNativeTextBudget(
  entries: readonly NativeRecord[],
  limits: Readonly<{ readonly maxTextBytes: number; readonly maxTextUnits: number }>,
): void {
  let textBytes = 0;
  let textUnits = 0;
  for (const entry of entries) {
    const text = nativeProperty(entry, "text");
    if (typeof text !== "string") continue;
    textUnits += text.length;
    if (textUnits > limits.maxTextUnits) nativeLimit("custom surface native text units", textUnits);
    textBytes += TEXT_ENCODER.encode(text).byteLength;
    if (textBytes > limits.maxTextBytes) nativeLimit("custom surface native text bytes", textBytes);
  }
}

function validateNativeMalformedTextClusters(output: NativeRecord, maximum: number): void {
  const value = nativeProperty(output, "malformedTextClusters");
  if (
    typeof value === "number" &&
    SAFE_NUMBER_IS_SAFE_INTEGER(value) &&
    value >= 0 &&
    value > maximum
  ) {
    nativeLimit("native custom surface malformed text count", value);
  }
}

function nativeSnapshotEntry(entry: NativeRecord): Readonly<Record<string, unknown>> {
  const style = nativeProperty(entry, "style");
  const semanticOwner = nativeAlias(entry, "semanticOwner", "semantic_owner");
  const hitOwner = nativeAlias(entry, "hitOwner", "hit_owner");
  return SAFE_OBJECT_FREEZE({
    column: nativeProperty(entry, "column"),
    ...(hitOwner === undefined ? {} : { hitOwner }),
    row: nativeProperty(entry, "row"),
    ...(semanticOwner === undefined ? {} : { semanticOwner }),
    ...(style === undefined ? {} : { style: nativeSnapshotStyle(style) }),
    text: nativeProperty(entry, "text"),
    width: nativeProperty(entry, "width"),
  });
}

function nativeSnapshotStyle(value: unknown): Readonly<Record<string, unknown>> {
  const style = nativeRecord(value, "native custom surface style");
  const attributes = nativeProperty(style, "attributes");
  return SAFE_OBJECT_FREEZE({
    ...(attributes === undefined
      ? {}
      : {
          attributes: SAFE_OBJECT_FREEZE(
            nativeArray(attributes, "native custom surface style attributes", 5),
          ),
        }),
    ...(nativeProperty(style, "background") === undefined
      ? {}
      : { background: nativeProperty(style, "background") }),
    ...(nativeProperty(style, "foreground") === undefined
      ? {}
      : { foreground: nativeProperty(style, "foreground") }),
  });
}

function nativeAlias(record: NativeRecord, preferred: string, alternate: string): unknown {
  const preferredValue = nativeProperty(record, preferred);
  return preferredValue === undefined ? nativeProperty(record, alternate) : preferredValue;
}

function nativeRecord(value: unknown, label: string): NativeRecord {
  if (!isNativeRecord(value)) {
    throw new Error(`the native custom surface ${label} was not a plain object`);
  }
  return value;
}

function isNativeRecord(value: unknown): value is NativeRecord {
  return (
    value !== null &&
    typeof value === "object" &&
    !SAFE_ARRAY_IS_ARRAY(value) &&
    (SAFE_REFLECT_GET_PROTOTYPE_OF(value) === SAFE_OBJECT_PROTOTYPE ||
      SAFE_REFLECT_GET_PROTOTYPE_OF(value) === null)
  );
}

function nativeProperty(record: NativeRecord, key: string): unknown {
  const descriptor = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(record, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) {
    throw new Error(`the native custom surface ${key} was an accessor`);
  }
  return descriptor.value;
}

function nativeArray(value: unknown, label: string, maximum: number): readonly unknown[] {
  if (!SAFE_ARRAY_IS_ARRAY(value))
    throw new Error(`the native custom surface ${label} was not an array`);
  const length = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, "length");
  if (length === undefined || !("value" in length) || typeof length.value !== "number") {
    throw new Error(`the native custom surface ${label} length was not data`);
  }
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(length.value) || length.value < 0) {
    throw new Error(`the native custom surface ${label} length was unsafe`);
  }
  if (length.value > maximum) nativeLimit(label, length.value);
  const entries: unknown[] = [];
  for (let index = 0; index < length.value; index += 1) {
    const entry = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, String(index));
    if (entry === undefined || !("value" in entry)) {
      throw new Error(`the native custom surface ${label} was sparse`);
    }
    entries.push(entry.value);
  }
  return entries;
}

function nativeLimit(label: string, received: number): never {
  throw new NativeCustomSurfaceBoundaryError(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `${label} within the custom surface resource limit`,
    `${label}=${String(received)}`,
    "reduce the custom surface content or configured limit and retry",
  );
}

function nativeNumber(record: Readonly<Record<string, unknown>>, key: string): number {
  const value = record[key];
  return typeof value === "number" ? value : Number.NaN;
}

type NativeBoundaryCode =
  | "SYTUI_BOUNDARY_INVALID_UNICODE"
  | "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
  | "SYTUI_BOUNDARY_MALFORMED_VALUE"
  | "SYTUI_BOUNDARY_UNSAFE_NUMBER";

class NativeCustomSurfaceBoundaryError extends Error {
  readonly code: NativeBoundaryCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: NativeBoundaryCode, expected: string, received: string, remedy: string) {
    super(`${code}: ${received}`);
    this.name = "NativeCustomSurfaceBoundaryError";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

interface NativeBoundaryError {
  readonly code: NativeBoundaryCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;
}

function nativeCustomSurfaceFailure(cause: unknown): ContractResult<never> {
  const error = nativeBoundaryError(cause);
  return contractFailure({
    class: error.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
    code: error.code,
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
    expected: [error.expected],
    operation: "boundary.parse",
    received: [error.received],
    remedy: error.remedy,
  });
}

function nativeBoundaryError(cause: unknown): NativeBoundaryError {
  if (isNativeBoundaryError(cause)) return cause;
  return {
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    expected: "a bounded native custom surface snapshot",
    received: cause instanceof Error ? `<${cause.name}>` : "<unknown>",
    remedy: "repair the loaded native custom surface renderer and retry",
  };
}

function isNativeBoundaryError(value: unknown): value is NativeBoundaryError {
  const code = nativeOwnValue(value, "code");
  const expected = nativeOwnValue(value, "expected");
  const received = nativeOwnValue(value, "received");
  const remedy = nativeOwnValue(value, "remedy");
  return (
    (code === "SYTUI_BOUNDARY_INVALID_UNICODE" ||
      code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED" ||
      code === "SYTUI_BOUNDARY_MALFORMED_VALUE" ||
      code === "SYTUI_BOUNDARY_UNSAFE_NUMBER") &&
    typeof expected === "string" &&
    typeof received === "string" &&
    typeof remedy === "string"
  );
}

function nativeOwnValue(value: unknown, key: string): unknown {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    return undefined;
  }
  const descriptor = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(value, key);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}
