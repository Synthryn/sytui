import { contractSuccess, type ContractResult } from "@sytui/spec";

import { customSurfaceFailure, invalid, limit, unsafe } from "./custom-surface-errors.ts";
import { brandCustomSurfaceSnapshot } from "./custom-surface-admission.ts";
import { customSurfaceFallbackText } from "./custom-surface-fallback.ts";
import {
  normalizeCustomSurfaceNativeOutput,
  validateCustomSurfaceContent,
} from "./custom-surface-native.ts";
import type { StyleAttribute } from "./style.ts";
import {
  DEFAULT_UNICODE_PROFILE,
  isUnicodeProfileId,
  type UnicodeProfileId,
} from "./unicode-profile.ts";

const MAX_DIMENSION = 32_768;
const MAX_ALT_LENGTH = 16_384;
const MAX_DEFAULT_RUNS = 4_096;
const MAX_DEFAULT_CELLS = 65_536;
const MAX_DEFAULT_TEXT_UNITS = 1_000_000;
const MAX_DEFAULT_TEXT_BYTES = 4_194_304;
const MAX_DEFAULT_OUTPUT_SPANS = 65_536;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;

export const CUSTOM_SURFACE_DEFAULT_LIMITS = Object.freeze({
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
  readonly width?: number;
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

/** A span already measured and clipped by the native text pipeline. */
export interface CustomSurfaceNativeSpan {
  readonly column: number;
  readonly row: number;
  readonly text: string;
  readonly width: number;
}

/** Native-measured cell metadata returned by a host adapter. */
export interface CustomSurfaceNativeCell extends CustomSurfaceNativeSpan {
  readonly style?: CustomSurfaceStyle;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
}

/** Native-measured run metadata returned by a host adapter. */
export interface CustomSurfaceNativeRun extends CustomSurfaceNativeSpan {
  readonly style?: CustomSurfaceStyle;
  readonly semanticOwner?: string;
  readonly hitOwner?: string | null;
}

/** Native identity and viewport witness for one custom-surface render. */
export interface CustomSurfaceNativeEvidence {
  readonly authority: "native";
  readonly frameHash: string;
  readonly profile: UnicodeProfileId;
  readonly columns: number;
  readonly rows: number;
  readonly spans: readonly CustomSurfaceNativeSpan[];
}

/**
 * Native output supplied by a higher native session consumer. Coordinates are
 * surface-local and already account for the render context's origin and clip;
 * core does not measure, wrap, or synthesize visual cells.
 */
export interface CustomSurfaceNativeOutput {
  readonly evidence: CustomSurfaceNativeEvidence;
  readonly cells: readonly CustomSurfaceNativeCell[];
  readonly runs: readonly CustomSurfaceNativeRun[];
  readonly clipped: boolean;
  readonly malformedTextClusters: number;
}

/**
 * Higher-layer native seam for custom-surface visual admission. The callback
 * consumes the semantic descriptor and returns one bounded native witness.
 */
export type CustomSurfaceNativeAdmission = (
  content: CustomSurfaceContent,
  context: CustomSurfaceRenderContext,
) => CustomSurfaceNativeOutput;

export interface CustomSurfaceContent {
  readonly cells?: readonly CustomSurfaceCell[];
  readonly runs?: readonly CustomSurfaceRun[];
}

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

export interface CustomSurfaceSnapshotBinding {
  readonly alt: string;
  readonly protocol: string;
}

/** Scene-node IDs are the only lookup key; registration remains app-local. */
export type CustomSurfaceSnapshotMap =
  | ReadonlyMap<string, CustomSurfaceSnapshot>
  | Readonly<Record<string, CustomSurfaceSnapshot>>;

export {
  admitCustomSurfaceSnapshot,
  bindCustomSurfaceSnapshotDimensions,
} from "./custom-surface-admission.ts";

export interface CustomSurface<Slot> {
  readonly protocol: string;
  readonly fallbackText: string;
  readonly disposed: boolean;
  render(slot: Slot, options: CustomSurfaceRenderOptions): ContractResult<CustomSurfaceSnapshot>;
  fallback(options: CustomSurfaceRenderOptions): ContractResult<CustomSurfaceSnapshot>;
  dispose(): ContractResult<CustomSurfaceDisposalReceipt>;
}

export interface CustomSurfaceDisposalReceipt {
  readonly disposed: true;
  readonly callbackInvoked: boolean;
}

export interface CustomSurfaceOptions<Slot> {
  readonly protocol: string;
  readonly alt: string;
  readonly render: (slot: Slot, context: CustomSurfaceRenderContext) => CustomSurfaceContent;
  /** Converts extension content into native-measured output before admission. */
  readonly nativeAdmission?: CustomSurfaceNativeAdmission;
  readonly limits?: CustomSurfaceLimits;
  readonly onDispose?: () => void;
}

export function createCustomSurface<Slot>(
  options: CustomSurfaceOptions<Slot>,
): ContractResult<CustomSurface<Slot>> {
  try {
    validateOptions(options);
    const limits = normalizeLimits(options.limits);
    const protocol = options.protocol;
    const fallbackText = customSurfaceFallbackText(protocol, options.alt);
    let disposed = false;
    let callbackInvoked = false;
    let disposalResult: ContractResult<CustomSurfaceDisposalReceipt> | null = null;

    const surface: CustomSurface<Slot> = {
      get disposed(): boolean {
        return disposed;
      },
      fallbackText,
      protocol,
      render(slot, renderOptions): ContractResult<CustomSurfaceSnapshot> {
        if (disposed) {
          return fallbackSnapshot(protocol, options.alt, renderOptions, limits, "disposed");
        }
        try {
          const normalizedOptions = normalizeRenderOptions(renderOptions, limits);
          const context = Object.freeze({
            clip: normalizedOptions.clip,
            fallbackText,
            origin: normalizedOptions.origin,
            profile: normalizedOptions.profile,
            viewport: Object.freeze({
              columns: normalizedOptions.columns,
              rows: normalizedOptions.rows,
            }),
          });
          const content = options.render(slot, context);
          return contractSuccess(
            normalizeSnapshot(
              protocol,
              options.alt,
              normalizedOptions,
              content,
              context,
              options.nativeAdmission,
              limits,
            ),
          );
        } catch (cause: unknown) {
          return customSurfaceFailure(cause);
        }
      },
      fallback(renderOptions): ContractResult<CustomSurfaceSnapshot> {
        try {
          const normalizedOptions = normalizeRenderOptions(renderOptions, limits);
          return fallbackSnapshot(protocol, options.alt, normalizedOptions, limits, "explicit");
        } catch (cause: unknown) {
          return customSurfaceFailure(cause);
        }
      },
      dispose(): ContractResult<CustomSurfaceDisposalReceipt> {
        if (disposalResult !== null) return disposalResult;
        disposed = true;
        callbackInvoked = options.onDispose !== undefined;
        try {
          options.onDispose?.();
          disposalResult = contractSuccess(
            Object.freeze({ disposed: true, callbackInvoked }) as CustomSurfaceDisposalReceipt,
          );
        } catch (cause: unknown) {
          disposalResult = customSurfaceFailure(cause);
        }
        return disposalResult;
      },
    };
    return contractSuccess(Object.freeze(surface));
  } catch (cause: unknown) {
    return customSurfaceFailure(cause);
  }
}

export const createCustomSurfaceExtension = createCustomSurface;

function validateOptions<Slot>(options: CustomSurfaceOptions<Slot>): void {
  if (options === null || typeof options !== "object") {
    invalid("a custom surface options object", "non-object");
  }
  if (typeof options.protocol !== "string") {
    invalid("a string custom surface protocol", typeof options.protocol);
  }
  if (typeof options.alt !== "string") {
    invalid("a string custom surface alt text", typeof options.alt);
  }
  validateIdentifier(options.protocol, "custom surface protocol");
  if (options.alt.length < 1 || options.alt.length > MAX_ALT_LENGTH) {
    invalid(`alt text between 1 and ${MAX_ALT_LENGTH} characters`, options.alt);
  }
  if (typeof options.render !== "function")
    invalid("a custom surface render callback", "non-function");
  if (options.onDispose !== undefined && typeof options.onDispose !== "function") {
    invalid("a custom surface disposal callback", "non-function");
  }
  if (options.nativeAdmission !== undefined && typeof options.nativeAdmission !== "function") {
    invalid("a native custom surface admission callback", "non-function");
  }
}

function normalizeLimits(input: CustomSurfaceLimits | undefined): Required<CustomSurfaceLimits> {
  const limits = {
    maxCells: input?.maxCells ?? MAX_DEFAULT_CELLS,
    maxOutputSpans: input?.maxOutputSpans ?? MAX_DEFAULT_OUTPUT_SPANS,
    maxRuns: input?.maxRuns ?? MAX_DEFAULT_RUNS,
    maxTextBytes: input?.maxTextBytes ?? MAX_DEFAULT_TEXT_BYTES,
    maxTextUnits: input?.maxTextUnits ?? MAX_DEFAULT_TEXT_UNITS,
  };
  for (const [label, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) unsafe(label, value);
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
  return limits;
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
  return Object.freeze({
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

function normalizeSnapshot(
  protocol: string,
  alt: string,
  options: Readonly<{
    readonly clip: CustomSurfaceRect;
    readonly columns: number;
    readonly origin: CustomSurfacePoint;
    readonly profile: UnicodeProfileId;
    readonly rows: number;
  }>,
  content: CustomSurfaceContent,
  context: CustomSurfaceRenderContext,
  nativeAdmission: CustomSurfaceNativeAdmission | undefined,
  limits: Required<CustomSurfaceLimits>,
): CustomSurfaceSnapshot {
  validateCustomSurfaceContent(content, limits);
  if (nativeAdmission === undefined) {
    invalid("a native custom surface admission callback", "missing");
  }
  const native = nativeAdmission(content, context);
  return normalizeCustomSurfaceNativeOutput(protocol, alt, options, native, limits);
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
  if (!Number.isSafeInteger(value) || value < 0) unsafe(label, value);
  if (value > MAX_DIMENSION) limit(label, value);
  if (value > cellLimit) limit(label, value);
}

function validateCoordinate(value: number, label: string): void {
  if (!Number.isSafeInteger(value)) unsafe(label, value);
  if (Math.abs(value) > MAX_DIMENSION) limit(label, value);
}

function normalizePoint(value: CustomSurfacePoint, label: string): CustomSurfacePoint {
  if (value === null || typeof value !== "object") invalid(`a ${label} point`, "non-object");
  validateCoordinate(value.column, `${label} column`);
  validateCoordinate(value.row, `${label} row`);
  return Object.freeze({ column: value.column, row: value.row });
}

function normalizeRect(value: CustomSurfaceRect, label: string): CustomSurfaceRect {
  if (value === null || typeof value !== "object") invalid(`a ${label} rectangle`, "non-object");
  validateCoordinate(value.column, `${label} column`);
  validateCoordinate(value.row, `${label} row`);
  if (!Number.isSafeInteger(value.width) || value.width < 0) unsafe(`${label} width`, value.width);
  if (!Number.isSafeInteger(value.height) || value.height < 0)
    unsafe(`${label} height`, value.height);
  if (value.width > MAX_DIMENSION) limit(`${label} width`, value.width);
  if (value.height > MAX_DIMENSION) limit(`${label} height`, value.height);
  return Object.freeze({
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
  return Object.freeze({
    column: startColumn,
    height: Math.max(0, endRow - startRow),
    row: startRow,
    width: Math.max(0, endColumn - startColumn),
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
    const snapshot = Object.freeze({
      accessibleText: customSurfaceFallbackText(protocol, alt),
      alt,
      cells: Object.freeze([]),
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
      runs: Object.freeze([]),
      status: "fallback",
    });
    return contractSuccess(brandCustomSurfaceSnapshot(snapshot));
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
