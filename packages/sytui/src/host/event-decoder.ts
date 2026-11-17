import { isNativeUint8Array } from "./native-safe.ts";
import {
  NATIVE_WIRE_EVENT_MAGIC,
  NATIVE_WIRE_EVENT_TAGS,
  NATIVE_WIRE_LIMITS,
  NATIVE_WIRE_PROTOCOL_REVISION,
} from "../spec/index.ts";

/**
 * Decoder for the revisioned semantic event batch emitted by the protocol
 * boundary. The first pass validates every length and scalar before the
 * second pass materializes any event text.
 */

export const EVENT_MAGIC = NATIVE_WIRE_EVENT_MAGIC;
export const EVENT_HEADER_BYTES = 10;
export const EVENT_TAG_KEY = NATIVE_WIRE_EVENT_TAGS.key;
export const EVENT_TAG_POINTER = NATIVE_WIRE_EVENT_TAGS.pointer;
export const EVENT_TAG_RESIZE = NATIVE_WIRE_EVENT_TAGS.resize;
export const EVENT_TAG_FOCUS = NATIVE_WIRE_EVENT_TAGS.focus;
export const EVENT_TAG_COMMAND = NATIVE_WIRE_EVENT_TAGS.command;
export const EVENT_TAG_DIAGNOSTIC = NATIVE_WIRE_EVENT_TAGS.diagnostic;
export const EVENT_TAG_LIFECYCLE = NATIVE_WIRE_EVENT_TAGS.lifecycle;
export const MAX_POINTER_COORDINATE = 1_000_000;
export const MAX_POINTER_DELTA = 1_000_000;
export const MAX_VIEWPORT_DIMENSION = 0xffff;
export const MAX_EVENT_BYTES = NATIVE_WIRE_LIMITS.maxEventBytes;
export const MAX_EVENT_RECORDS = NATIVE_WIRE_LIMITS.maxRecords;
export const MAX_EVENT_TEXT_BYTES = NATIVE_WIRE_LIMITS.maxTextBytes;
export const MAX_EVENT_DIAGNOSTIC_BYTES = NATIVE_WIRE_LIMITS.maxDiagnosticBytes;
export const CURRENT_PROTOCOL_REVISION = NATIVE_WIRE_PROTOCOL_REVISION;

export interface SemanticEventDecoderLimits {
  readonly maxEventBytes?: number;
  readonly maxRecords?: number;
  readonly maxTextBytes?: number;
  readonly maxDiagnosticBytes?: number;
}

export interface SemanticEventRevision {
  readonly major: number;
  readonly minor: number;
}

export interface SemanticEventTarget {
  readonly session: bigint;
  readonly node: bigint;
  readonly generation: bigint;
}

export type SemanticEventModifier = "shift" | "alt" | "control" | "meta" | "super" | "hyper";
export type SemanticEventKeyPhase = "press" | "repeat" | "release";
export type SemanticEventPointerPhase = "cancel" | "move" | "press" | "release" | "wheel";
export type SemanticEventPointerButton = "none" | "primary" | "middle" | "secondary";
export type SemanticEventCommandOutcome = "accepted" | "rejected" | "cancelled";
export type SemanticEventDiagnosticSeverity = "info" | "warning" | "error";
export type SemanticEventLifecycleOutcome =
  | "open-started"
  | "open-completed"
  | "close-started"
  | "close-completed"
  | "desynchronized"
  | "disposed";

export type SemanticEvent =
  | Readonly<{
      readonly kind: "key";
      readonly sequence: bigint;
      readonly target: SemanticEventTarget | null;
      readonly token: bigint | null;
      readonly key: string;
      readonly text: string | null;
      readonly modifiers: readonly SemanticEventModifier[];
      readonly modifierBits: number;
      readonly phase: SemanticEventKeyPhase;
    }>
  | Readonly<{
      readonly kind: "pointer";
      readonly sequence: bigint;
      readonly target: SemanticEventTarget | null;
      readonly pointer: bigint;
      readonly phase: SemanticEventPointerPhase;
      readonly button: SemanticEventPointerButton;
      readonly column: number;
      readonly row: number;
      readonly deltaColumn: number;
      readonly deltaRow: number;
      readonly modifiers: readonly SemanticEventModifier[];
      readonly modifierBits: number;
    }>
  | Readonly<{
      readonly kind: "resize";
      readonly sequence: bigint;
      readonly columns: number;
      readonly rows: number;
    }>
  | Readonly<{
      readonly kind: "focus";
      readonly sequence: bigint;
      readonly target: SemanticEventTarget | null;
      readonly focused: boolean;
    }>
  | Readonly<{
      readonly kind: "command";
      readonly sequence: bigint;
      readonly target: SemanticEventTarget | null;
      readonly token: bigint;
      readonly command: string;
      readonly outcome: SemanticEventCommandOutcome;
    }>
  | Readonly<{
      readonly kind: "diagnostic";
      readonly sequence: bigint;
      readonly target: SemanticEventTarget | null;
      readonly severity: SemanticEventDiagnosticSeverity;
      readonly code: string;
      readonly detail: string;
    }>
  | Readonly<{
      readonly kind: "lifecycle";
      readonly sequence: bigint;
      readonly session: bigint;
      readonly outcome: SemanticEventLifecycleOutcome;
      readonly detail: string | null;
    }>;

export interface SemanticEventBatch {
  readonly revision: SemanticEventRevision;
  readonly events: readonly SemanticEvent[];
}

export type SemanticEventDecoderErrorCode =
  | "SYTUI_EVENT_INVALID_INPUT"
  | "SYTUI_EVENT_LIMIT_EXCEEDED"
  | "SYTUI_EVENT_TRUNCATED"
  | "SYTUI_EVENT_INVALID_MAGIC"
  | "SYTUI_EVENT_UNKNOWN_EVENT"
  | "SYTUI_EVENT_TRAILING_BYTES"
  | "SYTUI_EVENT_REVISION_UNSUPPORTED"
  | "SYTUI_EVENT_INVALID_VALUE"
  | "SYTUI_EVENT_INVALID_UTF8";

export interface SemanticEventDecoderErrorContext {
  readonly offset?: number;
  readonly needed?: number;
  readonly remaining?: number;
  readonly tag?: number;
  readonly actual?: number;
  readonly maximum?: number;
  readonly cause?: unknown;
}

export class SemanticEventDecoderError extends Error {
  readonly code: SemanticEventDecoderErrorCode;
  readonly offset: number | null;
  readonly needed: number | null;
  readonly remaining: number | null;
  readonly tag: number | null;
  readonly actual: number | null;
  readonly maximum: number | null;

  constructor(
    code: SemanticEventDecoderErrorCode,
    message: string,
    context: SemanticEventDecoderErrorContext = {},
  ) {
    super(
      `${code}: ${message}`,
      context.cause === undefined ? undefined : { cause: context.cause },
    );
    this.name = "SemanticEventDecoderError";
    this.code = code;
    this.offset = context.offset ?? null;
    this.needed = context.needed ?? null;
    this.remaining = context.remaining ?? null;
    this.tag = context.tag ?? null;
    this.actual = context.actual ?? null;
    this.maximum = context.maximum ?? null;
  }
}

interface NormalizedLimits {
  readonly maxEventBytes: number;
  readonly maxRecords: number;
  readonly maxTextBytes: number;
  readonly maxDiagnosticBytes: number;
}

interface ScanResult {
  readonly textBytes: number;
  readonly diagnosticBytes: number;
}

const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });
const EVENT_TAGS = new Set([1, 2, 3, 4, 5, 6, 7]);
const KEY_PHASES = ["press", "repeat", "release"] as const;
const POINTER_PHASES = ["cancel", "move", "press", "release", "wheel"] as const;
const POINTER_BUTTONS = ["none", "primary", "middle", "secondary"] as const;
const COMMAND_OUTCOMES = ["accepted", "rejected", "cancelled"] as const;
const DIAGNOSTIC_SEVERITIES = ["info", "warning", "error"] as const;
const LIFECYCLE_OUTCOMES = [
  "open-started",
  "open-completed",
  "close-started",
  "close-completed",
  "desynchronized",
  "disposed",
] as const;

function limit(value: number | undefined, name: keyof NormalizedLimits, maximum: number): number {
  const candidate = value ?? maximum;
  if (!Number.isSafeInteger(candidate) || candidate <= 0 || candidate > maximum) {
    throw new SemanticEventDecoderError(
      "SYTUI_EVENT_INVALID_INPUT",
      `${name} must be a positive safe integer no greater than ${maximum}`,
      { actual: candidate, maximum },
    );
  }
  return candidate;
}

function normalizeLimits(options: SemanticEventDecoderLimits): NormalizedLimits {
  return {
    maxEventBytes: limit(options.maxEventBytes, "maxEventBytes", MAX_EVENT_BYTES),
    maxRecords: limit(options.maxRecords, "maxRecords", MAX_EVENT_RECORDS),
    maxTextBytes: limit(options.maxTextBytes, "maxTextBytes", MAX_EVENT_TEXT_BYTES),
    maxDiagnosticBytes: limit(
      options.maxDiagnosticBytes,
      "maxDiagnosticBytes",
      MAX_EVENT_DIAGNOSTIC_BYTES,
    ),
  };
}

function ensureInput(bytes: Uint8Array): void {
  if (!isNativeUint8Array(bytes)) {
    throw new SemanticEventDecoderError(
      "SYTUI_EVENT_INVALID_INPUT",
      "event bytes must be a Uint8Array",
    );
  }
}

function failTruncated(bytes: Uint8Array, offset: number, needed: number): never {
  throw new SemanticEventDecoderError(
    "SYTUI_EVENT_TRUNCATED",
    `event batch is truncated at ${offset}: need ${needed} bytes, have ${bytes.length - offset}`,
    { offset, needed, remaining: bytes.length - offset },
  );
}

function take(bytes: Uint8Array, cursor: Cursor, count: number): Uint8Array {
  const remaining = bytes.length - cursor.offset;
  if (remaining < count) failTruncated(bytes, cursor.offset, count);
  const start = cursor.offset;
  cursor.offset += count;
  return bytes.subarray(start, cursor.offset);
}

class Cursor {
  offset = 0;
}

function u8(bytes: Uint8Array, cursor: Cursor): number {
  return take(bytes, cursor, 1)[0] ?? 0;
}

function u16(bytes: Uint8Array, cursor: Cursor): number {
  const value = take(bytes, cursor, 2);
  return value[0] === undefined || value[1] === undefined
    ? failTruncated(bytes, cursor.offset - value.length, 2)
    : value[0] | (value[1] << 8);
}

function u32(bytes: Uint8Array, cursor: Cursor): number {
  const value = take(bytes, cursor, 4);
  return (
    ((value[0] ?? 0) |
      ((value[1] ?? 0) << 8) |
      ((value[2] ?? 0) << 16) |
      ((value[3] ?? 0) << 24)) >>>
    0
  );
}

function i32(bytes: Uint8Array, cursor: Cursor): number {
  return u32(bytes, cursor) | 0;
}

function u64(bytes: Uint8Array, cursor: Cursor): bigint {
  const value = take(bytes, cursor, 8);
  let result = 0n;
  for (let index = 7; index >= 0; index -= 1) {
    result = (result << 8n) | BigInt(value[index] ?? 0);
  }
  return result;
}

function nonZero(value: bigint, field: string, cursor: Cursor): bigint {
  if (value === 0n) {
    throw invalidValue(`${field} must not be zero`, cursor.offset);
  }
  return value;
}

function invalidValue(message: string, offset: number, tag?: number): SemanticEventDecoderError {
  return new SemanticEventDecoderError("SYTUI_EVENT_INVALID_VALUE", message, {
    offset,
    tag,
  });
}

function unknownEvent(tag: number, offset: number): SemanticEventDecoderError {
  return new SemanticEventDecoderError(
    "SYTUI_EVENT_UNKNOWN_EVENT",
    `semantic event tag ${tag} is unknown`,
    { offset, tag },
  );
}

function enumValue<Value extends string>(
  values: readonly Value[],
  tag: number,
  offset: number,
  name: string,
): Value {
  const value = values[tag];
  if (value === undefined) throw unknownEvent(tag, offset);
  if (name.length === 0) throw invalidValue("enum name must not be empty", offset, tag);
  return value;
}

function bool(bytes: Uint8Array, cursor: Cursor, tag: number): boolean {
  const value = u8(bytes, cursor);
  if (value === 0) return false;
  if (value === 1) return true;
  throw unknownEvent(value, cursor.offset - 1 || tag);
}

function optionalMarker(bytes: Uint8Array, cursor: Cursor, tag: number): boolean {
  const value = u8(bytes, cursor);
  if (value === 0) return false;
  if (value === 1) return true;
  throw unknownEvent(value, cursor.offset - 1 || tag);
}

function textLength(
  bytes: Uint8Array,
  cursor: Cursor,
  limits: NormalizedLimits,
  required: boolean,
  tag: number,
): number {
  const lengthOffset = cursor.offset;
  const length = u32(bytes, cursor);
  if (length > limits.maxTextBytes) {
    throw new SemanticEventDecoderError(
      "SYTUI_EVENT_LIMIT_EXCEEDED",
      `text bytes limit exceeded: ${length} > ${limits.maxTextBytes}`,
      { offset: lengthOffset, actual: length, maximum: limits.maxTextBytes, tag },
    );
  }
  const payload = take(bytes, cursor, length);
  validateUtf8(payload, lengthOffset, tag);
  if (required && length === 0) throw invalidValue("text must not be empty", lengthOffset, tag);
  return length;
}

function validateUtf8(payload: Uint8Array, offset: number, tag: number): void {
  for (let index = 0; index < payload.length; index += 1) {
    const first = payload[index] ?? 0;
    if (first <= 0x7f) continue;
    if (first >= 0xc2 && first <= 0xdf) {
      utf8Continuation(payload, index + 1, offset, tag);
      index += 1;
    } else if (first >= 0xe0 && first <= 0xef) {
      const second = utf8Continuation(payload, index + 1, offset, tag);
      if (first === 0xe0 && second < 0xa0) throw invalidUtf8(offset + index, tag);
      if (first === 0xed && second > 0x9f) throw invalidUtf8(offset + index, tag);
      utf8Continuation(payload, index + 2, offset, tag);
      index += 2;
    } else if (first >= 0xf0 && first <= 0xf4) {
      const second = utf8Continuation(payload, index + 1, offset, tag);
      if (first === 0xf0 && second < 0x90) throw invalidUtf8(offset + index, tag);
      if (first === 0xf4 && second > 0x8f) throw invalidUtf8(offset + index, tag);
      utf8Continuation(payload, index + 2, offset, tag);
      utf8Continuation(payload, index + 3, offset, tag);
      index += 3;
    } else {
      throw invalidUtf8(offset + index, tag);
    }
  }
}

function utf8Continuation(
  payload: Uint8Array,
  position: number,
  offset: number,
  tag: number,
): number {
  const value = payload[position];
  if (value === undefined || value < 0x80 || value > 0xbf)
    throw invalidUtf8(offset + position, tag);
  return value;
}

function invalidUtf8(offset: number, tag: number): SemanticEventDecoderError {
  return new SemanticEventDecoderError("SYTUI_EVENT_INVALID_UTF8", "text is not valid UTF-8", {
    offset,
    tag,
  });
}

function optionalTextLength(
  bytes: Uint8Array,
  cursor: Cursor,
  limits: NormalizedLimits,
  tag: number,
): number {
  return optionalMarker(bytes, cursor, tag) ? textLength(bytes, cursor, limits, false, tag) : 0;
}

function optionalHandle(
  bytes: Uint8Array,
  cursor: Cursor,
  tag: number,
): SemanticEventTarget | null {
  if (!optionalMarker(bytes, cursor, tag)) return null;
  return {
    session: nonZero(u64(bytes, cursor), "session id", cursor),
    node: nonZero(u64(bytes, cursor), "node id", cursor),
    generation: nonZero(u64(bytes, cursor), "node generation", cursor),
  };
}

function scanOptionalHandle(bytes: Uint8Array, cursor: Cursor, tag: number): void {
  if (!optionalMarker(bytes, cursor, tag)) return;
  nonZero(u64(bytes, cursor), "session id", cursor);
  nonZero(u64(bytes, cursor), "node id", cursor);
  nonZero(u64(bytes, cursor), "node generation", cursor);
}

function optionalToken(bytes: Uint8Array, cursor: Cursor, tag: number): bigint | null {
  if (!optionalMarker(bytes, cursor, tag)) return null;
  return nonZero(u64(bytes, cursor), "callback token", cursor);
}

function modifiers(
  bits: number,
  offset: number,
  revision: SemanticEventRevision,
): readonly SemanticEventModifier[] {
  validateModifierBits(bits, offset, revision);
  const values: SemanticEventModifier[] = [];
  if ((bits & 1) !== 0) values.push("shift");
  if ((bits & 2) !== 0) values.push("alt");
  if ((bits & 4) !== 0) values.push("control");
  if ((bits & 8) !== 0) values.push("meta");
  if ((bits & 16) !== 0) values.push("super");
  if ((bits & 32) !== 0) values.push("hyper");
  return Object.freeze(values);
}

function validateModifierBits(bits: number, offset: number, revision: SemanticEventRevision): void {
  const mask =
    revision.major === CURRENT_PROTOCOL_REVISION.major && revision.minor >= 5 ? 0x3f : 0x0f;
  if ((bits & ~mask) !== 0) throw invalidValue(`unknown modifier bits ${bits}`, offset);
}

function coordinate(value: number, offset: number): number {
  if (value < 0 || value > MAX_POINTER_COORDINATE) {
    throw invalidValue(`coordinate ${value} is out of range`, offset);
  }
  return value;
}

function delta(value: number, offset: number): number {
  if (value < -MAX_POINTER_DELTA || value > MAX_POINTER_DELTA) {
    throw invalidValue(`coordinate delta ${value} is out of range`, offset);
  }
  return value;
}

function scanEvent(
  bytes: Uint8Array,
  cursor: Cursor,
  limits: NormalizedLimits,
  revision: SemanticEventRevision,
): ScanResult {
  const tagOffset = cursor.offset;
  const tag = u8(bytes, cursor);
  nonZero(u64(bytes, cursor), "event sequence", cursor);
  if (!EVENT_TAGS.has(tag)) throw unknownEvent(tag, tagOffset);
  switch (tag) {
    case EVENT_TAG_KEY: {
      scanOptionalHandle(bytes, cursor, tag);
      optionalToken(bytes, cursor, tag);
      const key = textLength(bytes, cursor, limits, true, tag);
      const optionalTextBytes = optionalTextLength(bytes, cursor, limits, tag);
      const modifierOffset = cursor.offset;
      const modifierBits = u16(bytes, cursor);
      validateModifierBits(modifierBits, modifierOffset, revision);
      enumValue(KEY_PHASES, u8(bytes, cursor), cursor.offset - 1, "key phase");
      return { textBytes: key + optionalTextBytes, diagnosticBytes: 0 };
    }
    case EVENT_TAG_POINTER: {
      scanOptionalHandle(bytes, cursor, tag);
      nonZero(u64(bytes, cursor), "pointer id", cursor);
      enumValue(POINTER_PHASES, u8(bytes, cursor), cursor.offset - 1, "pointer phase");
      enumValue(POINTER_BUTTONS, u8(bytes, cursor), cursor.offset - 1, "pointer button");
      coordinate(i32(bytes, cursor), cursor.offset - 4);
      coordinate(i32(bytes, cursor), cursor.offset - 4);
      delta(i32(bytes, cursor), cursor.offset - 4);
      delta(i32(bytes, cursor), cursor.offset - 4);
      const modifierOffset = cursor.offset;
      validateModifierBits(u16(bytes, cursor), modifierOffset, revision);
      return { textBytes: 0, diagnosticBytes: 0 };
    }
    case EVENT_TAG_RESIZE: {
      const columns = u16(bytes, cursor);
      const rows = u16(bytes, cursor);
      if (
        columns === 0 ||
        rows === 0 ||
        columns > MAX_VIEWPORT_DIMENSION ||
        rows > MAX_VIEWPORT_DIMENSION
      ) {
        throw invalidValue("viewport dimensions must be non-zero", tagOffset, tag);
      }
      return { textBytes: 0, diagnosticBytes: 0 };
    }
    case EVENT_TAG_FOCUS:
      scanOptionalHandle(bytes, cursor, tag);
      bool(bytes, cursor, tag);
      return { textBytes: 0, diagnosticBytes: 0 };
    case EVENT_TAG_COMMAND: {
      scanOptionalHandle(bytes, cursor, tag);
      nonZero(u64(bytes, cursor), "callback token", cursor);
      const command = textLength(bytes, cursor, limits, true, tag);
      enumValue(COMMAND_OUTCOMES, u8(bytes, cursor), cursor.offset - 1, "command outcome");
      return { textBytes: command, diagnosticBytes: 0 };
    }
    case EVENT_TAG_DIAGNOSTIC: {
      scanOptionalHandle(bytes, cursor, tag);
      enumValue(DIAGNOSTIC_SEVERITIES, u8(bytes, cursor), cursor.offset - 1, "diagnostic severity");
      const code = textLength(bytes, cursor, limits, true, tag);
      const detail = textLength(bytes, cursor, limits, false, tag);
      const total = code + detail;
      if (total > limits.maxDiagnosticBytes) {
        throw new SemanticEventDecoderError(
          "SYTUI_EVENT_LIMIT_EXCEEDED",
          `diagnostic bytes limit exceeded: ${total} > ${limits.maxDiagnosticBytes}`,
          { offset: tagOffset, actual: total, maximum: limits.maxDiagnosticBytes, tag },
        );
      }
      return { textBytes: total, diagnosticBytes: total };
    }
    case EVENT_TAG_LIFECYCLE:
      nonZero(u64(bytes, cursor), "session id", cursor);
      enumValue(LIFECYCLE_OUTCOMES, u8(bytes, cursor), cursor.offset - 1, "lifecycle outcome");
      return {
        textBytes: optionalTextLength(bytes, cursor, limits, tag),
        diagnosticBytes: 0,
      };
    default:
      throw unknownEvent(tag, tagOffset);
  }
}

function text(
  bytes: Uint8Array,
  cursor: Cursor,
  limits: NormalizedLimits,
  required: boolean,
  tag: number,
): string {
  const length = u32(bytes, cursor);
  if (length > limits.maxTextBytes) {
    throw new SemanticEventDecoderError(
      "SYTUI_EVENT_LIMIT_EXCEEDED",
      `text bytes limit exceeded: ${length} > ${limits.maxTextBytes}`,
      { actual: length, maximum: limits.maxTextBytes, tag },
    );
  }
  const payload = take(bytes, cursor, length);
  if (required && length === 0) throw invalidValue("text must not be empty", cursor.offset, tag);
  try {
    return TEXT_DECODER.decode(payload);
  } catch (cause: unknown) {
    throw new SemanticEventDecoderError("SYTUI_EVENT_INVALID_UTF8", "text is not valid UTF-8", {
      offset: cursor.offset - length,
      tag,
      cause,
    });
  }
}

function readEvent(
  bytes: Uint8Array,
  cursor: Cursor,
  limits: NormalizedLimits,
  revision: SemanticEventRevision,
): SemanticEvent {
  const tagOffset = cursor.offset;
  const tag = u8(bytes, cursor);
  const sequence = nonZero(u64(bytes, cursor), "event sequence", cursor);
  switch (tag) {
    case EVENT_TAG_KEY: {
      const target = optionalHandle(bytes, cursor, tag);
      const token = optionalToken(bytes, cursor, tag);
      const key = text(bytes, cursor, limits, true, tag);
      const textValue = optionalMarker(bytes, cursor, tag)
        ? text(bytes, cursor, limits, false, tag)
        : null;
      const modifierBits = u16(bytes, cursor);
      return Object.freeze({
        kind: "key" as const,
        sequence,
        target,
        token,
        key,
        text: textValue,
        modifiers: modifiers(modifierBits, cursor.offset - 2, revision),
        modifierBits,
        phase: enumValue(KEY_PHASES, u8(bytes, cursor), cursor.offset - 1, "key phase"),
      });
    }
    case EVENT_TAG_POINTER:
      return readPointerEvent(bytes, cursor, sequence, tagOffset, revision);
    case EVENT_TAG_RESIZE: {
      const columns = u16(bytes, cursor);
      const rows = u16(bytes, cursor);
      if (columns === 0 || rows === 0)
        throw invalidValue("viewport dimensions must be non-zero", tagOffset, tag);
      return Object.freeze({ kind: "resize" as const, sequence, columns, rows });
    }
    case EVENT_TAG_FOCUS:
      return Object.freeze({
        kind: "focus" as const,
        sequence,
        target: optionalHandle(bytes, cursor, tag),
        focused: bool(bytes, cursor, tag),
      });
    case EVENT_TAG_COMMAND:
      return Object.freeze({
        kind: "command" as const,
        sequence,
        target: optionalHandle(bytes, cursor, tag),
        token: nonZero(u64(bytes, cursor), "callback token", cursor),
        command: text(bytes, cursor, limits, true, tag),
        outcome: enumValue(
          COMMAND_OUTCOMES,
          u8(bytes, cursor),
          cursor.offset - 1,
          "command outcome",
        ),
      });
    case EVENT_TAG_DIAGNOSTIC:
      return Object.freeze({
        kind: "diagnostic" as const,
        sequence,
        target: optionalHandle(bytes, cursor, tag),
        severity: enumValue(
          DIAGNOSTIC_SEVERITIES,
          u8(bytes, cursor),
          cursor.offset - 1,
          "diagnostic severity",
        ),
        code: text(bytes, cursor, limits, true, tag),
        detail: text(bytes, cursor, limits, false, tag),
      });
    case EVENT_TAG_LIFECYCLE:
      return Object.freeze({
        kind: "lifecycle" as const,
        sequence,
        session: nonZero(u64(bytes, cursor), "session id", cursor),
        outcome: enumValue(
          LIFECYCLE_OUTCOMES,
          u8(bytes, cursor),
          cursor.offset - 1,
          "lifecycle outcome",
        ),
        detail: optionalMarker(bytes, cursor, tag) ? text(bytes, cursor, limits, false, tag) : null,
      });
    default:
      throw unknownEvent(tag, tagOffset);
  }
}

function readPointerEvent(
  bytes: Uint8Array,
  cursor: Cursor,
  sequence: bigint,
  tagOffset: number,
  revision: SemanticEventRevision,
): SemanticEvent {
  const target = optionalHandle(bytes, cursor, EVENT_TAG_POINTER);
  const pointer = nonZero(u64(bytes, cursor), "pointer id", cursor);
  const phase = enumValue(POINTER_PHASES, u8(bytes, cursor), cursor.offset - 1, "pointer phase");
  const button = enumValue(POINTER_BUTTONS, u8(bytes, cursor), cursor.offset - 1, "pointer button");
  const column = i32(bytes, cursor);
  const row = i32(bytes, cursor);
  const deltaColumn = i32(bytes, cursor);
  const deltaRow = i32(bytes, cursor);
  const modifierBits = u16(bytes, cursor);
  return Object.freeze({
    kind: "pointer" as const,
    sequence,
    target,
    pointer,
    phase,
    button,
    column: coordinate(column, tagOffset),
    row: coordinate(row, tagOffset),
    deltaColumn: delta(deltaColumn, tagOffset),
    deltaRow: delta(deltaRow, tagOffset),
    modifiers: modifiers(modifierBits, cursor.offset - 2, revision),
    modifierBits,
  });
}

/** Decode one complete little-endian semantic event batch. */
export function decodeSemanticEventBatch(
  bytes: Uint8Array,
  options: SemanticEventDecoderLimits = {},
): SemanticEventBatch {
  ensureInput(bytes);
  const limits = normalizeLimits(options);
  if (bytes.length > limits.maxEventBytes) {
    throw new SemanticEventDecoderError(
      "SYTUI_EVENT_LIMIT_EXCEEDED",
      `event bytes limit exceeded: ${bytes.length} > ${limits.maxEventBytes}`,
      { actual: bytes.length, maximum: limits.maxEventBytes },
    );
  }
  if (bytes.length < EVENT_HEADER_BYTES) failTruncated(bytes, 0, EVENT_HEADER_BYTES);
  for (let index = 0; index < EVENT_MAGIC.length; index += 1) {
    if (bytes[index] !== EVENT_MAGIC[index]) {
      throw new SemanticEventDecoderError(
        "SYTUI_EVENT_INVALID_MAGIC",
        "event batch magic is invalid",
        {
          offset: index,
        },
      );
    }
  }
  const header = new Cursor();
  header.offset = EVENT_MAGIC.length;
  const revision = Object.freeze({ major: u16(bytes, header), minor: u16(bytes, header) });
  if (
    revision.major !== CURRENT_PROTOCOL_REVISION.major ||
    revision.minor > CURRENT_PROTOCOL_REVISION.minor
  ) {
    throw new SemanticEventDecoderError(
      "SYTUI_EVENT_REVISION_UNSUPPORTED",
      `protocol revision ${revision.major}.${revision.minor} is not supported`,
      { offset: 4 },
    );
  }
  const count = u16(bytes, header);
  if (count > limits.maxRecords || count > MAX_EVENT_RECORDS) {
    throw new SemanticEventDecoderError(
      "SYTUI_EVENT_LIMIT_EXCEEDED",
      `event records limit exceeded: ${count} > ${limits.maxRecords}`,
      { offset: 8, actual: count, maximum: limits.maxRecords },
    );
  }
  const minimumRecords = EVENT_HEADER_BYTES + count * 9;
  if (bytes.length < minimumRecords)
    failTruncated(bytes, header.offset, minimumRecords - header.offset);
  const scan = new Cursor();
  scan.offset = header.offset;
  let textBytes = 0;
  let diagnosticBytes = 0;
  for (let index = 0; index < count; index += 1) {
    const result = scanEvent(bytes, scan, limits, revision);
    textBytes += result.textBytes;
    diagnosticBytes += result.diagnosticBytes;
    if (textBytes > limits.maxTextBytes) {
      throw new SemanticEventDecoderError(
        "SYTUI_EVENT_LIMIT_EXCEEDED",
        `text bytes limit exceeded: ${textBytes} > ${limits.maxTextBytes}`,
        { actual: textBytes, maximum: limits.maxTextBytes },
      );
    }
    if (diagnosticBytes > limits.maxDiagnosticBytes) {
      throw new SemanticEventDecoderError(
        "SYTUI_EVENT_LIMIT_EXCEEDED",
        `diagnostic bytes limit exceeded: ${diagnosticBytes} > ${limits.maxDiagnosticBytes}`,
        { actual: diagnosticBytes, maximum: limits.maxDiagnosticBytes },
      );
    }
  }
  if (scan.offset !== bytes.length) {
    throw new SemanticEventDecoderError(
      "SYTUI_EVENT_TRAILING_BYTES",
      `event batch has ${bytes.length - scan.offset} trailing bytes at offset ${scan.offset}`,
      { offset: scan.offset, remaining: bytes.length - scan.offset },
    );
  }
  const decode = new Cursor();
  decode.offset = header.offset;
  const events: SemanticEvent[] = [];
  for (let index = 0; index < count; index += 1) {
    events.push(readEvent(bytes, decode, limits, revision));
  }
  return Object.freeze({ revision, events: Object.freeze(events) });
}

/** Alias retained for callers that refer to the protocol type as EventBatch. */
export const decodeEventBatch = decodeSemanticEventBatch;
export type DecodedSemanticEvent = SemanticEvent;
export type EventBatch = SemanticEventBatch;
export type EventKind = SemanticEvent["kind"];
export const SemanticEventDecodeError = SemanticEventDecoderError;
