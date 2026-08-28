import { contractSuccess, type ContractResult } from "@sytui/spec";

import { customSurfaceFailure, invalid, limit, unsafe } from "./custom-surface-errors.ts";
import { brandCustomSurfaceSnapshot } from "./custom-surface-admission.ts";
import { customSurfaceFallbackText } from "./custom-surface-fallback.ts";
import {
  normalizeCustomSurfaceNativeOutput,
  normalizeCustomSurfaceContent,
} from "./custom-surface-native.ts";
import {
  consumeCustomSurfaceNativeReceipt,
  type CustomSurfaceNativeReceipt,
} from "./custom-surface-receipt.ts";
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

/** Native identity and viewport witness for one custom-surface render. */
export interface CustomSurfaceNativeEvidence {
  readonly authority: "native";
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

export type { CustomSurfaceNativeReceipt } from "./custom-surface-receipt.ts";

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
      render(
        slot,
        renderOptions,
      ): ContractResult<CustomSurfaceRenderDescriptor | CustomSurfaceSnapshot> {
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
            normalizeRenderDescriptor(protocol, options.alt, content, context, limits),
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

/**
 * Admit one receipt returned by a host-owned native custom-surface renderer.
 * The core never invokes a caller-provided renderer for visual output; this
 * boundary is used after the host has correlated the receipt to its native
 * session and render descriptor.
 */
export function admitCustomSurfaceNativeReceipt(
  descriptor: CustomSurfaceRenderDescriptor,
  receipt: CustomSurfaceNativeReceipt,
): ContractResult<CustomSurfaceSnapshot> {
  try {
    return contractSuccess(
      normalizeCustomSurfaceNativeOutput(
        descriptor.protocol,
        descriptor.alt,
        {
          clip: descriptor.context.clip,
          columns: descriptor.context.viewport.columns,
          origin: descriptor.context.origin,
          profile: descriptor.context.profile,
          rows: descriptor.context.viewport.rows,
        },
        consumeCustomSurfaceNativeReceipt(receipt),
        descriptor.limits,
      ),
    );
  } catch (cause: unknown) {
    return customSurfaceFailure(cause);
  }
}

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

function normalizeRenderDescriptor(
  protocol: string,
  alt: string,
  content: CustomSurfaceContent,
  context: CustomSurfaceRenderContext,
  limits: Required<CustomSurfaceLimits>,
): CustomSurfaceRenderDescriptor {
  const normalizedContent = normalizeCustomSurfaceContent(content, limits);
  return Object.freeze({
    alt,
    content: normalizedContent,
    context,
    kind: "custom-surface-render",
    limits: Object.freeze(limits),
    protocol,
  });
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
  const width = Math.max(0, endColumn - startColumn);
  const height = Math.max(0, endRow - startRow);
  return Object.freeze({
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
