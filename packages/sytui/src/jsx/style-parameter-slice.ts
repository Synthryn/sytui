import { unreachable } from "../runtime/unreachable.ts";
import { SliceMutationError } from "./mutation-slice-error.ts";

export const SLICE_MAX_STYLE_PARAMETER_SLOTS = 64;
export const SLICE_MAX_STYLE_PARAMETER_VALUE_BYTES = 4_096;
export const SLICE_STYLE_PARAMETER_VALUE_TAGS = Object.freeze({
  bool: 0,
  integer: 1,
  fixedPoint: 2,
  fraction: 3,
  length: 4,
  color: 5,
  semanticColor: 6,
  text: 7,
  bytes: 8,
  enum: 9,
} as const);

const MAX_U64 = (1n << 64n) - 1n;
const U64_BYTES = 8;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export interface SliceStyleParameterId {
  readonly program: bigint;
  readonly slotOwner: bigint;
  readonly slotGeneration: number;
  readonly slotIndex: number;
}

export type SliceStyleParameterLength =
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "fixed"; readonly value: number }>
  | Readonly<{ readonly kind: "percent"; readonly value: number }>
  | Readonly<{ readonly kind: "flex"; readonly grow: number; readonly shrink: number }>;

export type SliceStyleParameterSemanticColor =
  | string
  | Readonly<{ readonly kind: "token"; readonly name: "terminal-default" }>
  | Readonly<{ readonly kind: "ansi16" | "ansi256"; readonly index: number }>;

export type SliceStyleParameterValue =
  | Readonly<{ readonly kind: "bool"; readonly value: boolean }>
  | Readonly<{ readonly kind: "integer"; readonly value: bigint }>
  | Readonly<{ readonly kind: "fixed-point"; readonly raw: bigint; readonly scale: number }>
  | Readonly<{
      readonly kind: "fraction";
      readonly numerator: bigint;
      readonly denominator: bigint;
    }>
  | Readonly<{ readonly kind: "length"; readonly value: SliceStyleParameterLength }>
  | Readonly<{
      readonly kind: "color";
      readonly red: number;
      readonly green: number;
      readonly blue: number;
      readonly alpha: number;
    }>
  | Readonly<{
      readonly kind: "semantic-color";
      readonly value: SliceStyleParameterSemanticColor;
    }>
  | Readonly<{ readonly kind: "text"; readonly value: string }>
  | Readonly<{ readonly kind: "bytes"; readonly value: Uint8Array }>
  | Readonly<{ readonly kind: "enum"; readonly value: string }>;

export interface SliceStyleParameterOperation {
  readonly kind: "set-style-parameter";
  readonly parameter: SliceStyleParameterId;
  readonly value: SliceStyleParameterValue;
}

export function validateStyleParameterId(parameter: SliceStyleParameterId): void {
  assertU64(parameter.program, "style program");
  assertU64(parameter.slotOwner, "style slot owner");
  assertU32(parameter.slotGeneration, "style slot generation");
  assertU32(parameter.slotIndex, "style slot index");
  if (parameter.slotIndex >= SLICE_MAX_STYLE_PARAMETER_SLOTS) {
    throw new SliceMutationError("batch-limit", "style parameter slot index exceeds its bound");
  }
}

export function validateStyleParameterValue(value: SliceStyleParameterValue): void {
  switch (value.kind) {
    case "bool":
      validateBoolean(value.value, "style parameter boolean");
      return;
    case "integer":
      validateInt64(value.value, "style parameter integer");
      return;
    case "fixed-point":
      validateInt64(value.raw, "style parameter fixed-point");
      assertByte(value.scale, "style parameter fixed-point scale");
      return;
    case "fraction":
      validateInt64(value.numerator, "style parameter fraction numerator");
      validateDenominator(value.denominator);
      return;
    case "length":
      validateStyleParameterLength(value.value);
      return;
    case "color":
      validateColor(value);
      return;
    case "semantic-color":
      semanticColorToken(value.value);
      return;
    case "text":
      encodeStyleParameterText(value.value, true);
      return;
    case "enum":
      encodeStyleParameterText(value.value);
      return;
    case "bytes":
      validateBytes(value.value);
      return;
    default:
      throw new SliceMutationError("invalid-value", "style parameter value kind is unknown");
  }
}

export function styleParameterValueTextBytes(value: SliceStyleParameterValue): number {
  validateStyleParameterValue(value);
  switch (value.kind) {
    case "semantic-color": {
      const token = semanticColorToken(value.value);
      return token === undefined ? 0 : textEncoder.encode(token).byteLength;
    }
    case "text":
    case "enum":
      return textEncoder.encode(value.value).byteLength;
    case "bytes":
      return value.value.byteLength;
    case "bool":
    case "integer":
    case "fixed-point":
    case "fraction":
    case "length":
    case "color":
      return 0;
    default:
      return unreachable(value);
  }
}

export function encodeStyleParameterOperation(operation: SliceStyleParameterOperation): Uint8Array {
  validateStyleParameterId(operation.parameter);
  const value = encodeStyleParameterValue(operation.value);
  const bytes = new Uint8Array(1 + U64_BYTES + U64_BYTES + 4 + 4 + value.byteLength);
  bytes[0] = 17;
  writeU64(bytes, 1, operation.parameter.program);
  writeU64(bytes, 1 + U64_BYTES, operation.parameter.slotOwner);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(1 + U64_BYTES * 2, operation.parameter.slotGeneration, true);
  view.setUint32(1 + U64_BYTES * 2 + 4, operation.parameter.slotIndex, true);
  bytes.set(value, 1 + U64_BYTES * 2 + 8);
  return bytes;
}

export function encodeStyleParameterValue(value: SliceStyleParameterValue): Uint8Array {
  if (value.kind === "semantic-color") {
    const snapshot = snapshotSemanticColor(ownColorField(value, "value"));
    if (typeof snapshot === "object" && snapshot.kind !== "token")
      return Uint8Array.from([6, snapshot.kind === "ansi16" ? 2 : 3, snapshot.index]);
    const token =
      typeof snapshot === "string"
        ? snapshot === "terminal-default"
          ? undefined
          : snapshot
        : snapshot.name;
    return token === undefined
      ? Uint8Array.from([6, 0])
      : Uint8Array.from([6, 1, ...textBytes(token)]);
  }
  validateStyleParameterValue(value);
  switch (value.kind) {
    case "bool":
      return Uint8Array.from([0, value.value ? 1 : 0]);
    case "integer":
      return integerBytes(1, value.value);
    case "fixed-point": {
      const bytes = new Uint8Array(1 + 8 + 1);
      bytes[0] = 2;
      const view = new DataView(bytes.buffer);
      view.setBigInt64(1, value.raw, true);
      view.setUint8(9, value.scale);
      return bytes;
    }
    case "fraction": {
      const bytes = new Uint8Array(1 + 8 + 8);
      bytes[0] = 3;
      const view = new DataView(bytes.buffer);
      view.setBigInt64(1, value.numerator, true);
      view.setBigUint64(9, value.denominator, true);
      return bytes;
    }
    case "length":
      return encodeLength(value.value);
    case "color":
      return Uint8Array.from([5, value.red, value.green, value.blue, value.alpha]);
    case "text":
      return Uint8Array.from([7, ...textBytes(value.value, true)]);
    case "bytes": {
      const bytes = new Uint8Array(1 + 4 + value.value.byteLength);
      bytes[0] = 8;
      new DataView(bytes.buffer).setUint32(1, value.value.byteLength, true);
      bytes.set(value.value, 5);
      return bytes;
    }
    case "enum":
      return Uint8Array.from([9, ...textBytes(value.value)]);
    default:
      throw new SliceMutationError("invalid-value", "style parameter value kind is unknown");
  }
}

export function readStyleParameterId(
  view: DataView,
  offset: number,
): { readonly value: SliceStyleParameterId; readonly offset: number } {
  const parameter = {
    program: readU64(view, offset),
    slotOwner: readU64(view, offset + U64_BYTES),
    slotGeneration: readU32(view, offset + U64_BYTES * 2),
    slotIndex: readU32(view, offset + U64_BYTES * 2 + 4),
  };
  validateStyleParameterId(parameter);
  return { value: parameter, offset: offset + U64_BYTES * 2 + 8 };
}

export function readStyleParameterValue(
  view: DataView,
  offset: number,
): { readonly value: SliceStyleParameterValue; readonly offset: number } {
  const tag = readU8(view, offset);
  if (tag === 0) return readBooleanValue(view, offset);
  if (tag === 1) {
    return { value: { kind: "integer", value: readI64(view, offset + 1) }, offset: offset + 9 };
  }
  if (tag === 2) {
    return {
      value: {
        kind: "fixed-point",
        raw: readI64(view, offset + 1),
        scale: readU8(view, offset + 9),
      },
      offset: offset + 10,
    };
  }
  if (tag === 3) {
    const denominator = readU64(view, offset + 9);
    validateDenominator(denominator);
    return {
      value: { kind: "fraction", numerator: readI64(view, offset + 1), denominator },
      offset: offset + 17,
    };
  }
  if (tag === 4) return readLengthValue(view, offset);
  if (tag === 5) return readColorValue(view, offset);
  if (tag === 6) return readSemanticColorValue(view, offset);
  if (tag === 7 || tag === 9) {
    const text = readStyleParameterText(view, offset + 1, tag === 7);
    return {
      value: { kind: tag === 7 ? "text" : "enum", value: text.value },
      offset: text.offset,
    };
  }
  if (tag === 8) {
    const length = readU32(view, offset + 1);
    if (length > SLICE_MAX_STYLE_PARAMETER_VALUE_BYTES) {
      throw new SliceMutationError("batch-limit", "style parameter bytes exceed their bound");
    }
    const payloadOffset = offset + 5;
    ensureAvailable(view, payloadOffset, length);
    const payload = new Uint8Array(view.buffer, view.byteOffset + payloadOffset, length).slice();
    return { value: { kind: "bytes", value: payload }, offset: payloadOffset + length };
  }
  throw new SliceMutationError("invalid-value", `style parameter value tag ${tag} is unknown`);
}

function validateBoolean(value: boolean, label: string): void {
  if (typeof value !== "boolean") {
    throw new SliceMutationError("invalid-value", `${label} is malformed`);
  }
}

function validateInt64(value: bigint, label: string): void {
  if (typeof value !== "bigint" || value < -(1n << 63n) || value > (1n << 63n) - 1n) {
    throw new SliceMutationError("invalid-value", `${label} is outside int64`);
  }
}

function validateDenominator(value: bigint): void {
  if (typeof value !== "bigint" || value <= 0n || value > MAX_U64) {
    throw new SliceMutationError("invalid-value", "style parameter denominator must be non-zero");
  }
}

function validateColor(value: Extract<SliceStyleParameterValue, { readonly kind: "color" }>): void {
  for (const channel of [value.red, value.green, value.blue, value.alpha]) {
    if (!Number.isInteger(channel) || channel < 0 || channel > 255) {
      throw new SliceMutationError("invalid-value", "style parameter color is malformed");
    }
  }
}

function validateBytes(value: Uint8Array): void {
  if (!(value instanceof Uint8Array) || value.byteLength > SLICE_MAX_STYLE_PARAMETER_VALUE_BYTES) {
    throw new SliceMutationError("batch-limit", "style parameter bytes exceed their bound");
  }
}

function validateStyleParameterLength(value: SliceStyleParameterLength): void {
  switch (value.kind) {
    case "auto":
      return;
    case "fixed":
      assertStyleParameterLength(value.value, 32_768, "fixed length");
      return;
    case "percent":
      assertStyleParameterLength(value.value, 100_000, "percentage length");
      return;
    case "flex":
      assertStyleParameterLength(value.grow, 1_000_000, "flex grow");
      assertStyleParameterLength(value.shrink, 1_000_000, "flex shrink");
      return;
    default:
      throw new SliceMutationError("invalid-value", "style parameter length kind is unknown");
  }
}

function assertStyleParameterLength(value: number, maximum: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new SliceMutationError("invalid-value", `style parameter ${label} is outside its bound`);
  }
}

function encodeStyleParameterText(value: string, allowEmpty = false): Uint8Array {
  const text = textEncoder.encode(value);
  if (
    (!allowEmpty && text.byteLength === 0) ||
    text.byteLength > SLICE_MAX_STYLE_PARAMETER_VALUE_BYTES
  ) {
    throw new SliceMutationError("batch-limit", "style parameter text exceeds its bound");
  }
  return text;
}

function textBytes(value: string, allowEmpty = false): Uint8Array {
  const bytes = encodeStyleParameterText(value, allowEmpty);
  const output = new Uint8Array(4 + bytes.byteLength);
  new DataView(output.buffer).setUint32(0, bytes.byteLength, true);
  output.set(bytes, 4);
  return output;
}

function integerBytes(tag: number, value: bigint): Uint8Array {
  const bytes = new Uint8Array(1 + 8);
  bytes[0] = tag;
  new DataView(bytes.buffer).setBigInt64(1, value, true);
  return bytes;
}

function encodeLength(value: SliceStyleParameterLength): Uint8Array {
  if (value.kind === "auto") return Uint8Array.from([4, 0]);
  if (value.kind === "fixed") return Uint8Array.from([4, ...lengthBytes(1, value.value)]);
  if (value.kind === "percent") return Uint8Array.from([4, ...lengthBytes(2, value.value)]);
  return Uint8Array.from([4, ...lengthFlexBytes(value.grow, value.shrink)]);
}

function lengthBytes(kind: number, value: number): Uint8Array {
  const bytes = new Uint8Array(1 + 4);
  bytes[0] = kind;
  new DataView(bytes.buffer).setUint32(1, value, true);
  return bytes;
}

function lengthFlexBytes(grow: number, shrink: number): Uint8Array {
  const bytes = new Uint8Array(1 + 4 + 4);
  bytes[0] = 3;
  const view = new DataView(bytes.buffer);
  view.setUint32(1, grow, true);
  view.setUint32(5, shrink, true);
  return bytes;
}

function readBooleanValue(
  view: DataView,
  offset: number,
): { readonly value: SliceStyleParameterValue; readonly offset: number } {
  const value = readU8(view, offset + 1);
  if (value > 1) {
    throw new SliceMutationError("invalid-value", "style parameter boolean is malformed");
  }
  return { value: { kind: "bool", value: value === 1 }, offset: offset + 2 };
}

function readLengthValue(
  view: DataView,
  offset: number,
): { readonly value: SliceStyleParameterValue; readonly offset: number } {
  const kind = readU8(view, offset + 1);
  if (kind === 0) return { value: { kind: "length", value: { kind: "auto" } }, offset: offset + 2 };
  if (kind === 1 || kind === 2) {
    return {
      value: {
        kind: "length",
        value: { kind: kind === 1 ? "fixed" : "percent", value: readU32(view, offset + 2) },
      },
      offset: offset + 6,
    };
  }
  if (kind === 3) {
    return {
      value: {
        kind: "length",
        value: {
          kind: "flex",
          grow: readU32(view, offset + 2),
          shrink: readU32(view, offset + 6),
        },
      },
      offset: offset + 10,
    };
  }
  throw new SliceMutationError("invalid-value", "style parameter length kind is unknown");
}

function readColorValue(
  view: DataView,
  offset: number,
): { readonly value: SliceStyleParameterValue; readonly offset: number } {
  return {
    value: {
      kind: "color",
      red: readU8(view, offset + 1),
      green: readU8(view, offset + 2),
      blue: readU8(view, offset + 3),
      alpha: readU8(view, offset + 4),
    },
    offset: offset + 5,
  };
}

function readSemanticColorValue(
  view: DataView,
  offset: number,
): { readonly value: SliceStyleParameterValue; readonly offset: number } {
  const kind = readU8(view, offset + 1);
  if (kind === 0) {
    return { value: { kind: "semantic-color", value: "terminal-default" }, offset: offset + 2 };
  }
  if (kind === 1) {
    const text = readStyleParameterText(view, offset + 2);
    return {
      value: {
        kind: "semantic-color",
        value:
          text.value === "terminal-default"
            ? { kind: "token", name: "terminal-default" }
            : text.value,
      },
      offset: text.offset,
    };
  }
  if (kind === 2 || kind === 3) {
    const color = {
      kind: kind === 2 ? ("ansi16" as const) : ("ansi256" as const),
      index: readU8(view, offset + 2),
    };
    semanticColorToken(color);
    return { value: { kind: "semantic-color", value: color }, offset: offset + 3 };
  }
  throw new SliceMutationError("invalid-value", "style parameter semantic color kind is unknown");
}

function ownColorField(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  if (descriptor === undefined || !("value" in descriptor))
    throw new SliceMutationError(
      "invalid-value",
      "semantic color fields must be own data properties",
    );
  return descriptor.value as unknown;
}

export function snapshotSemanticColor(value: unknown): SliceStyleParameterSemanticColor {
  if (typeof value === "string") {
    if (value !== "terminal-default") encodeStyleParameterText(value);
    return value;
  }
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new SliceMutationError("invalid-value", "semantic color must be a string or record");
  const kind = ownColorField(value, "kind");
  const field = kind === "token" ? "name" : "index";
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 2 || !keys.includes("kind") || !keys.includes(field))
    throw new SliceMutationError("invalid-value", "semantic color has unknown or missing fields");
  if (kind === "token") {
    if (ownColorField(value, "name") !== "terminal-default")
      throw new SliceMutationError("invalid-value", "semantic color token is malformed");
    return Object.freeze({ kind, name: "terminal-default" });
  }
  if (kind !== "ansi16" && kind !== "ansi256")
    throw new SliceMutationError("invalid-value", "semantic color kind is unknown");
  const index = ownColorField(value, "index");
  if (
    typeof index !== "number" ||
    !Number.isInteger(index) ||
    index < 0 ||
    index > (kind === "ansi16" ? 15 : 255)
  )
    throw new SliceMutationError(
      "invalid-value",
      "style parameter palette index is outside its bounds",
    );
  return Object.freeze({ kind, index });
}

function semanticColorToken(value: SliceStyleParameterSemanticColor): string | undefined {
  const snapshot = snapshotSemanticColor(value);
  if (typeof snapshot === "string") return snapshot === "terminal-default" ? undefined : snapshot;
  return snapshot.kind === "token" ? snapshot.name : undefined;
}

function readStyleParameterText(
  view: DataView,
  offset: number,
  allowEmpty = false,
): { readonly value: string; readonly offset: number } {
  const length = readU32(view, offset);
  if ((!allowEmpty && length === 0) || length > SLICE_MAX_STYLE_PARAMETER_VALUE_BYTES) {
    throw new SliceMutationError("batch-limit", "style parameter text exceeds its bound");
  }
  const payloadOffset = offset + 4;
  ensureAvailable(view, payloadOffset, length);
  let value: string;
  try {
    value = textDecoder.decode(
      new Uint8Array(view.buffer, view.byteOffset + payloadOffset, length),
    );
  } catch (cause: unknown) {
    throw new SliceMutationError("invalid-text", "style parameter text is not valid UTF-8", {
      cause,
    });
  }
  return { value, offset: payloadOffset + length };
}

function assertU64(value: bigint, label: string): void {
  if (typeof value !== "bigint" || value <= 0n || value > MAX_U64) {
    throw new SliceMutationError("invalid-identifier", `${label} must be a non-zero uint64`);
  }
}

function assertU32(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new SliceMutationError("invalid-value", `${label} must be a uint32`);
  }
}

function assertByte(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0 || value > 255) {
    throw new SliceMutationError("invalid-value", `${label} is malformed`);
  }
}

function writeU64(bytes: Uint8Array, offset: number, value: bigint): void {
  assertU64(value, "identifier");
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setBigUint64(offset, value, true);
}

function ensureAvailable(view: DataView, offset: number, length: number): void {
  if (offset < 0 || length < 0 || offset > view.byteLength - length) {
    throw new SliceMutationError("truncated", "style parameter payload is truncated");
  }
}

function readU8(view: DataView, offset: number): number {
  ensureAvailable(view, offset, 1);
  return view.getUint8(offset);
}

function readU32(view: DataView, offset: number): number {
  ensureAvailable(view, offset, 4);
  return view.getUint32(offset, true);
}

function readU64(view: DataView, offset: number): bigint {
  ensureAvailable(view, offset, U64_BYTES);
  return view.getBigUint64(offset, true);
}

function readI64(view: DataView, offset: number): bigint {
  ensureAvailable(view, offset, U64_BYTES);
  return view.getBigInt64(offset, true);
}
