import { contractErrorContext, contractFailure, type ContractResult } from "@sytui/spec";

import {
  CURRENT_CUSTOM_PAINT_REVISION,
  CUSTOM_PAINT_CONTRACT_ID,
  type CustomPaintColor,
  type CustomPaintFallback,
  type CustomPaintPathCommand,
  type CustomPaintPoint,
  type CustomPaintRect,
  type CustomPaintSemantics,
} from "./custom-paint.ts";

export const MAX_CUSTOM_PAINT_ID_BYTES = 128;
export const MAX_CUSTOM_PAINT_TEXT_BYTES = 4_096;
export const MAX_CUSTOM_PAINT_PATH_COMMANDS = 4_096;
export const MAX_CUSTOM_PAINT_SEMANTIC_BYTES = 16_384;
export const MAX_CUSTOM_PAINT_DIMENSION = 32_768;
export const MAX_CUSTOM_PAINT_CLIP_DEPTH = 64;
export const MAX_CUSTOM_PAINT_INVALIDATIONS = 64;
export const MAX_CUSTOM_PAINT_OPERATIONS = 65_536;

const TEXT_ENCODER = new TextEncoder();
const FREEZE = Object.freeze;

type CustomPaintFailureError = Extract<ContractResult<never>, { readonly ok: false }>["error"];

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (Reflect.getPrototypeOf(value) === Object.prototype || Reflect.getPrototypeOf(value) === null)
  );
}

export function sameValue(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function painterColor(value: CustomPaintColor): CustomPaintColor {
  preflightColor(value);
  const channels = [value.red, value.green, value.blue, value.alpha ?? 255];
  if (channels.some((channel) => channel < 0 || channel > 255)) {
    throw new TypeError("custom paint painter color channel was out of range");
  }
  return FREEZE({
    alpha: value.alpha ?? 255,
    blue: value.blue,
    green: value.green,
    red: value.red,
  });
}

export function painterPoint(value: CustomPaintPoint, _label: string): CustomPaintPoint {
  preflightPoint(value);
  return FREEZE({ x: value.x, y: value.y });
}

export function painterRect(value: CustomPaintRect, label: string): CustomPaintRect {
  preflightRect(value);
  const right = value.x + value.width;
  const bottom = value.y + value.height;
  if (
    value.width <= 0 ||
    value.height <= 0 ||
    value.width > MAX_CUSTOM_PAINT_DIMENSION ||
    value.height > MAX_CUSTOM_PAINT_DIMENSION ||
    !Number.isSafeInteger(right) ||
    !Number.isSafeInteger(bottom) ||
    Math.abs(value.x) > MAX_CUSTOM_PAINT_DIMENSION ||
    Math.abs(value.y) > MAX_CUSTOM_PAINT_DIMENSION ||
    Math.abs(right) > MAX_CUSTOM_PAINT_DIMENSION ||
    Math.abs(bottom) > MAX_CUSTOM_PAINT_DIMENSION
  ) {
    throw new RangeError(`${label} exceeded the supported bounds`);
  }
  return FREEZE({ height: value.height, width: value.width, x: value.x, y: value.y });
}

export function painterFallback(value: CustomPaintFallback): CustomPaintFallback {
  preflightFallback(value);
  if (value.kind === "unsupported") return FREEZE({ capability: "kitty", kind: value.kind });
  return value.cell.kind === "solid"
    ? FREEZE({
        cell: FREEZE({ color: painterColor(value.cell.color), kind: "solid" }),
        kind: "cell",
      })
    : FREEZE({
        cell: FREEZE({
          background: painterColor(value.cell.background),
          foreground: painterColor(value.cell.foreground),
          kind: "text",
          text: requiredPainterText(
            value.cell.text,
            MAX_CUSTOM_PAINT_TEXT_BYTES,
            "custom paint fallback text",
          ),
        }),
        kind: "cell",
      });
}

export function painterSemantics(value: CustomPaintSemantics): CustomPaintSemantics {
  preflightSemantics(value);
  const label = requiredPainterText(
    value.label,
    MAX_CUSTOM_PAINT_TEXT_BYTES,
    "custom paint semantic label",
  );
  const role = value.role;
  if (role !== "graphic" && role !== "text" && role !== "status" && role !== "image") {
    throw new TypeError("custom paint semantic role was unsupported");
  }
  const optional = (text: string | undefined, field: string): string | undefined =>
    text === undefined ? undefined : requiredPainterText(text, MAX_CUSTOM_PAINT_TEXT_BYTES, field);
  const description = optional(value.description, "custom paint semantic description");
  const semanticValue = optional(value.value, "custom paint semantic value");
  const semantics = {
    ...(description === undefined ? {} : { description }),
    label,
    role,
    ...(semanticValue === undefined ? {} : { value: semanticValue }),
  };
  const bytes =
    utf8Bytes(label) +
    (semanticValue === undefined ? 0 : utf8Bytes(semanticValue)) +
    (description === undefined ? 0 : utf8Bytes(description));
  if (bytes > MAX_CUSTOM_PAINT_SEMANTIC_BYTES) {
    throw new RangeError("custom paint painter semantic metadata exceeded its limit");
  }
  return FREEZE(semantics);
}

export function requiredPainterText(value: string, maximum: number, label: string): string {
  const bytes = preflightText(value, maximum, label);
  if (bytes === 0) throw new TypeError(`${label} must not be empty`);
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) < 32) throw new TypeError(`${label} contains a control character`);
  }
  return value;
}

export function utf8Bytes(value: string): number {
  return TEXT_ENCODER.encode(value).byteLength;
}

export function containsPainterRect(outer: CustomPaintRect, inner: CustomPaintRect): boolean {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

export function intersectPainterRect(
  left: CustomPaintRect,
  right: CustomPaintRect,
): CustomPaintRect | null {
  const x = Math.max(left.x, right.x);
  const y = Math.max(left.y, right.y);
  const endX = Math.min(left.x + left.width, right.x + right.width);
  const endY = Math.min(left.y + left.height, right.y + right.height);
  if (endX <= x || endY <= y) return null;
  return FREEZE({ height: endY - y, width: endX - x, x, y });
}

export function pointInPainterRect(point: CustomPaintPoint, rect: CustomPaintRect): boolean {
  return (
    point.x >= rect.x &&
    point.y >= rect.y &&
    point.x <= rect.x + rect.width &&
    point.y <= rect.y + rect.height
  );
}

export function validatePainterPath(
  commands: readonly CustomPaintPathCommand[],
  bounds: CustomPaintRect,
): void {
  if (commands.length > MAX_CUSTOM_PAINT_PATH_COMMANDS) {
    throw new RangeError(
      `custom paint painter path commands exceed maximum ${MAX_CUSTOM_PAINT_PATH_COMMANDS}`,
    );
  }
  let cursor = false;
  for (const command of commands) {
    if (command.kind === "move-to" || command.kind === "line-to") {
      validatePathPoint(command.point, bounds);
    } else if (command.kind === "quad-to") {
      validatePathPoint(command.control, bounds);
      validatePathPoint(command.to, bounds);
    } else if (command.kind === "cubic-to") {
      validatePathPoint(command.controlA, bounds);
      validatePathPoint(command.controlB, bounds);
      validatePathPoint(command.to, bounds);
    } else if (command.kind !== "close") {
      throw new TypeError("custom paint painter path command was unsupported");
    }
    if (command.kind !== "move-to" && !cursor) {
      throw new TypeError("custom paint painter path draws before a move-to command");
    }
    if (command.kind === "close" && !cursor) {
      throw new TypeError("custom paint painter path closes before a move-to command");
    }
    cursor = command.kind === "move-to" || (command.kind !== "close" && cursor);
    if (command.kind === "close") cursor = false;
  }
}

function validatePathPoint(point: CustomPaintPoint, bounds: CustomPaintRect): void {
  preflightPoint(point);
  if (!pointInPainterRect(point, bounds)) {
    throw new RangeError("custom paint painter path point escaped assigned bounds");
  }
}

export function hasPainterSegment(commands: readonly CustomPaintPathCommand[]): boolean {
  return commands.some(
    (command) =>
      command.kind === "line-to" || command.kind === "quad-to" || command.kind === "cubic-to",
  );
}

export function hasPainterCursor(commands: readonly CustomPaintPathCommand[]): boolean {
  let cursor = false;
  for (const command of commands) {
    if (command.kind === "move-to") cursor = true;
    else if (command.kind === "close") cursor = false;
  }
  return cursor;
}

export function clonePathCommand(command: CustomPaintPathCommand): CustomPaintPathCommand {
  if (command.kind === "move-to" || command.kind === "line-to") {
    return FREEZE({ kind: command.kind, point: FREEZE({ ...command.point }) });
  }
  if (command.kind === "quad-to") {
    return FREEZE({
      control: FREEZE({ ...command.control }),
      kind: command.kind,
      to: FREEZE({ ...command.to }),
    });
  }
  if (command.kind === "cubic-to") {
    return FREEZE({
      controlA: FREEZE({ ...command.controlA }),
      controlB: FREEZE({ ...command.controlB }),
      kind: command.kind,
      to: FREEZE({ ...command.to }),
    });
  }
  return FREEZE({ kind: "close" });
}

export function preflightColor(color: CustomPaintColor): void {
  if (!isRecord(color)) throw new TypeError("custom paint color was malformed");
  for (const value of [color.red, color.green, color.blue, color.alpha ?? 255]) {
    if (!Number.isSafeInteger(value)) throw new TypeError("custom paint color channel was invalid");
  }
}

function preflightPoint(point: CustomPaintPoint): void {
  if (!isRecord(point) || !Number.isSafeInteger(point.x) || !Number.isSafeInteger(point.y)) {
    throw new TypeError("custom paint point was invalid");
  }
}

function preflightRect(rect: CustomPaintRect): void {
  if (
    !isRecord(rect) ||
    !Number.isSafeInteger(rect.x) ||
    !Number.isSafeInteger(rect.y) ||
    !Number.isSafeInteger(rect.width) ||
    !Number.isSafeInteger(rect.height)
  ) {
    throw new TypeError("custom paint rectangle was invalid");
  }
}

function preflightText(value: string, maximum: number, label: string): number {
  if (typeof value !== "string") throw new TypeError(`${label} was not a string`);
  const bytes = utf8Bytes(value);
  if (bytes > maximum) throw new RangeError(`${label} exceeded maximum ${maximum}`);
  return bytes;
}

function preflightFallback(fallback: CustomPaintFallback): void {
  if (!isRecord(fallback)) throw new TypeError("custom paint fallback was malformed");
  if (fallback.kind === "unsupported") {
    if (fallback.capability !== "kitty")
      throw new TypeError("custom paint capability was unsupported");
    return;
  }
  if (fallback.kind !== "cell" || !isRecord(fallback.cell)) {
    throw new TypeError("custom paint fallback was unsupported");
  }
  if (fallback.cell.kind === "solid") preflightColor(fallback.cell.color);
  else if (fallback.cell.kind === "text") {
    preflightText(fallback.cell.text, MAX_CUSTOM_PAINT_TEXT_BYTES, "custom paint fallback text");
    preflightColor(fallback.cell.foreground);
    preflightColor(fallback.cell.background);
  } else throw new TypeError("custom paint cell fallback was unsupported");
}

function preflightSemantics(semantics: CustomPaintSemantics): void {
  if (!isRecord(semantics)) throw new TypeError("custom paint semantics were malformed");
  preflightText(semantics.role, MAX_CUSTOM_PAINT_ID_BYTES, "custom paint semantic role");
  let bytes = preflightText(
    semantics.label,
    MAX_CUSTOM_PAINT_TEXT_BYTES,
    "custom paint semantic label",
  );
  if (semantics.value !== undefined) {
    bytes += preflightText(
      semantics.value,
      MAX_CUSTOM_PAINT_TEXT_BYTES,
      "custom paint semantic value",
    );
  }
  if (semantics.description !== undefined) {
    bytes += preflightText(
      semantics.description,
      MAX_CUSTOM_PAINT_TEXT_BYTES,
      "custom paint semantic description",
    );
  }
  if (bytes > MAX_CUSTOM_PAINT_SEMANTIC_BYTES) {
    throw new RangeError("custom paint semantic metadata exceeded its limit");
  }
}

export function customPaintFailure(cause: unknown): ContractResult<never> {
  const limit = cause instanceof Error && /limit|maximum|exceed/iu.test(cause.message);
  return contractFailure({
    class: limit ? "resource-limit" : "invalid-input",
    code: limit ? "SYTUI_BOUNDARY_LIMIT_EXCEEDED" : "SYTUI_BOUNDARY_MALFORMED_VALUE",
    context: contractErrorContext({
      contractId: CUSTOM_PAINT_CONTRACT_ID,
      contractRevision: CURRENT_CUSTOM_PAINT_REVISION,
    }),
    expected: ["a bounded retained custom-paint declaration"],
    operation: "boundary.parse",
    received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: limit
      ? "reduce custom paint commands, metadata, or geometry and retry"
      : "repair the custom paint painter declaration and retry",
  });
}

export function painterFailure(error: CustomPaintFailureError): ContractResult<never> {
  return FREEZE({ error, ok: false });
}
