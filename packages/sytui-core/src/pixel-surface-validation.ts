import { contractErrorContext, contractFailure, type ContractResult } from "@sytui/spec";

import type {
  CustomPaintCellFallback,
  CustomPaintFallback,
  CustomPaintNode,
  CustomPaintRect,
} from "./custom-paint.ts";
import { painterFallback } from "./custom-painter-validation.ts";

import {
  CURRENT_PIXEL_SURFACE_REVISION,
  MAX_PIXEL_SURFACE_DIMENSION,
  MAX_PIXEL_SURFACE_PIXELS,
  MAX_PIXEL_SURFACE_SEMANTIC_BYTES,
  MAX_PIXEL_SURFACE_SOURCE_ORDER,
  MAX_PIXEL_SURFACE_UPDATES_PER_SECOND,
  PIXEL_SURFACE_CONTRACT_ID,
  PIXEL_SURFACE_FORMAT,
  type PixelSurfaceAdmission,
  type PixelSurfaceCapabilityEvidence,
  type PixelSurfaceCapabilityInput,
  type PixelSurfaceCapabilityState,
  type PixelSurfaceFormat,
  type PixelSurfaceNativeAdapter,
  type PixelSurfaceNativeRequest,
  type PixelSurfaceOptions,
  type PixelSurfaceProfile,
  type PixelSurfaceReplacement,
  type PixelSurfaceResourceIdentity,
  type PixelSurfaceSemanticSource,
} from "./pixel-surface-types.ts";

const FREEZE = Object.freeze;
const BYTES_PER_PIXEL = 4;

export interface CapturedPixelSurface {
  readonly node: CustomPaintNode;
  readonly id: string;
  readonly resource: PixelSurfaceResourceIdentity;
  readonly format: PixelSurfaceFormat;
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
  readonly bounds: CustomPaintRect;
  readonly damage: CustomPaintRect;
  readonly semantic: PixelSurfaceSemanticSource;
  readonly fallback: CustomPaintFallback;
  readonly updateRate: number;
  readonly sourceOrder: number;
  readonly placementId: number;
  readonly zIndex: number;
  readonly frame: number;
  readonly profile: PixelSurfaceProfile | undefined;
  readonly capability: PixelSurfaceCapabilityInput | undefined;
  readonly forceCell: boolean;
  readonly adapter: PixelSurfaceNativeAdapter | undefined;
}

export function capture(options: PixelSurfaceOptions): CapturedPixelSurface {
  if (!isRecord(options)) throw new TypeError("pixel surface options were malformed");
  const node = options.node;
  validateNode(node);
  const identity = captureIdentity(options, node);
  const geometry = captureGeometry(options, node);
  const metadata = captureMetadata(options, node, identity.resource);
  return FREEZE({ ...geometry, ...identity, ...metadata, node });
}

function captureIdentity(
  options: PixelSurfaceOptions,
  node: CustomPaintNode,
): Pick<CapturedPixelSurface, "id" | "resource" | "format" | "width" | "height" | "rgba"> {
  const id = boundedText(node.id, 128, "pixel surface identity");
  const resource = resourceIdentity(options.resource);
  const format = options.format ?? PIXEL_SURFACE_FORMAT;
  if (format !== PIXEL_SURFACE_FORMAT) throw new TypeError("pixel surface format was unsupported");
  const width = dimension(options.width, MAX_PIXEL_SURFACE_DIMENSION, "pixel surface width");
  const height = dimension(options.height, MAX_PIXEL_SURFACE_DIMENSION, "pixel surface height");
  const source = options.rgba ?? options.bytes ?? options.data ?? options.pixels;
  if (source === undefined) throw new TypeError("pixel surface RGBA bytes were missing");
  return { format, height, id, rgba: copyRgba(source, width, height), resource, width };
}

function captureGeometry(
  options: PixelSurfaceOptions,
  node: CustomPaintNode,
): Pick<CapturedPixelSurface, "bounds" | "damage"> {
  const bounds = rect(
    options.bounds ?? options.logicalBounds ?? node.bounds,
    "pixel surface bounds",
  );
  if (!sameRect(bounds, node.bounds)) {
    throw new RangeError("pixel surface bounds must match its PaintIR node");
  }
  const damage = rect(
    options.damage ?? options.logicalDamage ?? node.damage,
    "pixel surface damage",
  );
  if (!contains(damage, node.visibleBounds ?? bounds) || !contains(damage, node.damage)) {
    throw new RangeError("pixel surface damage must contain visible PaintIR output");
  }
  return { bounds, damage };
}

function captureMetadata(
  options: PixelSurfaceOptions,
  node: CustomPaintNode,
  resource: PixelSurfaceResourceIdentity,
): Pick<
  CapturedPixelSurface,
  | "semantic"
  | "fallback"
  | "updateRate"
  | "sourceOrder"
  | "placementId"
  | "zIndex"
  | "frame"
  | "profile"
  | "capability"
  | "forceCell"
  | "adapter"
> {
  const semantic = semanticSource(options.semantic ?? options.semanticText ?? node.semantics.label);
  const nodeFallback = painterFallback(node.fallback);
  const fallback = painterFallback(options.fallback ?? nodeFallback);
  if (!sameValue(fallback, nodeFallback)) {
    throw new TypeError("pixel surface fallback disagreed with its PaintIR node");
  }
  const updateRate = boundedPositive(
    options.updateRate ?? MAX_PIXEL_SURFACE_UPDATES_PER_SECOND,
    MAX_PIXEL_SURFACE_UPDATES_PER_SECOND,
    "pixel surface update rate",
  );
  const sourceOrder = boundedNonNegative(
    options.sourceOrder ?? 0,
    MAX_PIXEL_SURFACE_SOURCE_ORDER,
    "pixel surface source order",
  );
  const placementId = boundedPositive(
    options.placementId ?? resource.id,
    Number.MAX_SAFE_INTEGER,
    "pixel surface placement ID",
  );
  const zIndex = safeInteger(options.zIndex ?? 0, "pixel surface z-index");
  const frame = boundedNonNegative(
    options.frame ?? 0,
    Number.MAX_SAFE_INTEGER,
    "pixel surface frame",
  );
  const profile = options.profile;
  if (profile !== undefined) validateProfile(profile);
  const capability = options.capability ?? options.capabilities;
  if (capability !== undefined) normalizeCapability(capability, profile);
  const forceCell = options.forceCell ?? false;
  if (typeof forceCell !== "boolean") throw new TypeError("pixel surface forceCell was invalid");
  const adapter = options.adapter ?? options.native;
  if (adapter !== undefined) validateAdapter(adapter);
  return {
    adapter,
    capability,
    fallback,
    forceCell,
    frame,
    placementId,
    profile,
    semantic,
    sourceOrder,
    updateRate,
    zIndex,
  };
}

export function captureReplacement(
  base: CapturedPixelSurface,
  replacement: PixelSurfaceReplacement,
): CapturedPixelSurface {
  if (!isRecord(replacement)) throw new TypeError("pixel surface replacement was malformed");
  const resource = resourceIdentity(replacement.resource);
  if (resource.id !== base.resource.id || resource.generation <= base.resource.generation) {
    throw new RangeError("pixel surface replacement resource generation was stale");
  }
  const width = dimension(
    replacement.width ?? base.width,
    MAX_PIXEL_SURFACE_DIMENSION,
    "pixel surface width",
  );
  const height = dimension(
    replacement.height ?? base.height,
    MAX_PIXEL_SURFACE_DIMENSION,
    "pixel surface height",
  );
  const source = replacement.rgba ?? replacement.bytes ?? replacement.data ?? replacement.pixels;
  if (source === undefined)
    throw new TypeError("pixel surface replacement RGBA bytes were missing");
  const rgba = copyRgba(source, width, height);
  const damage = rect(
    replacement.damage ?? replacement.logicalDamage ?? base.damage,
    "pixel surface damage",
  );
  if (
    !contains(damage, base.node.visibleBounds ?? base.bounds) ||
    !contains(damage, base.node.damage)
  ) {
    throw new RangeError("pixel surface replacement damage must contain visible PaintIR output");
  }
  const frame = boundedNonNegative(
    replacement.frame,
    Number.MAX_SAFE_INTEGER,
    "pixel surface frame",
  );
  if (frame < base.frame) throw new RangeError("pixel surface replacement frame was stale");
  const updateRate = boundedPositive(
    replacement.updateRate ?? base.updateRate,
    MAX_PIXEL_SURFACE_UPDATES_PER_SECOND,
    "pixel surface update rate",
  );
  const profile = replacement.profile ?? base.profile;
  if (profile !== undefined) validateProfile(profile);
  const capability = replacement.capability ?? replacement.capabilities ?? base.capability;
  if (capability !== undefined) normalizeCapability(capability, profile);
  return FREEZE({
    ...base,
    capability,
    damage,
    frame,
    height,
    profile,
    rgba,
    resource,
    updateRate,
    width,
  });
}

export function nativeRequest(
  options: CapturedPixelSurface,
  resource: PixelSurfaceResourceIdentity,
  frame: number,
  profileOverride?: PixelSurfaceProfile,
  capabilityOverride?: PixelSurfaceCapabilityInput,
): PixelSurfaceNativeRequest {
  const capability = normalizeCapability(
    capabilityOverride ?? options.capability,
    profileOverride ?? options.profile,
  );
  const profile = profileOverride ?? options.profile ?? capability?.profile ?? "kitty";
  const sessionGeneration = capability?.sessionGeneration ?? "1";
  return FREEZE({
    bounds: options.bounds,
    contractId: PIXEL_SURFACE_CONTRACT_ID,
    damage: options.damage,
    format: options.format,
    frame,
    height: options.height,
    id: options.id,
    placementId: options.placementId,
    profile,
    revision: CURRENT_PIXEL_SURFACE_REVISION,
    resource,
    rgba: options.rgba.slice(),
    semantic: options.semantic,
    sessionGeneration,
    sourceOrder: options.sourceOrder,
    updateRate: options.updateRate,
    width: options.width,
    zIndex: options.zIndex,
  });
}

export function normalizeNativeAdmission(
  value: unknown,
  options: CapturedPixelSurface,
  capability: PixelSurfaceCapabilityInput | undefined,
): PixelSurfaceAdmission {
  if (!isRecord(value)) throw new TypeError("native pixel surface admission was malformed");
  const kind = ownString(value, "kind");
  const semantic = options.semantic;
  if (kind === "cell-fallback") {
    const fallback = ownValue(value, "fallback");
    if (!isCellFallback(fallback)) {
      throw new TypeError("native pixel surface cell fallback was malformed");
    }
    if (options.fallback.kind !== "cell" || !sameValue(fallback, options.fallback.cell)) {
      throw new TypeError("native pixel surface cell fallback disagreed with its node");
    }
    return FREEZE({
      fallback,
      forcedCell: false,
      kind: "cell-fallback",
      semantic,
    });
  }
  if (kind === "semantic-fallback") {
    if (ownValue(value, "requiredCapability") !== "kitty") {
      throw new TypeError("native pixel surface required capability was unsupported");
    }
    return FREEZE({
      forcedCell: false,
      kind: "semantic-fallback",
      requiredCapability: "kitty",
      semantic,
    });
  }
  if (kind !== "raster") throw new TypeError("native pixel surface admission kind was unsupported");
  const handle = ownValue(value, "handle");
  if (!isObjectLike(handle)) throw new TypeError("native pixel surface handle was missing");
  const resource = ownValue(value, "resource");
  if (!isRecord(resource))
    throw new TypeError("native pixel surface resource identity was malformed");
  const normalizedResource = resourceIdentity(resource);
  if (
    normalizedResource.id !== options.resource.id ||
    normalizedResource.generation !== options.resource.generation
  ) {
    throw new TypeError("native pixel surface resource identity disagreed with its request");
  }
  const format = ownString(value, "format");
  if (format !== PIXEL_SURFACE_FORMAT)
    throw new TypeError("native pixel surface format was unsupported");
  const width = safeIntegerField(value, "width");
  const height = safeIntegerField(value, "height");
  if (width !== options.width || height !== options.height) {
    throw new TypeError("native pixel surface dimensions disagreed with its request");
  }
  const bounds = rect(ownValue(value, "bounds"), "native pixel surface bounds");
  const damage = rect(ownValue(value, "damage"), "native pixel surface damage");
  if (!sameRect(bounds, options.bounds) || !sameRect(damage, options.damage)) {
    throw new TypeError("native pixel surface geometry disagreed with its request");
  }
  const sessionGeneration = generationText(ownValue(value, "sessionGeneration"), "supported");
  const evidence = normalizeCapability(capability, options.profile);
  if (
    evidence?.sessionGeneration !== undefined &&
    sessionGeneration !== evidence.sessionGeneration
  ) {
    throw new TypeError("native pixel surface capability generation was stale");
  }
  return FREEZE({
    kind: "raster",
    resource: FREEZE({
      bounds,
      damage,
      format: PIXEL_SURFACE_FORMAT,
      handle,
      height,
      kind: "raster",
      resource: normalizedResource,
      sessionGeneration,
      width,
    }),
  });
}

export function fallbackAdmission(
  fallback: CustomPaintFallback,
  semantic: PixelSurfaceSemanticSource,
  forcedCell: boolean,
): PixelSurfaceAdmission {
  if (fallback.kind === "cell") {
    return FREEZE({
      fallback: fallback.cell,
      forcedCell,
      kind: "cell-fallback",
      semantic,
    });
  }
  return FREEZE({
    forcedCell,
    kind: "semantic-fallback",
    requiredCapability: "kitty",
    semantic,
  });
}

function validateNode(node: CustomPaintNode): void {
  if (
    !isRecord(node) ||
    node.kind !== "custom-paint" ||
    node.contractId !== "sytui.custom-paint" ||
    !node.registered ||
    typeof node.id !== "string" ||
    typeof node.revision !== "string" ||
    node.fallback === undefined
  ) {
    throw new TypeError("pixel surface requires a registered custom PaintIR node");
  }
  rect(node.bounds, "pixel surface node bounds");
  rect(node.damage, "pixel surface node damage");
}

function resourceIdentity(value: unknown): PixelSurfaceResourceIdentity {
  if (!isRecord(value)) throw new TypeError("pixel surface resource identity was malformed");
  const id = boundedPositive(value.id, Number.MAX_SAFE_INTEGER, "pixel surface resource ID");
  const generation = boundedPositive(
    value.generation,
    Number.MAX_SAFE_INTEGER,
    "pixel surface resource generation",
  );
  return FREEZE({ generation, id });
}

function semanticSource(value: PixelSurfaceSemanticSource | string): PixelSurfaceSemanticSource {
  if (typeof value === "string") {
    const semanticText = boundedText(
      value,
      MAX_PIXEL_SURFACE_SEMANTIC_BYTES,
      "pixel surface semantic text",
    );
    return FREEZE({
      copyText: semanticText,
      displayText: semanticText,
      searchText: semanticText,
      semanticText,
    });
  }
  if (!isRecord(value)) throw new TypeError("pixel surface semantic source was malformed");
  const semanticText = boundedText(
    value.semanticText,
    MAX_PIXEL_SURFACE_SEMANTIC_BYTES,
    "pixel surface semantic text",
  );
  const displayText = optionalText(value.displayText, "pixel surface display text");
  const copyText = optionalText(value.copyText, "pixel surface copy text");
  const searchText = optionalText(value.searchText, "pixel surface search text");
  const display = displayText ?? semanticText;
  const copy = copyText ?? semanticText;
  const search = searchText ?? semanticText;
  return FREEZE({
    copyText: copy,
    displayText: display,
    searchText: search,
    semanticText,
  });
}

function copyRgba(
  value: Uint8Array | readonly number[],
  width: number,
  height: number,
): Uint8Array {
  const pixels = width * height;
  if (!Number.isSafeInteger(pixels) || pixels > MAX_PIXEL_SURFACE_PIXELS) {
    throw new RangeError("pixel surface pixel count exceeded its native limit");
  }
  const expected = pixels * BYTES_PER_PIXEL;
  if (value instanceof Uint8Array) {
    if (value.byteLength !== expected) {
      throw new RangeError(`pixel surface RGBA bytes did not match expected ${expected}`);
    }
    return value.slice();
  }
  if (!isNumberArray(value) || value.length !== expected) {
    throw new RangeError(`pixel surface RGBA bytes did not match expected ${expected}`);
  }
  const result = new Uint8Array(expected);
  for (let index = 0; index < value.length; index += 1) {
    const channel = value[index];
    if (channel === undefined || !Number.isSafeInteger(channel) || channel < 0 || channel > 255) {
      throw new TypeError("pixel surface RGBA channel was invalid");
    }
    result[index] = channel;
  }
  return result;
}

function rect(value: unknown, label: string): CustomPaintRect {
  if (!isRecord(value)) throw new TypeError(`${label} was malformed`);
  const x = safeInteger(ownValue(value, "x"), `${label} x`);
  const y = safeInteger(ownValue(value, "y"), `${label} y`);
  const width = dimension(ownValue(value, "width"), MAX_PIXEL_SURFACE_DIMENSION, `${label} width`);
  const height = dimension(
    ownValue(value, "height"),
    MAX_PIXEL_SURFACE_DIMENSION,
    `${label} height`,
  );
  if (!Number.isSafeInteger(x + width) || !Number.isSafeInteger(y + height)) {
    throw new RangeError(`${label} arithmetic exceeded its native limit`);
  }
  if (
    Math.abs(x) > MAX_PIXEL_SURFACE_DIMENSION ||
    Math.abs(y) > MAX_PIXEL_SURFACE_DIMENSION ||
    Math.abs(x + width) > MAX_PIXEL_SURFACE_DIMENSION ||
    Math.abs(y + height) > MAX_PIXEL_SURFACE_DIMENSION
  ) {
    throw new RangeError(`${label} exceeded its native limit`);
  }
  return FREEZE({ height, width, x, y });
}

function contains(outer: CustomPaintRect, inner: CustomPaintRect): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

function sameRect(left: CustomPaintRect, right: CustomPaintRect): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

function dimension(value: unknown, maximum: number, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new RangeError(`${label} exceeded its native limit`);
  }
  return value;
}

function safeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new TypeError(`${label} was invalid`);
  }
  return value;
}

function safeIntegerField(value: Readonly<Record<string, unknown>>, key: string): number {
  return safeInteger(ownValue(value, key), `native pixel surface ${key}`);
}

function boundedPositive(value: unknown, maximum: number, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    throw new RangeError(`${label} exceeded its native limit`);
  }
  return value;
}

function boundedNonNegative(value: unknown, maximum: number, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new RangeError(`${label} exceeded its native limit`);
  }
  return value;
}

function boundedText(value: unknown, maximum: number, label: string): string {
  if (typeof value !== "string" || value.length === 0) throw new TypeError(`${label} was invalid`);
  const bytes = new TextEncoder().encode(value).byteLength;
  if (bytes > maximum) throw new RangeError(`${label} exceeded its native limit`);
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 32) throw new TypeError(`${label} contained a control character`);
  }
  return value;
}

function optionalText(value: unknown, label: string): string | undefined {
  return value === undefined
    ? undefined
    : boundedText(value, MAX_PIXEL_SURFACE_SEMANTIC_BYTES, label);
}

function validateProfile(value: PixelSurfaceProfile): void {
  if (!isPixelSurfaceProfile(value)) {
    throw new TypeError("pixel surface profile was unsupported");
  }
}

function isPixelSurfaceProfile(value: unknown): value is PixelSurfaceProfile {
  return (
    value === "kitty" ||
    value === "graphics" ||
    value === "cell" ||
    value === "media" ||
    value === "stop"
  );
}

function normalizeCapability(
  value: PixelSurfaceCapabilityInput | undefined,
  profile: PixelSurfaceProfile | undefined,
): PixelSurfaceCapabilityEvidence | undefined {
  if (value === undefined) return undefined;
  if (value === "kitty")
    throw new TypeError("pixel surface capability evidence was not generation-scoped");
  if (!isRecord(value)) throw new TypeError("pixel surface capability evidence was malformed");
  const candidateProfile =
    (isPixelSurfaceProfile(value.profile) ? value.profile : undefined) ?? profile;
  if (candidateProfile === undefined)
    throw new TypeError("pixel surface capability profile was missing");
  validateProfile(candidateProfile);
  const state =
    value.state === "supported" || value.state === "unsupported" || value.state === "unknown"
      ? value.state
      : value.supported === true || value.kitty === true || value.graphics === true
        ? "supported"
        : "unknown";
  const sessionGeneration = generationText(value.sessionGeneration, state);
  const rawName = value.name ?? value.capability;
  if (rawName !== undefined && rawName !== "kitty") {
    throw new TypeError("pixel surface capability was unsupported");
  }
  const name = rawName === "kitty" ? rawName : undefined;
  if (state !== "supported" && state !== "unsupported" && state !== "unknown") {
    throw new TypeError("pixel surface capability state was unsupported");
  }
  return FREEZE({
    capability: name ?? "kitty",
    name: name ?? "kitty",
    profile: candidateProfile,
    sessionGeneration,
    state,
    ...(typeof value.supported === "boolean" ? { supported: value.supported } : {}),
  });
}

function generationText(value: unknown, state: PixelSurfaceCapabilityState): string {
  if (value === undefined) {
    if (state === "supported") {
      throw new TypeError("pixel surface capability session generation was missing");
    }
    return "0";
  }
  const generation = boundedText(value, 64, "pixel surface session generation");
  if (!/^[1-9][0-9]{0,19}$/u.test(generation)) {
    throw new TypeError("pixel surface capability session generation was not positive");
  }
  return generation;
}

export function positiveKittyEvidence(
  profile: PixelSurfaceProfile | undefined,
  capability: PixelSurfaceCapabilityInput | undefined,
): boolean {
  const evidence = normalizeCapability(capability, profile);
  return (
    evidence !== undefined &&
    isGraphicsProfile(profile ?? evidence.profile) &&
    isGraphicsProfile(evidence.profile) &&
    evidence.state === "supported" &&
    evidence.supported !== false
  );
}

function isGraphicsProfile(value: PixelSurfaceProfile): boolean {
  return value === "kitty" || value === "graphics";
}

function validateAdapter(value: PixelSurfaceNativeAdapter): void {
  if (
    !isRecord(value) ||
    typeof value.admit !== "function" ||
    typeof value.replace !== "function" ||
    (value.cleanup === undefined && value.release === undefined) ||
    (value.cleanup !== undefined && typeof value.cleanup !== "function") ||
    (value.release !== undefined && typeof value.release !== "function")
  ) {
    throw new TypeError("pixel surface native adapter was malformed");
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Reflect.getPrototypeOf(value) === Object.prototype || Reflect.getPrototypeOf(value) === null)
  );
}

function isObjectLike(value: unknown): value is object {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

function isNumberArray(value: unknown): value is readonly number[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "number");
}

function isCellFallback(value: unknown): value is CustomPaintCellFallback {
  if (!isRecord(value)) return false;
  if (value.kind === "solid") return isRecord(value.color);
  if (value.kind !== "text") return false;
  return isRecord(value.foreground) && isRecord(value.background) && typeof value.text === "string";
}

function ownString(value: Record<string, unknown>, key: string): string {
  const candidate = ownValue(value, key);
  if (typeof candidate !== "string") throw new TypeError(`native pixel surface ${key} was invalid`);
  return candidate;
}

function ownValue(value: Readonly<Record<string, unknown>>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined || !("value" in descriptor)) {
    throw new TypeError(`pixel surface ${key} was missing or accessor-backed`);
  }
  return descriptor.value;
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function admissionKey(
  profile: PixelSurfaceProfile | undefined,
  capability: PixelSurfaceCapabilityInput | undefined,
  forcedCell: boolean,
): string {
  return JSON.stringify([
    profile ?? null,
    capability === undefined ? null : capability,
    forcedCell,
  ]);
}

export function disposedFailure(): ContractResult<never> {
  return contractFailure({
    class: "invalid-input",
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    context: contractErrorContext({
      contractId: PIXEL_SURFACE_CONTRACT_ID,
      contractRevision: CURRENT_PIXEL_SURFACE_REVISION,
    }),
    expected: ["an active pixel surface"],
    operation: "boundary.parse",
    received: ["disposed pixel surface"],
    remedy: "create a new pixel surface and retry",
  });
}

export function staleAdmissionFailure(): ContractResult<never> {
  return contractFailure({
    class: "stale-generation",
    code: "SYTUI_STALE_GENERATION",
    context: contractErrorContext({
      contractId: PIXEL_SURFACE_CONTRACT_ID,
      contractRevision: CURRENT_PIXEL_SURFACE_REVISION,
    }),
    expected: ["the current pixel-surface capability and session generation"],
    operation: "boundary.parse",
    received: ["stale pixel-surface admission evidence"],
    remedy: "replace the surface with the current capability/profile evidence",
  });
}

export function pixelSurfaceFailure(cause: unknown): ContractResult<never> {
  const message = cause instanceof Error ? cause.message : "unknown failure";
  const limit = /limit|maximum|exceed|budget/iu.test(message);
  return contractFailure({
    class: limit ? "resource-limit" : "invalid-input",
    code: limit ? "SYTUI_BOUNDARY_LIMIT_EXCEEDED" : "SYTUI_BOUNDARY_MALFORMED_VALUE",
    context: contractErrorContext({
      contractId: PIXEL_SURFACE_CONTRACT_ID,
      contractRevision: CURRENT_PIXEL_SURFACE_REVISION,
    }),
    expected: ["a bounded RGBA8 pixel surface"],
    operation: "boundary.parse",
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: limit
      ? "reduce pixel dimensions, bytes, metadata, or update rate and retry"
      : "repair the pixel surface declaration and retry",
  });
}
