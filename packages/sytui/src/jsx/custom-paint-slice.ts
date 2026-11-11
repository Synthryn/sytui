import { SliceMutationError } from "./mutation-slice-error.ts";
import { NATIVE_WIRE_LIMITS } from "../spec/index.ts";

export const SLICE_MAX_CUSTOM_PAINT_ID_BYTES = 128;
export const SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES = 4_096;
export const SLICE_MAX_CUSTOM_PAINT_PATH_COMMANDS = 4_096;
export const SLICE_MAX_CUSTOM_PAINT_SEMANTIC_BYTES = 16_384;
export const SLICE_MAX_CUSTOM_PAINT_DIMENSION = 32_768;
const SLICE_MAX_TEXT_BYTES = NATIVE_WIRE_LIMITS.maxTextBytes;
const textEncoder = new TextEncoder();

export type SliceRevision = Readonly<{ readonly major: number; readonly minor: number }>;

export interface SliceCustomPaintColor {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha: number;
}

export interface SliceCustomPaintPoint {
  readonly x: number;
  readonly y: number;
}

export interface SliceCustomPaintRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type SliceCustomPaintPathCommand =
  | Readonly<{ readonly kind: "move-to"; readonly point: SliceCustomPaintPoint }>
  | Readonly<{ readonly kind: "line-to"; readonly point: SliceCustomPaintPoint }>
  | Readonly<{
      readonly kind: "quad-to";
      readonly control: SliceCustomPaintPoint;
      readonly to: SliceCustomPaintPoint;
    }>
  | Readonly<{
      readonly kind: "cubic-to";
      readonly controlA: SliceCustomPaintPoint;
      readonly controlB: SliceCustomPaintPoint;
      readonly to: SliceCustomPaintPoint;
    }>
  | Readonly<{ readonly kind: "close" }>;

export type SliceCustomPaintPayload =
  | Readonly<{ readonly kind: "solid"; readonly color: SliceCustomPaintColor }>
  | Readonly<{ readonly kind: "text"; readonly text: string }>
  | Readonly<{
      readonly kind: "path";
      readonly commands: readonly SliceCustomPaintPathCommand[];
      readonly fill: SliceCustomPaintColor;
    }>;

export type SliceCustomPaintCellFallback =
  | Readonly<{ readonly kind: "solid"; readonly color: SliceCustomPaintColor }>
  | Readonly<{
      readonly kind: "text";
      readonly text: string;
      readonly foreground: SliceCustomPaintColor;
      readonly background: SliceCustomPaintColor;
    }>;

export type SliceCustomPaintFallback =
  | Readonly<{ readonly kind: "cell"; readonly cell: SliceCustomPaintCellFallback }>
  | Readonly<{ readonly kind: "unsupported"; readonly capability: "kitty" }>;

export type SliceCustomPaintSemanticRole = "graphic" | "text" | "status" | "image";

export interface SliceCustomPaintSemantics {
  readonly role: SliceCustomPaintSemanticRole;
  readonly label: string;
  readonly value: string | null;
  readonly description: string | null;
}

export interface SliceCustomPaintNodeValue {
  readonly id: string;
  readonly revision: SliceRevision;
  readonly payload: SliceCustomPaintPayload;
  readonly bounds: SliceCustomPaintRect;
  readonly clip: SliceCustomPaintRect | null;
  readonly damage: SliceCustomPaintRect;
  readonly semantics: SliceCustomPaintSemantics;
  readonly fallback: SliceCustomPaintFallback | null;
}

function encodeText(text: string): Uint8Array {
  if (typeof text !== "string") {
    throw new SliceMutationError("invalid-text", "text must be a string");
  }
  const bytes = textEncoder.encode(text);
  if (bytes.byteLength > SLICE_MAX_TEXT_BYTES) {
    throw new SliceMutationError("batch-limit", "text exceeds its byte limit");
  }
  return bytes;
}

export function validateCustomPaintNode(value: SliceCustomPaintNodeValue): void {
  if (value === null || typeof value !== "object") {
    throw new SliceMutationError("invalid-operation", "custom paint value is malformed");
  }
  validateCustomText(value.id, SLICE_MAX_CUSTOM_PAINT_ID_BYTES, "custom paint identity", false);
  if (!/^[A-Za-z0-9._:/-]+$/u.test(value.id)) {
    throw new SliceMutationError(
      "invalid-operation",
      "custom paint identity contains a forbidden character",
    );
  }
  validateCustomRevision(value.revision);
  validateCustomPaintRect(value.bounds, "custom paint bounds");
  if (value.clip !== null) validateCustomPaintRect(value.clip, "custom paint clip");
  validateCustomPaintRect(value.damage, "custom paint damage");
  validateCustomPaintPayload(value.payload, value.bounds);
  validateCustomPaintSemantics(value.semantics);
  if (value.fallback === null) {
    throw new SliceMutationError("invalid-operation", "custom paint fallback is required");
  }
  validateCustomPaintFallback(value.fallback);
  const visible =
    value.clip === null ? value.bounds : intersectCustomPaintRect(value.bounds, value.clip);
  if (visible !== null && !containsCustomPaintRect(value.damage, visible)) {
    throw new SliceMutationError(
      "invalid-operation",
      "custom paint damage must contain clipped output bounds",
    );
  }
}

function validateCustomRevision(revision: SliceRevision): void {
  if (
    revision === null ||
    typeof revision !== "object" ||
    !Number.isInteger(revision.major) ||
    !Number.isInteger(revision.minor) ||
    revision.major !== 0 ||
    revision.minor < 0 ||
    revision.minor > 1
  ) {
    throw new SliceMutationError("invalid-revision", "custom paint revision is unsupported");
  }
}

function validateCustomPaintPayload(
  payload: SliceCustomPaintPayload,
  bounds: SliceCustomPaintRect,
): void {
  if (payload === null || typeof payload !== "object") {
    throw new SliceMutationError("invalid-operation", "custom paint payload is malformed");
  }
  if (payload.kind === "solid") {
    validateCustomPaintColor(payload.color);
    return;
  }
  if (payload.kind === "text") {
    validateCustomText(
      payload.text,
      SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES,
      "custom paint payload text",
      false,
    );
    return;
  }
  if (payload.kind !== "path") {
    throw new SliceMutationError("invalid-operation", "custom paint payload kind is unknown");
  }
  validateCustomPaintColor(payload.fill);
  if (!isCustomPaintPathCommands(payload.commands) || payload.commands.length === 0) {
    throw new SliceMutationError("invalid-operation", "custom paint path commands are invalid");
  }
  if (payload.commands.length > SLICE_MAX_CUSTOM_PAINT_PATH_COMMANDS) {
    throw new SliceMutationError("batch-limit", "custom paint path commands exceed their limit");
  }
  let hasCursor = false;
  let hasSegment = false;
  for (const candidate of payload.commands) {
    if (!isCustomPaintPathCommand(candidate)) {
      throw new SliceMutationError("invalid-operation", "custom paint path command is malformed");
    }
    const command = candidate;
    switch (command.kind) {
      case "move-to":
        validateCustomPaintPoint(command.point);
        if (!pointInCustomPaintRect(command.point, bounds)) {
          throw new SliceMutationError(
            "invalid-operation",
            "custom paint path point is outside bounds",
          );
        }
        hasCursor = true;
        break;
      case "line-to":
        validateCustomPaintPoint(command.point);
        if (!hasCursor || !pointInCustomPaintRect(command.point, bounds)) {
          throw new SliceMutationError("invalid-operation", "custom paint line is invalid");
        }
        hasSegment = true;
        break;
      case "quad-to":
        validateCustomPaintPoint(command.control);
        validateCustomPaintPoint(command.to);
        if (
          !hasCursor ||
          !pointInCustomPaintRect(command.control, bounds) ||
          !pointInCustomPaintRect(command.to, bounds)
        ) {
          throw new SliceMutationError(
            "invalid-operation",
            "custom paint quadratic path is invalid",
          );
        }
        hasSegment = true;
        break;
      case "cubic-to":
        validateCustomPaintPoint(command.controlA);
        validateCustomPaintPoint(command.controlB);
        validateCustomPaintPoint(command.to);
        if (
          !hasCursor ||
          !pointInCustomPaintRect(command.controlA, bounds) ||
          !pointInCustomPaintRect(command.controlB, bounds) ||
          !pointInCustomPaintRect(command.to, bounds)
        ) {
          throw new SliceMutationError("invalid-operation", "custom paint cubic path is invalid");
        }
        hasSegment = true;
        break;
      case "close":
        if (!hasCursor) {
          throw new SliceMutationError(
            "invalid-operation",
            "custom paint path closes before a move",
          );
        }
        hasCursor = false;
        break;
      default:
        throw new SliceMutationError(
          "invalid-operation",
          "custom paint path command kind is unknown",
        );
    }
  }
  if (!hasSegment) {
    throw new SliceMutationError("invalid-operation", "custom paint path has no drawable segment");
  }
}

function isCustomPaintPathCommands(
  value: unknown,
): value is readonly SliceCustomPaintPathCommand[] {
  return Array.isArray(value);
}

function isCustomPaintPathCommand(value: unknown): value is SliceCustomPaintPathCommand {
  return value !== null && typeof value === "object" && "kind" in value;
}

function validateCustomPaintColor(color: SliceCustomPaintColor): void {
  if (color === null || typeof color !== "object" || Array.isArray(color)) {
    throw new SliceMutationError("invalid-operation", "custom paint color is malformed");
  }
  for (const [label, value] of [
    ["red", color.red],
    ["green", color.green],
    ["blue", color.blue],
    ["alpha", color.alpha],
  ] as const) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 255) {
      throw new SliceMutationError("invalid-value", `custom paint ${label} channel is invalid`);
    }
  }
}

function validateCustomPaintPoint(point: SliceCustomPaintPoint): void {
  if (
    point === null ||
    typeof point !== "object" ||
    Array.isArray(point) ||
    !Number.isSafeInteger(point.x) ||
    !Number.isSafeInteger(point.y)
  ) {
    throw new SliceMutationError("invalid-value", "custom paint point is invalid");
  }
}

function validateCustomPaintRect(rect: SliceCustomPaintRect, label: string): void {
  if (
    rect === null ||
    typeof rect !== "object" ||
    Array.isArray(rect) ||
    !Number.isSafeInteger(rect.x) ||
    !Number.isSafeInteger(rect.y) ||
    !Number.isSafeInteger(rect.width) ||
    !Number.isSafeInteger(rect.height)
  ) {
    throw new SliceMutationError("invalid-value", `${label} is invalid`);
  }
  if (
    rect.width <= 0 ||
    rect.height <= 0 ||
    rect.width > SLICE_MAX_CUSTOM_PAINT_DIMENSION ||
    rect.height > SLICE_MAX_CUSTOM_PAINT_DIMENSION ||
    Math.abs(rect.x) > SLICE_MAX_CUSTOM_PAINT_DIMENSION ||
    Math.abs(rect.y) > SLICE_MAX_CUSTOM_PAINT_DIMENSION ||
    Math.abs(rect.x + rect.width) > SLICE_MAX_CUSTOM_PAINT_DIMENSION ||
    Math.abs(rect.y + rect.height) > SLICE_MAX_CUSTOM_PAINT_DIMENSION
  ) {
    throw new SliceMutationError("batch-limit", `${label} exceeds its bounds`);
  }
}

function validateCustomPaintSemantics(semantics: SliceCustomPaintSemantics): void {
  if (semantics === null || typeof semantics !== "object" || Array.isArray(semantics)) {
    throw new SliceMutationError("invalid-operation", "custom paint semantics are malformed");
  }
  if (!(["graphic", "text", "status", "image"] as const).includes(semantics.role)) {
    throw new SliceMutationError("invalid-operation", "custom paint semantic role is unknown");
  }
  validateCustomText(
    semantics.label,
    SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES,
    "custom paint semantic label",
    false,
  );
  if (semantics.value !== null) {
    validateCustomText(
      semantics.value,
      SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES,
      "custom paint semantic value",
      false,
    );
  }
  if (semantics.description !== null) {
    validateCustomText(
      semantics.description,
      SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES,
      "custom paint semantic description",
      false,
    );
  }
  const bytes =
    customTextByteLength(semantics.label) +
    (semantics.value === null ? 0 : customTextByteLength(semantics.value)) +
    (semantics.description === null ? 0 : customTextByteLength(semantics.description));
  if (bytes > SLICE_MAX_CUSTOM_PAINT_SEMANTIC_BYTES) {
    throw new SliceMutationError("batch-limit", "custom paint semantic metadata exceeds its limit");
  }
}

function validateCustomPaintFallback(fallback: SliceCustomPaintFallback): void {
  if (fallback === null || typeof fallback !== "object" || Array.isArray(fallback)) {
    throw new SliceMutationError("invalid-operation", "custom paint fallback is malformed");
  }
  if (fallback.kind === "unsupported") {
    if (fallback.capability !== "kitty") {
      throw new SliceMutationError("invalid-operation", "custom paint capability is unknown");
    }
    return;
  }
  if (fallback.kind !== "cell" || fallback.cell === null || typeof fallback.cell !== "object") {
    throw new SliceMutationError("invalid-operation", "custom paint fallback kind is unknown");
  }
  if (fallback.cell.kind === "solid") {
    validateCustomPaintColor(fallback.cell.color);
    return;
  }
  if (fallback.cell.kind !== "text") {
    throw new SliceMutationError("invalid-operation", "custom paint cell fallback kind is unknown");
  }
  validateCustomText(
    fallback.cell.text,
    SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES,
    "custom paint fallback text",
    false,
  );
  validateCustomPaintColor(fallback.cell.foreground);
  validateCustomPaintColor(fallback.cell.background);
}

function validateCustomText(
  value: string,
  maximum: number,
  label: string,
  allowEmpty: boolean,
): void {
  if (typeof value !== "string") {
    throw new SliceMutationError("invalid-text", `${label} is not a string`);
  }
  const bytes = textEncoder.encode(value).byteLength;
  if ((!allowEmpty && bytes === 0) || bytes > maximum) {
    throw new SliceMutationError(
      bytes > maximum ? "batch-limit" : "invalid-operation",
      `${label} is outside its bounds`,
    );
  }
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint !== undefined && (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f))) {
      throw new SliceMutationError("invalid-operation", `${label} contains a control character`);
    }
  }
}

function customTextByteLength(value: string): number {
  return textEncoder.encode(value).byteLength;
}

export function customPaintTextBytes(value: SliceCustomPaintNodeValue): number {
  validateCustomPaintNode(value);
  let bytes = customTextByteLength(value.id);
  if (value.payload.kind === "text") bytes += customTextByteLength(value.payload.text);
  bytes += customTextByteLength(value.semantics.label);
  if (value.semantics.value !== null) bytes += customTextByteLength(value.semantics.value);
  if (value.semantics.description !== null)
    bytes += customTextByteLength(value.semantics.description);
  if (value.fallback?.kind === "cell" && value.fallback.cell.kind === "text") {
    bytes += customTextByteLength(value.fallback.cell.text);
  }
  return bytes;
}

function pointInCustomPaintRect(point: SliceCustomPaintPoint, rect: SliceCustomPaintRect): boolean {
  return (
    rect.x <= point.x &&
    point.x <= rect.x + rect.width &&
    rect.y <= point.y &&
    point.y <= rect.y + rect.height
  );
}

function intersectCustomPaintRect(
  left: SliceCustomPaintRect,
  right: SliceCustomPaintRect,
): SliceCustomPaintRect | null {
  const x = Math.max(left.x, right.x);
  const y = Math.max(left.y, right.y);
  const endX = Math.min(left.x + left.width, right.x + right.width);
  const endY = Math.min(left.y + left.height, right.y + right.height);
  return endX > x && endY > y ? { x, y, width: endX - x, height: endY - y } : null;
}

function containsCustomPaintRect(
  outer: SliceCustomPaintRect,
  inner: SliceCustomPaintRect,
): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

function pushU16(bytes: number[], value: number): void {
  bytes.push(value & 0xff, (value >>> 8) & 0xff);
}

function pushU32(bytes: number[], value: number): void {
  bytes.push(value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff);
}

function pushI32(bytes: number[], value: number): void {
  pushU32(bytes, value >>> 0);
}

function pushCustomText(bytes: number[], value: string): void {
  const text = encodeText(value);
  pushU32(bytes, text.byteLength);
  bytes.push(...text);
}

function pushCustomColor(bytes: number[], color: SliceCustomPaintColor): void {
  bytes.push(color.red, color.green, color.blue, color.alpha);
}

function pushCustomPoint(bytes: number[], point: SliceCustomPaintPoint): void {
  pushI32(bytes, point.x);
  pushI32(bytes, point.y);
}

function pushCustomRect(bytes: number[], rect: SliceCustomPaintRect): void {
  pushI32(bytes, rect.x);
  pushI32(bytes, rect.y);
  pushU32(bytes, rect.width);
  pushU32(bytes, rect.height);
}

export function encodeCustomPaintNode(value: SliceCustomPaintNodeValue): Uint8Array {
  validateCustomPaintNode(value);
  const bytes: number[] = [];
  pushCustomText(bytes, value.id);
  pushU16(bytes, value.revision.major);
  pushU16(bytes, value.revision.minor);
  switch (value.payload.kind) {
    case "solid":
      bytes.push(0);
      pushCustomColor(bytes, value.payload.color);
      break;
    case "text":
      bytes.push(1);
      pushCustomText(bytes, value.payload.text);
      break;
    case "path":
      bytes.push(2);
      pushU32(bytes, value.payload.commands.length);
      for (const command of value.payload.commands) {
        switch (command.kind) {
          case "move-to":
            bytes.push(0);
            pushCustomPoint(bytes, command.point);
            break;
          case "line-to":
            bytes.push(1);
            pushCustomPoint(bytes, command.point);
            break;
          case "quad-to":
            bytes.push(2);
            pushCustomPoint(bytes, command.control);
            pushCustomPoint(bytes, command.to);
            break;
          case "cubic-to":
            bytes.push(3);
            pushCustomPoint(bytes, command.controlA);
            pushCustomPoint(bytes, command.controlB);
            pushCustomPoint(bytes, command.to);
            break;
          case "close":
            bytes.push(4);
            break;
        }
      }
      pushCustomColor(bytes, value.payload.fill);
      break;
  }
  pushCustomRect(bytes, value.bounds);
  bytes.push(value.clip === null ? 0 : 1);
  if (value.clip !== null) pushCustomRect(bytes, value.clip);
  pushCustomRect(bytes, value.damage);
  bytes.push(customSemanticRoleTag(value.semantics.role));
  pushCustomText(bytes, value.semantics.label);
  pushCustomOptionalText(bytes, value.semantics.value);
  pushCustomOptionalText(bytes, value.semantics.description);
  pushCustomFallback(bytes, value.fallback);
  return Uint8Array.from(bytes);
}

function pushCustomOptionalText(bytes: number[], value: string | null): void {
  bytes.push(value === null ? 0 : 1);
  if (value !== null) pushCustomText(bytes, value);
}

function customSemanticRoleTag(role: SliceCustomPaintSemanticRole): number {
  return role === "graphic" ? 0 : role === "text" ? 1 : role === "status" ? 2 : 3;
}

function pushCustomFallback(bytes: number[], fallback: SliceCustomPaintFallback | null): void {
  if (fallback === null) {
    bytes.push(0);
    return;
  }
  if (fallback.kind === "unsupported") {
    bytes.push(2, 0);
    return;
  }
  bytes.push(1);
  if (fallback.cell.kind === "solid") {
    bytes.push(0);
    pushCustomColor(bytes, fallback.cell.color);
  } else {
    bytes.push(1);
    pushCustomText(bytes, fallback.cell.text);
    pushCustomColor(bytes, fallback.cell.foreground);
    pushCustomColor(bytes, fallback.cell.background);
  }
}
