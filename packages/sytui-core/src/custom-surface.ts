import type { ContractResult } from "@sytui/spec";

import { admitCustomSurfaceSnapshot } from "./custom-surface-admission.ts";
import { customSurfaceFailure, invalid, limit, unsafe } from "./custom-surface-errors.ts";
import { customSurfaceFallbackText } from "./custom-surface-fallback.ts";
import { normalizeCustomSurfaceContent } from "./custom-surface-native.ts";
import type { StyleAttribute } from "./style.ts";
import {
  DEFAULT_UNICODE_PROFILE,
  isUnicodeProfileId,
  type UnicodeProfileId,
} from "./unicode-profile.ts";

const SAFE_OBJECT_DEFINE_PROPERTY = Object.defineProperty;
const SAFE_OBJECT_FREEZE = Object.freeze;
const SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTORS = Object.getOwnPropertyDescriptors;
const SAFE_OBJECT_PROTOTYPE = Object.prototype;
const SAFE_NUMBER_IS_SAFE_INTEGER = Number.isSafeInteger;
const SAFE_REFLECT_GET_PROTOTYPE_OF = Reflect.getPrototypeOf;
const SAFE_REFLECT_OWN_KEYS = Reflect.ownKeys;

const MAX_DIMENSION = 32_768;
const MAX_ALT_LENGTH = 16_384;
const MAX_DEFAULT_RUNS = 4_096;
const MAX_DEFAULT_CELLS = 65_536;
const MAX_DEFAULT_TEXT_UNITS = 1_000_000;
const MAX_DEFAULT_TEXT_BYTES = 4_194_304;
const MAX_DEFAULT_OUTPUT_SPANS = 65_536;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;

export const CUSTOM_SURFACE_DEFAULT_LIMITS = SAFE_OBJECT_FREEZE({
  maxCells: MAX_DEFAULT_CELLS,
  maxOutputSpans: MAX_DEFAULT_OUTPUT_SPANS,
  maxRuns: MAX_DEFAULT_RUNS,
  maxTextBytes: MAX_DEFAULT_TEXT_BYTES,
  maxTextUnits: MAX_DEFAULT_TEXT_UNITS,
});

export interface CustomSurfaceLimits {
  readonly maxCells?: number;
  readonly maxOutputSpans?: number;
  readonly maxRuns?: number;
  readonly maxTextBytes?: number;
  readonly maxTextUnits?: number;
}

export interface CustomSurfaceStyle {
  readonly foreground?: string;
  readonly background?: string;
  readonly attributes?: readonly StyleAttribute[];
}

export interface CustomSurfaceCell {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly style?: CustomSurfaceStyle;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
}

export interface CustomSurfaceRun {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly wrap?: boolean;
  readonly style?: CustomSurfaceStyle;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
}

/** Native viewport and visual witness for one custom-surface render. */
export interface CustomSurfaceNativeEvidence {
  readonly frameHash: string;
  readonly profile: UnicodeProfileId;
  readonly columns: number;
  readonly rows: number;
  readonly spans: readonly CustomSurfaceNativeSpan[];
}

/** A visual span measured and clipped by the native text pipeline. */
export interface CustomSurfaceNativeSpan {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly width: number;
}

export interface CustomSurfaceContent {
  readonly cells?: readonly CustomSurfaceCell[];
  readonly runs?: readonly CustomSurfaceRun[];
}

export type CustomSurfaceSemanticContent = Readonly<{
  readonly cells: readonly CustomSurfaceCell[];
  readonly runs: readonly CustomSurfaceRun[];
}>;

export interface CustomSurfaceRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

export interface CustomSurfacePoint {
  readonly column: number;
  readonly row: number;
}

export interface CustomSurfaceRenderOptions {
  readonly columns: number;
  readonly rows: number;
  readonly clip?: CustomSurfaceRect;
  readonly origin?: CustomSurfacePoint;
  readonly profile?: UnicodeProfileId;
}

export interface CustomSurfaceRenderContext {
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly clip: CustomSurfaceRect;
  readonly origin: CustomSurfacePoint;
  readonly profile: UnicodeProfileId;
  readonly fallbackText: string;
}

/**
 * Immutable semantic work item handed to a host-owned native renderer.
 * Coordinates, text, style, and ownership remain semantic input; native code
 * is responsible for measurement, wrapping, clipping, and visual spans.
 */
export interface CustomSurfaceRenderDescriptor {
  readonly kind: "custom-surface-render";
  readonly protocol: string;
  readonly alt: string;
  readonly content: CustomSurfaceSemanticContent;
  readonly context: CustomSurfaceRenderContext;
  readonly limits: Readonly<Required<CustomSurfaceLimits>>;
}

export interface CustomSurfaceRenderedCell {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly width: number;
  readonly style: CustomSurfaceResolvedStyle;
  readonly semanticOwner: string;
  readonly hitOwner: string | null;
}

export interface CustomSurfaceRenderedRun {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly width: number;
  readonly style: CustomSurfaceResolvedStyle;
  readonly semanticOwner: string;
  readonly hitOwner: string | null;
}

export interface CustomSurfaceResolvedStyle {
  readonly foreground: string;
  readonly background: string;
  readonly attributes: readonly StyleAttribute[];
}

export interface CustomSurfaceSnapshot {
  readonly kind: "custom-surface";
  readonly status: "fallback" | "rendered";
  readonly fallbackReason: "disposed" | "explicit" | null;
  readonly protocol: string;
  readonly profile: UnicodeProfileId;
  readonly alt: string;
  readonly accessibleText: string;
  readonly columns: number;
  readonly rows: number;
  readonly clip: CustomSurfaceRect;
  readonly origin: CustomSurfacePoint;
  readonly cells: readonly CustomSurfaceRenderedCell[];
  readonly runs: readonly CustomSurfaceRenderedRun[];
  readonly clipped: boolean;
  readonly malformedTextClusters: number;
  readonly nativeEvidence: CustomSurfaceNativeEvidence | null;
}

/** Scene-node IDs are the only lookup key; registration remains app-local. */
export type CustomSurfaceSnapshotMap =
  | ReadonlyMap<string, CustomSurfaceSnapshot>
  | Readonly<Record<string, CustomSurfaceSnapshot>>;

export interface CustomSurface<Slot> {
  readonly protocol: string;
  readonly fallbackText: string;
  readonly disposed: boolean;
  render(
    slot: Slot,
    options: CustomSurfaceRenderOptions,
  ): ContractResult<CustomSurfaceRenderDescriptor | CustomSurfaceSnapshot>;
  fallback(options: CustomSurfaceRenderOptions): ContractResult<CustomSurfaceSnapshot>;
  dispose(): ContractResult<CustomSurfaceDisposalReceipt>;
}

export interface CustomSurfaceDisposalReceipt {
  readonly disposed: true;
  readonly callbackInvoked: boolean;
}

export type CustomSurfaceRenderResult = CustomSurfaceRenderDescriptor | CustomSurfaceSnapshot;

export interface CustomSurfaceOptions<Slot> {
  readonly protocol: string;
  readonly alt: string;
  readonly render: (slot: Slot, context: CustomSurfaceRenderContext) => CustomSurfaceContent;
  readonly limits?: CustomSurfaceLimits;
  readonly onDispose?: () => void;
}

const NATIVE_SURFACE_ADMISSION = Symbol("sytui.nativeCustomSurfaceAdmission");

interface NativeSurfaceAdmission {
  readonly admit: (input: unknown, receipt: unknown) => CustomSurfaceSnapshot;
  readonly prepare: () => object;
}

interface CapturedCustomSurfaceOptions<Slot> {
  readonly alt: string;
  readonly limits: Readonly<Required<CustomSurfaceLimits>>;
  readonly onDispose: (() => void) | undefined;
  readonly protocol: string;
  readonly render: (slot: Slot, context: CustomSurfaceRenderContext) => CustomSurfaceContent;
}

type DataDescriptorRecord = Readonly<Record<PropertyKey, PropertyDescriptor>>;
type DataPropertyDescriptor = Omit<PropertyDescriptor, "value"> & { readonly value: unknown };

export function createCustomSurface<Slot>(
  options: CustomSurfaceOptions<Slot>,
): ContractResult<CustomSurface<Slot>> {
  try {
    const capturedOptions = captureOptions(options);
    const { alt, limits, protocol } = capturedOptions;
    const fallbackText = customSurfaceFallbackText(protocol, alt);
    let disposed = false;
    let callbackInvoked = false;
    let disposalResult: ContractResult<CustomSurfaceDisposalReceipt> | null = null;

    const surface: CustomSurface<Slot> = {
      get disposed(): boolean {
        return disposed;
      },
      fallbackText,
      protocol,
      render(
        slot,
        renderOptions,
      ): ContractResult<CustomSurfaceRenderDescriptor | CustomSurfaceSnapshot> {
        if (disposed) {
          return fallbackSnapshot(protocol, alt, renderOptions, limits, "disposed");
        }
        try {
          const normalizedOptions = normalizeRenderOptions(renderOptions, limits);
          const context = SAFE_OBJECT_FREEZE({
            clip: normalizedOptions.clip,
            fallbackText,
            origin: normalizedOptions.origin,
            profile: normalizedOptions.profile,
            viewport: SAFE_OBJECT_FREEZE({
              columns: normalizedOptions.columns,
              rows: normalizedOptions.rows,
            }),
          });
          const content = capturedOptions.render(slot, context);
          return customSurfaceSuccess(
            normalizeRenderDescriptor(protocol, alt, content, context, limits),
          );
        } catch (cause: unknown) {
          return customSurfaceFailure(cause);
        }
      },
      fallback(renderOptions): ContractResult<CustomSurfaceSnapshot> {
        try {
          const normalizedOptions = normalizeRenderOptions(renderOptions, limits);
          return fallbackSnapshot(protocol, alt, normalizedOptions, limits, "explicit");
        } catch (cause: unknown) {
          return customSurfaceFailure(cause);
        }
      },
      dispose(): ContractResult<CustomSurfaceDisposalReceipt> {
        if (disposalResult !== null) return disposalResult;
        disposed = true;
        try {
          callbackInvoked = capturedOptions.onDispose !== undefined;
          capturedOptions.onDispose?.();
          disposalResult = customSurfaceSuccess(
            SAFE_OBJECT_FREEZE({ disposed: true, callbackInvoked }) as CustomSurfaceDisposalReceipt,
          );
        } catch (cause: unknown) {
          disposalResult = customSurfaceFailure(cause);
        }
        return disposalResult;
      },
    };
    return customSurfaceSuccess(SAFE_OBJECT_FREEZE(surface));
  } catch (cause: unknown) {
    return customSurfaceFailure(cause);
  }
}

export const createCustomSurfaceExtension = createCustomSurface;

function captureOptions<Slot>(
  options: CustomSurfaceOptions<Slot>,
): CapturedCustomSurfaceOptions<Slot> {
  const descriptors = captureDataDescriptors(options, "custom surface options");
  const protocol = requiredCapturedString(descriptors, "protocol", "custom surface protocol");
  const alt = requiredCapturedString(descriptors, "alt", "custom surface alt text");
  validateIdentifier(protocol, "custom surface protocol");
  if (alt.length < 1 || alt.length > MAX_ALT_LENGTH) {
    invalid(`alt text between 1 and ${MAX_ALT_LENGTH} characters`, alt);
  }
  const renderValue = requiredCapturedValue(
    descriptors,
    "render",
    "custom surface render callback",
  );
  if (!isRenderCallback<Slot>(renderValue)) {
    invalid("a custom surface render callback", "non-function");
  }
  const onDisposeValue = optionalCapturedValue(descriptors, "onDispose");
  if (onDisposeValue !== undefined && !isDisposeCallback(onDisposeValue)) {
    invalid("a custom surface disposal callback", "non-function");
  }
  const limits = normalizeLimits(optionalCapturedValue(descriptors, "limits"));
  return SAFE_OBJECT_FREEZE({
    alt,
    limits,
    onDispose: onDisposeValue,
    protocol,
    render: renderValue,
  });
}

function captureDataDescriptors(value: unknown, label: string): DataDescriptorRecord {
  if (value === null || typeof value !== "object") {
    invalid(`a plain object for ${label}`, value === null ? "null" : typeof value);
  }

  const prototype = SAFE_REFLECT_GET_PROTOTYPE_OF(value);
  if (prototype !== SAFE_OBJECT_PROTOTYPE && prototype !== null) {
    invalid(`a plain object for ${label}`, "non-plain object");
  }

  const descriptors = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTORS(value);
  for (const key of SAFE_REFLECT_OWN_KEYS(descriptors)) {
    const descriptor = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(descriptors, key);
    if (!isDataPropertyDescriptor(descriptor)) {
      invalid(`data properties for ${label}`, "accessor");
    }
    const sourceDescriptor = descriptor.value;
    if (
      !isDataPropertyDescriptor(sourceDescriptor) ||
      sourceDescriptor.get !== undefined ||
      sourceDescriptor.set !== undefined
    ) {
      invalid(`data properties for ${label}`, "accessor");
    }
  }
  return descriptors;
}

function requiredCapturedString(
  descriptors: DataDescriptorRecord,
  key: string,
  label: string,
): string {
  const value = requiredCapturedValue(descriptors, key, label);
  if (typeof value !== "string") invalid(`a string ${label}`, typeof value);
  return value;
}

function requiredCapturedValue(
  descriptors: DataDescriptorRecord,
  key: string,
  label: string,
): unknown {
  const value = optionalCapturedValue(descriptors, key);
  if (value === undefined) invalid(`a ${label}`, "missing");
  return value;
}

function optionalCapturedValue(descriptors: DataDescriptorRecord, key: string): unknown {
  const descriptor = SAFE_OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(descriptors, key);
  if (!isDataPropertyDescriptor(descriptor)) return undefined;
  const sourceDescriptor = descriptor.value;
  return isDataPropertyDescriptor(sourceDescriptor) ? sourceDescriptor.value : undefined;
}

function normalizeLimits(input: unknown): Readonly<Required<CustomSurfaceLimits>> {
  const descriptors =
    input === undefined || input === null
      ? null
      : captureDataDescriptors(input, "custom surface limits");
  const limits = {
    maxCells: capturedLimit(descriptors, "maxCells", MAX_DEFAULT_CELLS),
    maxOutputSpans: capturedLimit(descriptors, "maxOutputSpans", MAX_DEFAULT_OUTPUT_SPANS),
    maxRuns: capturedLimit(descriptors, "maxRuns", MAX_DEFAULT_RUNS),
    maxTextBytes: capturedLimit(descriptors, "maxTextBytes", MAX_DEFAULT_TEXT_BYTES),
    maxTextUnits: capturedLimit(descriptors, "maxTextUnits", MAX_DEFAULT_TEXT_UNITS),
  };
  for (const label of [
    "maxCells",
    "maxOutputSpans",
    "maxRuns",
    "maxTextBytes",
    "maxTextUnits",
  ] as const) {
    const value = limits[label];
    if (!SAFE_NUMBER_IS_SAFE_INTEGER(value) || value < 1) unsafe(label, value);
  }
  if (limits.maxCells > MAX_DEFAULT_CELLS) limit("custom surface cells", limits.maxCells);
  if (limits.maxRuns > MAX_DEFAULT_RUNS) limit("custom surface runs", limits.maxRuns);
  if (limits.maxOutputSpans > MAX_DEFAULT_OUTPUT_SPANS) {
    limit("custom surface output spans", limits.maxOutputSpans);
  }
  if (limits.maxTextUnits > MAX_DEFAULT_TEXT_UNITS) {
    limit("custom surface text units", limits.maxTextUnits);
  }
  if (limits.maxTextBytes > MAX_DEFAULT_TEXT_BYTES) {
    limit("custom surface text bytes", limits.maxTextBytes);
  }
  return SAFE_OBJECT_FREEZE(limits);
}

function capturedLimit(
  descriptors: DataDescriptorRecord | null,
  key: string,
  defaultValue: number,
): number {
  const value = descriptors === null ? undefined : optionalCapturedValue(descriptors, key);
  if (value === undefined || value === null) return defaultValue;
  if (typeof value !== "number") unsafe(key, Number.NaN);
  return value;
}

function customSurfaceSuccess<Value>(value: Value): ContractResult<Value> {
  return SAFE_OBJECT_FREEZE({ ok: true, value });
}

function isDataPropertyDescriptor(value: unknown): value is DataPropertyDescriptor {
  return value !== null && typeof value === "object" && "value" in value;
}

function isDisposeCallback(value: unknown): value is () => void {
  return typeof value === "function";
}

function isRenderCallback<Slot>(
  value: unknown,
): value is ((slot: Slot, context: CustomSurfaceRenderContext) => CustomSurfaceContent) &
  ((slot: Slot) => CustomSurfaceContent) {
  return typeof value === "function";
}

function normalizeRenderOptions(
  options: CustomSurfaceRenderOptions,
  limits: Required<CustomSurfaceLimits>,
): NormalizedRenderOptions {
  if (options === null || typeof options !== "object") {
    invalid("custom surface render options", "non-object");
  }
  validateDimension(options.columns, "custom surface columns", limits.maxCells);
  validateDimension(options.rows, "custom surface rows", limits.maxCells);
  const origin = normalizePoint(options.origin ?? { column: 0, row: 0 }, "surface origin");
  const requestedClip = options.clip ?? {
    column: 0,
    height: options.rows,
    row: 0,
    width: options.columns,
  };
  const clip = normalizeRect(requestedClip, "surface clip");
  const intersected = intersectRect(clip, {
    column: 0,
    row: 0,
    width: options.columns,
    height: options.rows,
  });
  return SAFE_OBJECT_FREEZE({
    clip: intersected,
    columns: options.columns,
    origin,
    profile: normalizeProfile(options.profile),
    rows: options.rows,
  });
}

interface NormalizedRenderOptions {
  readonly clip: CustomSurfaceRect;
  readonly columns: number;
  readonly origin: CustomSurfacePoint;
  readonly profile: UnicodeProfileId;
  readonly rows: number;
}

function normalizeRenderDescriptor(
  protocol: string,
  alt: string,
  content: CustomSurfaceContent,
  context: CustomSurfaceRenderContext,
  limits: Required<CustomSurfaceLimits>,
): CustomSurfaceRenderDescriptor {
  const normalizedContent = normalizeCustomSurfaceContent(content, limits);
  const nativeToken = SAFE_OBJECT_FREEZE({});
  const admission: NativeSurfaceAdmission = SAFE_OBJECT_FREEZE({
    admit: (input: unknown, receipt: unknown): CustomSurfaceSnapshot =>
      admitCustomSurfaceSnapshot(input, { alt, protocol }, receipt, nativeToken),
    prepare: (): object => nativeToken,
  });
  const descriptor: CustomSurfaceRenderDescriptor = {
    alt,
    content: normalizedContent,
    context,
    kind: "custom-surface-render",
    limits: SAFE_OBJECT_FREEZE(limits),
    protocol,
  };
  SAFE_OBJECT_DEFINE_PROPERTY(descriptor, NATIVE_SURFACE_ADMISSION, {
    configurable: false,
    enumerable: false,
    value: admission,
    writable: false,
  });
  return SAFE_OBJECT_FREEZE(descriptor);
}

function normalizeProfile(value: UnicodeProfileId | undefined): UnicodeProfileId {
  const profile = value ?? DEFAULT_UNICODE_PROFILE;
  if (!isUnicodeProfileId(profile)) invalid("a supported native Unicode profile", String(profile));
  return profile;
}

function validateIdentifier(value: string, label: string): void {
  if (typeof value !== "string" || !IDENTIFIER_PATTERN.test(value)) {
    invalid(`a safe ${label}`, value);
  }
}

function validateDimension(value: number, label: string, cellLimit: number): void {
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(value) || value < 0) unsafe(label, value);
  if (value > MAX_DIMENSION) limit(label, value);
  if (value > cellLimit) limit(label, value);
}

function validateCoordinate(value: number, label: string): void {
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(value)) unsafe(label, value);
  if (Math.abs(value) > MAX_DIMENSION) limit(label, value);
}

function normalizePoint(value: CustomSurfacePoint, label: string): CustomSurfacePoint {
  if (value === null || typeof value !== "object") invalid(`a ${label} point`, "non-object");
  validateCoordinate(value.column, `${label} column`);
  validateCoordinate(value.row, `${label} row`);
  return SAFE_OBJECT_FREEZE({ column: value.column, row: value.row });
}

function normalizeRect(value: CustomSurfaceRect, label: string): CustomSurfaceRect {
  if (value === null || typeof value !== "object") invalid(`a ${label} rectangle`, "non-object");
  validateCoordinate(value.column, `${label} column`);
  validateCoordinate(value.row, `${label} row`);
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(value.width) || value.width < 0)
    unsafe(`${label} width`, value.width);
  if (!SAFE_NUMBER_IS_SAFE_INTEGER(value.height) || value.height < 0)
    unsafe(`${label} height`, value.height);
  if (value.width > MAX_DIMENSION) limit(`${label} width`, value.width);
  if (value.height > MAX_DIMENSION) limit(`${label} height`, value.height);
  return SAFE_OBJECT_FREEZE({
    column: value.column,
    height: value.height,
    row: value.row,
    width: value.width,
  });
}

function intersectRect(left: CustomSurfaceRect, right: CustomSurfaceRect): CustomSurfaceRect {
  const startColumn = Math.max(left.column, right.column);
  const startRow = Math.max(left.row, right.row);
  const endColumn = Math.min(left.column + left.width, right.column + right.width);
  const endRow = Math.min(left.row + left.height, right.row + right.height);
  const width = Math.max(0, endColumn - startColumn);
  const height = Math.max(0, endRow - startRow);
  return SAFE_OBJECT_FREEZE({
    column: width === 0 ? Math.min(startColumn, right.column + right.width) : startColumn,
    height,
    row: height === 0 ? Math.min(startRow, right.row + right.height) : startRow,
    width,
  });
}

function fallbackSnapshot(
  protocol: string,
  alt: string,
  options:
    | CustomSurfaceRenderOptions
    | Readonly<{
        readonly clip: CustomSurfaceRect;
        readonly columns: number;
        readonly origin: CustomSurfacePoint;
        readonly profile: UnicodeProfileId;
        readonly rows: number;
      }>,
  limits: Required<CustomSurfaceLimits>,
  reason: "disposed" | "explicit",
): ContractResult<CustomSurfaceSnapshot> {
  try {
    const normalized: NormalizedRenderOptions = isNormalizedRenderOptions(options)
      ? options
      : normalizeRenderOptions(options, limits);
    const snapshot = SAFE_OBJECT_FREEZE({
      accessibleText: customSurfaceFallbackText(protocol, alt),
      alt,
      cells: SAFE_OBJECT_FREEZE([]),
      clipped: false,
      clip: normalized.clip,
      columns: normalized.columns,
      fallbackReason: reason,
      kind: "custom-surface",
      malformedTextClusters: 0,
      nativeEvidence: null,
      origin: normalized.origin,
      profile: normalized.profile,
      protocol,
      rows: normalized.rows,
      runs: SAFE_OBJECT_FREEZE([]),
      status: "fallback",
    });
    return customSurfaceSuccess(snapshot);
  } catch (cause: unknown) {
    return customSurfaceFailure(cause);
  }
}

function isNormalizedRenderOptions(
  options: CustomSurfaceRenderOptions | NormalizedRenderOptions,
): options is NormalizedRenderOptions {
  return (
    "clip" in options &&
    "origin" in options &&
    "profile" in options &&
    options.clip !== undefined &&
    options.origin !== undefined &&
    options.profile !== undefined
  );
}
