import {
  type CustomSurfaceRenderDescriptor,
  type CustomSurfaceSnapshot,
  type CustomSurfaceStyle,
} from "@sytui/core";
import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  type ContractResult,
} from "@sytui/spec";

import {
  NativeLoaderError,
  isLoadedNativeSession,
  type NativeCustomSurfaceCell,
  type NativeCustomSurfaceRenderRequest,
  type NativeCustomSurfaceRun,
  type NativeCustomSurfaceStyle,
  type NativeSessionHandle,
} from "./native.ts";
import {
  bindNativeCustomSurfaceRequestToken,
  type NativeCustomSurfaceReceiptOperation,
} from "./native-custom-surface-private.ts";

const NATIVE_SURFACE_ADMISSION_DESCRIPTION = "sytui.nativeCustomSurfaceAdmission";

interface NativeSurfaceAdmission {
  readonly admit: (input: unknown, receipt: unknown) => CustomSurfaceSnapshot;
  readonly prepare: () => object;
}

/** Convert a core render descriptor into the native session request shape. */
export function nativeCustomSurfaceRequest(
  descriptor: CustomSurfaceRenderDescriptor,
): NativeCustomSurfaceRenderRequest {
  const request = Object.freeze({
    alt: descriptor.alt,
    cells: Object.freeze(descriptor.content.cells.map(nativeCell)),
    clip: Object.freeze({ ...descriptor.context.clip }),
    columns: descriptor.context.viewport.columns,
    limits: Object.freeze({
      maxCells: descriptor.limits.maxCells,
      maxOutputSpans: descriptor.limits.maxOutputSpans,
      maxRuns: descriptor.limits.maxRuns,
      maxTextBytes: descriptor.limits.maxTextBytes,
      maxTextUnits: descriptor.limits.maxTextUnits,
    }),
    origin: Object.freeze({ ...descriptor.context.origin }),
    profile: descriptor.context.profile,
    protocol: descriptor.protocol,
    rows: descriptor.context.viewport.rows,
    runs: Object.freeze(descriptor.content.runs.map(nativeRun)),
  });
  bindNativeCustomSurfaceRequestToken(request, nativeSurfaceAdmission(descriptor).prepare());
  return request;
}

/** Admit a receipt issued by a loaded native session into a core snapshot. */
export function admitNativeCustomSurfaceReceipt(
  session: Pick<NativeSessionHandle, "isDisposed" | "renderCustomSurface">,
  descriptor: CustomSurfaceRenderDescriptor,
  receipt: unknown,
): ContractResult<CustomSurfaceSnapshot> {
  assertLoadedNativeSession(session);
  const request = nativeCustomSurfaceRequest(descriptor);
  const render = session.renderCustomSurface;
  if (render === undefined) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the loaded native session does not support custom surfaces",
    );
  }
  if (session.isDisposed()) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the native session is already disposed",
    );
  }
  const operation: NativeCustomSurfaceReceiptOperation = Object.freeze({
    kind: "native-custom-surface-receipt",
    receipt,
    request,
  });
  const output = render(operation);
  try {
    return contractSuccess(
      nativeSurfaceAdmission(descriptor).admit(
        nativeCustomSurfaceSnapshot(descriptor, output),
        receipt,
      ),
    );
  } catch (cause: unknown) {
    return nativeCustomSurfaceFailure(cause);
  }
}

function nativeSurfaceAdmission(descriptor: CustomSurfaceRenderDescriptor): NativeSurfaceAdmission {
  for (const symbol of Object.getOwnPropertySymbols(descriptor)) {
    if (symbol.description !== NATIVE_SURFACE_ADMISSION_DESCRIPTION) continue;
    const value = nativeSurfaceOwnValue(descriptor, symbol);
    if (isNativeSurfaceAdmission(value)) return value;
  }
  throw new NativeLoaderError(
    "SYTUI_NATIVE_API_UNSUPPORTED",
    "custom surface descriptor has no native admission capability",
  );
}

function isNativeSurfaceAdmission(value: unknown): value is NativeSurfaceAdmission {
  if (value === null || typeof value !== "object") return false;
  const admit = nativeSurfaceOwnValue(value, "admit");
  const prepare = nativeSurfaceOwnValue(value, "prepare");
  return typeof admit === "function" && typeof prepare === "function";
}

function nativeSurfaceOwnValue(value: object, key: PropertyKey): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor === undefined || !("value" in descriptor) ? undefined : descriptor.value;
}

/** Render and admit one custom surface through the loaded native session. */
export function renderNativeCustomSurface(
  session: Pick<NativeSessionHandle, "isDisposed" | "renderCustomSurface">,
  descriptor: CustomSurfaceRenderDescriptor,
): ContractResult<CustomSurfaceSnapshot> {
  assertLoadedNativeSession(session);
  const render = session.renderCustomSurface;
  if (render === undefined) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the loaded native session does not support custom surfaces",
    );
  }
  return admitNativeCustomSurfaceReceipt(
    session,
    descriptor,
    render(nativeCustomSurfaceRequest(descriptor)),
  );
}

function assertLoadedNativeSession(
  session: Pick<NativeSessionHandle, "isDisposed" | "renderCustomSurface">,
): asserts session is NativeSessionHandle {
  if (!isLoadedNativeSession(session)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "custom surface helpers require a session created by the loaded native binding",
    );
  }
}

function nativeCell(
  cell: CustomSurfaceRenderDescriptor["content"]["cells"][number],
): NativeCustomSurfaceCell {
  return Object.freeze({
    column: cell.column,
    row: cell.row,
    text: cell.text,
    textUtf16: Object.freeze(encodeUtf16(cell.text)),
    ...(cell.hitOwner === undefined ? {} : { hitOwner: cell.hitOwner }),
    ...(cell.semanticOwner === undefined ? {} : { semanticOwner: cell.semanticOwner }),
    ...(cell.style === undefined ? {} : { style: nativeStyle(cell.style) }),
  });
}

function nativeRun(
  run: CustomSurfaceRenderDescriptor["content"]["runs"][number],
): NativeCustomSurfaceRun {
  return Object.freeze({
    column: run.column,
    row: run.row,
    text: run.text,
    textUtf16: Object.freeze(encodeUtf16(run.text)),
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
  return Object.freeze({
    attributes: Object.freeze(style.attributes === undefined ? [] : [...style.attributes]),
    ...(style.background === undefined ? {} : { background: style.background }),
    ...(style.foreground === undefined ? {} : { foreground: style.foreground }),
  });
}

interface NativeRecord {
  readonly [key: string]: unknown;
}

const TEXT_ENCODER = new TextEncoder();

/** Convert one verified host receipt into the core's generic snapshot input. */
function nativeCustomSurfaceSnapshot(
  descriptor: CustomSurfaceRenderDescriptor,
  value: unknown,
): Readonly<Record<string, unknown>> {
  const output = nativeRecord(value, "native custom surface output");
  const cells = nativeVisualEntries(
    nativeProperty(output, "cells"),
    "native custom surface cells",
    descriptor.limits.maxOutputSpans,
  );
  const runs = nativeVisualEntries(
    nativeProperty(output, "runs"),
    "native custom surface runs",
    descriptor.limits.maxOutputSpans,
  );
  if (cells.length + runs.length > descriptor.limits.maxOutputSpans) {
    nativeLimit("custom surface output spans", cells.length + runs.length);
  }
  validateNativeTextBudget([...cells, ...runs], descriptor.limits);
  validateNativeMalformedTextClusters(output, descriptor.limits.maxTextUnits);
  const evidence = nativeRecord(
    nativeProperty(output, "evidence"),
    "native custom surface evidence",
  );
  const normalizedCells = cells.map((entry) => nativeSnapshotEntry(entry));
  const normalizedRuns = runs.map((entry) => nativeSnapshotEntry(entry));
  const allEntries = [...normalizedCells, ...normalizedRuns];
  const accessibleText = allEntries
    .toSorted(
      (left, right) =>
        nativeNumber(left, "row") - nativeNumber(right, "row") ||
        nativeNumber(left, "column") - nativeNumber(right, "column"),
    )
    .map((entry) => (typeof entry.text === "string" ? entry.text : ""))
    .join("");
  return {
    accessibleText: accessibleText.length > 0 ? accessibleText : descriptor.context.fallbackText,
    alt: descriptor.alt,
    cells: normalizedCells,
    clipped: nativeProperty(output, "clipped"),
    clip: descriptor.context.clip,
    columns: descriptor.context.viewport.columns,
    fallbackReason: null,
    kind: "custom-surface",
    malformedTextClusters: nativeProperty(output, "malformedTextClusters"),
    nativeEvidence: nativeSnapshotEvidence(evidence, descriptor.limits.maxOutputSpans),
    origin: descriptor.context.origin,
    profile: descriptor.context.profile,
    protocol: descriptor.protocol,
    rows: descriptor.context.viewport.rows,
    runs: normalizedRuns,
    status: "rendered",
  };
}

function nativeSnapshotEvidence(
  evidence: NativeRecord,
  maximumSpans: number,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    columns: nativeProperty(evidence, "columns"),
    frameHash: nativeProperty(evidence, "frameHash"),
    profile: nativeProperty(evidence, "profile"),
    rows: nativeProperty(evidence, "rows"),
    spans: Object.freeze(
      nativeRequiredArray(
        nativeProperty(evidence, "spans"),
        "native custom surface spans",
        maximumSpans,
      ).map((value) => {
        const span = nativeRecord(value, "native custom surface span");
        return Object.freeze({
          column: nativeProperty(span, "column"),
          row: nativeProperty(span, "row"),
          text: nativeProperty(span, "text"),
          width: nativeProperty(span, "width"),
        });
      }),
    ),
  });
}

function nativeVisualEntries(
  value: unknown,
  label: string,
  maximum: number,
): readonly NativeRecord[] {
  return nativeRequiredArray(value, label, maximum).map((entry) => nativeRecord(entry, label));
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
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value > maximum) {
    nativeLimit("native custom surface malformed text count", value);
  }
}

function nativeSnapshotEntry(entry: NativeRecord): Readonly<Record<string, unknown>> {
  const style = nativeProperty(entry, "style");
  const semanticOwner = nativeAlias(entry, "semanticOwner", "semantic_owner");
  const hitOwner = nativeAlias(entry, "hitOwner", "hit_owner");
  return Object.freeze({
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
  return Object.freeze({
    ...(attributes === undefined
      ? {}
      : {
          attributes: Object.freeze(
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
    !Array.isArray(value) &&
    (Reflect.getPrototypeOf(value) === Object.prototype || Reflect.getPrototypeOf(value) === null)
  );
}

function nativeProperty(record: NativeRecord, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) {
    throw new Error(`the native custom surface ${key} was an accessor`);
  }
  return descriptor.value;
}

function nativeArray(value: unknown, label: string, maximum: number): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`the native custom surface ${label} was not an array`);
  const length = Object.getOwnPropertyDescriptor(value, "length");
  if (length === undefined || !("value" in length) || typeof length.value !== "number") {
    throw new Error(`the native custom surface ${label} length was not data`);
  }
  if (!Number.isSafeInteger(length.value) || length.value < 0) {
    throw new Error(`the native custom surface ${label} length was unsafe`);
  }
  if (length.value > maximum) nativeLimit(label, length.value);
  const entries: unknown[] = [];
  for (let index = 0; index < length.value; index += 1) {
    const entry = Object.getOwnPropertyDescriptor(value, String(index));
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
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor !== undefined && "value" in descriptor ? descriptor.value : undefined;
}
