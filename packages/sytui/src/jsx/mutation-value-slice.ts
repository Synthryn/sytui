import {
  encodeGradient,
  encodeShadow,
  readPaintValue,
  snapshotGradient,
  snapshotShadow,
  type SliceGradient,
  type SliceShadow,
} from "./paint-value-slice.ts";
import { SliceMutationError } from "./mutation-slice-error.ts";
import { NATIVE_WIRE_LIMITS } from "../spec/index.ts";
import { textByteLength } from "./text-bytes.ts";

const SLICE_MAX_PROPERTY_BYTES = NATIVE_WIRE_LIMITS.maxTextBytes;
/** Maximum bytes in one binary media property value, budgeted apart from text. */
export const SLICE_MAX_MEDIA_BYTES = NATIVE_WIRE_LIMITS.maxMediaBytes;

export type SlicePropertyValue =
  | Readonly<{ readonly kind: "bool"; readonly value: boolean }>
  | Readonly<{ readonly kind: "integer"; readonly value: bigint }>
  | Readonly<{ readonly kind: "text"; readonly value: string }>
  | Readonly<{ readonly kind: "bytes"; readonly value: Uint8Array }>
  | Readonly<{ readonly kind: "gradient"; readonly value: SliceGradient | null }>
  | Readonly<{ readonly kind: "shadow"; readonly value: SliceShadow | null }>;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

function propertyEnvelope(input: unknown): { readonly kind: unknown; readonly value: unknown } {
  if (input === null || typeof input !== "object" || Array.isArray(input))
    throw new SliceMutationError("invalid-value", "property value must be a record");
  const kind = Object.getOwnPropertyDescriptor(input, "kind");
  const value = Object.getOwnPropertyDescriptor(input, "value");
  if (kind === undefined || value === undefined || !("value" in kind) || !("value" in value))
    throw new SliceMutationError("invalid-value", "property fields must be own data properties");
  return { kind: kind.value as unknown, value: value.value as unknown };
}

export function validatePropertyValue(input: unknown): asserts input is SlicePropertyValue {
  const value = propertyEnvelope(input);
  switch (value.kind) {
    case "bool":
      if (typeof value.value !== "boolean") {
        throw new SliceMutationError("invalid-value", "boolean property value is malformed");
      }
      return;
    case "integer":
      if (
        typeof value.value !== "bigint" ||
        value.value < -(1n << 63n) ||
        value.value > (1n << 63n) - 1n
      ) {
        throw new SliceMutationError("invalid-value", "integer property value is outside int64");
      }
      return;
    case "text":
      if (typeof value.value !== "string")
        throw new SliceMutationError("invalid-text", "text must be a string");
      textByteLength(value.value);
      return;
    case "bytes":
      if (!(value.value instanceof Uint8Array) || value.value.byteLength > SLICE_MAX_MEDIA_BYTES) {
        throw new SliceMutationError("batch-limit", "byte property value exceeds its byte limit");
      }
      return;
    case "gradient":
      snapshotGradient(value.value);
      return;
    case "shadow":
      snapshotShadow(value.value);
      return;
    default:
      throw new SliceMutationError("invalid-value", "property value kind is unknown");
  }
}

/** The text bytes of an already validated property value. */
export function propertyValueTextBytes(value: SlicePropertyValue): number {
  return value.kind === "text" ? textByteLength(value.value) : 0;
}

/** The media bytes of an already validated property value. */
export function propertyValueMediaBytes(value: SlicePropertyValue): number {
  return value.kind === "bytes" ? value.value.byteLength : 0;
}

export function encodePropertyValue(value: SlicePropertyValue): Uint8Array {
  const envelope = propertyEnvelope(value);
  if (envelope.kind === "gradient") return encodeGradient(envelope.value);
  if (envelope.kind === "shadow") return encodeShadow(envelope.value);
  validatePropertyValue(value);
  switch (value.kind) {
    case "bool":
      return Uint8Array.from([0, value.value ? 1 : 0]);
    case "integer": {
      const bytes = new Uint8Array(1 + 8);
      bytes[0] = 1;
      new DataView(bytes.buffer).setBigInt64(1, value.value, true);
      return bytes;
    }
    case "text": {
      const text = encodeText(value.value);
      const bytes = new Uint8Array(1 + 4 + text.byteLength);
      bytes[0] = 2;
      new DataView(bytes.buffer).setUint32(1, text.byteLength, true);
      bytes.set(text, 5);
      return bytes;
    }
    case "bytes": {
      const bytes = new Uint8Array(1 + 4 + value.value.byteLength);
      bytes[0] = 3;
      new DataView(bytes.buffer).setUint32(1, value.value.byteLength, true);
      bytes.set(value.value, 5);
      return bytes;
    }
    case "gradient":
    case "shadow":
      throw new SliceMutationError("invalid-value", "property value changed during encoding");
    default:
      throw new SliceMutationError("invalid-value", "property value kind is unknown");
  }
}

export function readPropertyValue(
  view: DataView,
  offset: number,
): { readonly value: SlicePropertyValue; readonly offset: number } {
  const kind = readU8(view, offset);
  switch (kind) {
    case 0: {
      const boolean = readU8(view, offset + 1);
      if (boolean !== 0 && boolean !== 1) {
        throw new SliceMutationError("invalid-value", "boolean property value is malformed");
      }
      return { value: { kind: "bool", value: boolean === 1 }, offset: offset + 2 };
    }
    case 1:
      return {
        value: { kind: "integer", value: readI64(view, offset + 1) },
        offset: offset + 1 + 8,
      };
    case 2: {
      const text = readText(view, offset + 1);
      return { value: { kind: "text", value: text.value }, offset: text.offset };
    }
    case 3: {
      const length = readU32(view, offset + 1);
      if (length > SLICE_MAX_MEDIA_BYTES) {
        throw new SliceMutationError("batch-limit", "byte property value exceeds its byte limit");
      }
      const payloadOffset = offset + 1 + 4;
      ensureAvailable(view, payloadOffset, length);
      const payload = new Uint8Array(view.buffer, view.byteOffset + payloadOffset, length).slice();
      return { value: { kind: "bytes", value: payload }, offset: payloadOffset + length };
    }
    case 4:
    case 5:
      return readPaintValue(view, offset, kind);
    default:
      throw new SliceMutationError("invalid-value", `property value kind ${kind} is unknown`);
  }
}

function encodeText(value: string): Uint8Array {
  if (typeof value !== "string") {
    throw new SliceMutationError("invalid-text", "text must be a string");
  }
  const bytes = textEncoder.encode(value);
  if (bytes.byteLength > SLICE_MAX_PROPERTY_BYTES) {
    throw new SliceMutationError("batch-limit", "text exceeds its byte limit");
  }
  return bytes;
}

function readText(
  view: DataView,
  offset: number,
): { readonly value: string; readonly offset: number } {
  const length = readU32(view, offset);
  if (length > SLICE_MAX_PROPERTY_BYTES) {
    throw new SliceMutationError("batch-limit", "text exceeds its byte limit");
  }
  const payloadOffset = offset + 4;
  ensureAvailable(view, payloadOffset, length);
  try {
    return {
      value: textDecoder.decode(
        new Uint8Array(view.buffer, view.byteOffset + payloadOffset, length),
      ),
      offset: payloadOffset + length,
    };
  } catch (cause: unknown) {
    throw new SliceMutationError("invalid-text", "text is not valid UTF-8", { cause });
  }
}

function ensureAvailable(view: DataView, offset: number, length: number): void {
  if (offset < 0 || length < 0 || offset > view.byteLength - length) {
    throw new SliceMutationError("truncated", "property value payload is truncated");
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

function readI64(view: DataView, offset: number): bigint {
  ensureAvailable(view, offset, 8);
  return view.getBigInt64(offset, true);
}
