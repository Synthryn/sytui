import { contractErrorContext, contractFailure, type ContractResult } from "@sytui/spec";

import {
  isRegisteredCustomPaintNode,
  type CustomPaintCellFallback,
  type CustomPaintFallback,
  type CustomPaintNode,
  type CustomPaintRect,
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
  type PixelSurfaceCapabilityWitness,
  type PixelSurfaceFormat,
  type PixelSurfaceNativeRequest,
  type PixelSurfaceOptions,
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
  readonly rgba: Uint8Array | null;
  readonly bounds: CustomPaintRect;
  readonly damage: CustomPaintRect;
  readonly semantic: PixelSurfaceSemanticSource;
  readonly fallback: CustomPaintFallback;
  readonly updateRate: number;
  readonly sourceOrder: number;
  readonly placementId: number;
  readonly zIndex: number;
  readonly frame: number;
  readonly forceCell: boolean;
}

export function capture(options: PixelSurfaceOptions): CapturedPixelSurface {
  if (!isDataRecord(options)) throw new TypeError("pixel surface options were malformed");
  if (
    !hasOnlyKeys(options, [
      "node",
      "resource",
      "width",
      "height",
      "rgba",
      "bytes",
      "format",
      "bounds",
      "damage",
      "semantic",
      "updateRate",
      "sourceOrder",
      "placementId",
      "zIndex",
      "frame",
      "fallback",
      "forceCell",
    ])
  ) {
    throw new TypeError("pixel surface options had unexpected fields");
  }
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
  if (options.rgba !== undefined && options.bytes !== undefined) {
    throw new TypeError("pixel surface RGBA payload was specified twice");
  }
  const source = options.rgba ?? options.bytes;
  if (source === undefined) throw new TypeError("pixel surface RGBA bytes were missing");
  return { format, height, id, rgba: copyRgba(source, width, height), resource, width };
}

function captureGeometry(
  options: PixelSurfaceOptions,
  node: CustomPaintNode,
): Pick<CapturedPixelSurface, "bounds" | "damage"> {
  const bounds = rect(options.bounds ?? node.bounds, "pixel surface bounds");
  if (!sameRect(bounds, node.bounds)) {
    throw new RangeError("pixel surface bounds must match its PaintIR node");
  }
  const damage = rect(options.damage ?? node.damage, "pixel surface damage");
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
  | "forceCell"
> {
  const semantic = semanticSource(options.semantic ?? node.semantics.label);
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
  const forceCell = options.forceCell ?? false;
  if (typeof forceCell !== "boolean") throw new TypeError("pixel surface forceCell was invalid");
  return {
    fallback,
    forceCell,
    frame,
    placementId,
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
  if (!isDataRecord(replacement)) throw new TypeError("pixel surface replacement was malformed");
  if (
    !hasOnlyKeys(replacement, [
      "resource",
      "rgba",
      "bytes",
      "width",
      "height",
      "damage",
      "updateRate",
      "frame",
    ])
  ) {
    throw new TypeError("pixel surface replacement had unexpected fields");
  }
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
  if (replacement.rgba !== undefined && replacement.bytes !== undefined) {
    throw new TypeError("pixel surface replacement RGBA payload was specified twice");
  }
  const source = replacement.rgba ?? replacement.bytes;
  if (source === undefined)
    throw new TypeError("pixel surface replacement RGBA bytes were missing");
  const rgba = copyRgba(source, width, height);
  const damage = rect(replacement.damage ?? base.damage, "pixel surface damage");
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
  return FREEZE({
    ...base,
    damage,
    frame,
    height,
    rgba,
    resource,
    updateRate,
    width,
  });
}

export function nativeRequest(
  options: CapturedPixelSurface,
  rgba: Uint8Array,
  resource: PixelSurfaceResourceIdentity,
  frame: number,
  capability: PixelSurfaceCapabilityWitness,
  copyPayload = false,
): PixelSurfaceNativeRequest {
  return FREEZE({
    bounds: options.bounds,
    contractId: PIXEL_SURFACE_CONTRACT_ID,
    damage: options.damage,
    format: options.format,
    frame,
    height: options.height,
    id: options.id,
    placementId: options.placementId,
    revision: CURRENT_PIXEL_SURFACE_REVISION,
    resource,
    rgba: copyPayload ? rgba.slice() : rgba,
    semantic: options.semantic,
    ...capability,
    sourceOrder: options.sourceOrder,
    updateRate: options.updateRate,
    width: options.width,
    zIndex: options.zIndex,
  });
}

export function normalizeNativeAdmission(
  value: unknown,
  options: CapturedPixelSurface,
  capability: PixelSurfaceCapabilityWitness,
): PixelSurfaceAdmission {
  if (!isRecord(value)) throw new TypeError("native pixel surface admission was malformed");
  for (const key of ["handle", "receipt", "rgba", "bytes", "data"] as const) {
    if (hasOwnValue(value, key)) {
      throw new TypeError(`native pixel surface ${key} must stay private`);
    }
  }
  const kind = ownString(value, "kind");
  const semantic = options.semantic;
  if (kind === "cell-fallback") {
    if (!hasExactKeys(value, ["kind", "fallback"])) {
      throw new TypeError("native pixel surface cell fallback had unexpected fields");
    }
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
    if (!hasExactKeys(value, ["kind", "requiredCapability"])) {
      throw new TypeError("native pixel surface semantic fallback had unexpected fields");
    }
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
  if (
    !hasExactKeys(value, [
      "kind",
      "resource",
      "format",
      "width",
      "height",
      "bounds",
      "damage",
      "profile",
      "state",
      "sessionGeneration",
      "routeGeneration",
      "resizeGeneration",
      "columns",
      "rows",
      "cellWidth",
      "cellHeight",
      "windowWidth",
      "windowHeight",
    ])
  ) {
    throw new TypeError("native pixel surface raster had unexpected fields");
  }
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
  const returnedCapability = rasterCapability(value);
  if (!sameCapability(returnedCapability, capability)) {
    throw new TypeError("native pixel surface capability generation was stale");
  }
  return FREEZE({
    kind: "raster",
    resource: FREEZE({
      bounds,
      damage,
      format: PIXEL_SURFACE_FORMAT,
      height,
      kind: "raster",
      resource: normalizedResource,
      ...returnedCapability,
      width,
    }),
  });
}

function rasterCapability(value: Readonly<Record<string, unknown>>): PixelSurfaceCapabilityWitness {
  const profile = ownString(value, "profile");
  const state = ownString(value, "state");
  const sessionGeneration = generationText(ownValue(value, "sessionGeneration"), "session");
  const routeGeneration = ownString(value, "routeGeneration");
  const resizeGeneration = generationText(ownValue(value, "resizeGeneration"), "resize", true);
  const columns = geometryDimension(value, "columns");
  const rows = geometryDimension(value, "rows");
  const cellWidth = geometryDimension(value, "cellWidth");
  const cellHeight = geometryDimension(value, "cellHeight");
  const windowWidth = geometryDimension(value, "windowWidth");
  const windowHeight = geometryDimension(value, "windowHeight");
  if (
    profile !== "kitty" ||
    state !== "supported" ||
    routeGeneration.length === 0 ||
    new TextEncoder().encode(routeGeneration).byteLength > 64 ||
    hasControlCharacter(routeGeneration) ||
    columns * cellWidth !== windowWidth ||
    rows * cellHeight !== windowHeight
  ) {
    throw new TypeError("native pixel surface capability witness was malformed");
  }
  return FREEZE({
    cellHeight,
    cellWidth,
    columns,
    profile,
    resizeGeneration,
    routeGeneration,
    rows,
    sessionGeneration,
    state,
    windowHeight,
    windowWidth,
  });
}

function sameCapability(
  left: PixelSurfaceCapabilityWitness,
  right: PixelSurfaceCapabilityWitness,
): boolean {
  return (
    left.profile === right.profile &&
    left.state === right.state &&
    left.sessionGeneration === right.sessionGeneration &&
    left.routeGeneration === right.routeGeneration &&
    left.resizeGeneration === right.resizeGeneration &&
    left.columns === right.columns &&
    left.rows === right.rows &&
    left.cellWidth === right.cellWidth &&
    left.cellHeight === right.cellHeight &&
    left.windowWidth === right.windowWidth &&
    left.windowHeight === right.windowHeight
  );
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
    !isRegisteredCustomPaintNode(node) ||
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
  if (!hasExactKeys(value, ["id", "generation"])) {
    throw new TypeError("pixel surface resource identity had unexpected fields");
  }
  const id = boundedPositive(
    ownValue(value, "id"),
    Number.MAX_SAFE_INTEGER,
    "pixel surface resource ID",
  );
  const generation = boundedPositive(
    ownValue(value, "generation"),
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
    ownValue(value, "semanticText"),
    MAX_PIXEL_SURFACE_SEMANTIC_BYTES,
    "pixel surface semantic text",
  );
  const displayText = optionalText(
    optionalOwnValue(value, "displayText"),
    "pixel surface display text",
  );
  const copyText = optionalText(optionalOwnValue(value, "copyText"), "pixel surface copy text");
  const searchText = optionalText(
    optionalOwnValue(value, "searchText"),
    "pixel surface search text",
  );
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

function geometryDimension(value: Readonly<Record<string, unknown>>, key: string): number {
  return dimension(
    ownValue(value, key),
    MAX_PIXEL_SURFACE_DIMENSION,
    `native pixel surface ${key}`,
  );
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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  try {
    const prototype = Reflect.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
  } catch {
    return false;
  }
}

function isDataRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (!isRecord(value)) return false;
  return Reflect.ownKeys(value).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && "value" in descriptor;
  });
}

function isNumberArray(value: unknown): value is readonly number[] {
  return (
    Array.isArray(value) &&
    Array.prototype.every.call(value, (entry: unknown) => typeof entry === "number")
  );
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

function optionalOwnValue(value: Readonly<Record<string, unknown>>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined) return undefined;
  if (!("value" in descriptor)) throw new TypeError(`pixel surface ${key} was accessor-backed`);
  return descriptor.value;
}

function hasOwnValue(value: Readonly<Record<string, unknown>>, key: string): boolean {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined) return false;
  if (!("value" in descriptor)) throw new TypeError(`pixel surface ${key} was accessor-backed`);
  return true;
}

function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  const keys = Reflect.ownKeys(value);
  return (
    keys.length === expected.length &&
    keys.every((key) => typeof key === "string" && expected.includes(key))
  );
}

function hasOnlyKeys(
  value: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
): boolean {
  return Reflect.ownKeys(value).every((key) => typeof key === "string" && allowed.includes(key));
}

function generationText(value: unknown, label: string, allowZero = false): string {
  if (
    typeof value !== "string" ||
    !((allowZero && value === "0") || /^[1-9][0-9]{0,19}$/u.test(value))
  ) {
    throw new TypeError(`${label} was not a positive generation`);
  }
  return value;
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 31 || code === 127) return true;
  }
  return false;
}

function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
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
  const stale = /stale|generation/iu.test(message);
  return contractFailure({
    class: stale ? "stale-generation" : limit ? "resource-limit" : "invalid-input",
    code: stale
      ? "SYTUI_STALE_GENERATION"
      : limit
        ? "SYTUI_BOUNDARY_LIMIT_EXCEEDED"
        : "SYTUI_BOUNDARY_MALFORMED_VALUE",
    context: contractErrorContext({
      contractId: PIXEL_SURFACE_CONTRACT_ID,
      contractRevision: CURRENT_PIXEL_SURFACE_REVISION,
    }),
    expected: ["a bounded RGBA8 pixel surface"],
    operation: "boundary.parse",
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: stale
      ? "use the current host session and resource generation"
      : limit
        ? "reduce pixel dimensions, bytes, metadata, or update rate and retry"
        : "repair the pixel surface declaration and retry",
  });
}
