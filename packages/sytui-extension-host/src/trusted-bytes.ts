import { createHash } from "node:crypto";

const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_HAS_OWN = Object.hasOwn;
const OBJECT_GET_PROTOTYPE_OF: (value: object) => object = Object.getPrototypeOf;
const REFLECT_APPLY = Reflect.apply;
const TEXT_DECODER = new TextDecoder("utf-8", { fatal: true });
const TEXT_DECODER_DECODE = captureMethod<TextDecoder, [Uint8Array], string>(
  TextDecoder.prototype,
  "decode",
);
const TEXT_ENCODER = new TextEncoder();
const TEXT_ENCODER_ENCODE = captureMethod<TextEncoder, [string], Uint8Array>(
  TextEncoder.prototype,
  "encode",
);
const UINT8_ARRAY = Uint8Array;
const HASH_FACTORY = createHash;
const HASH_PROBE = HASH_FACTORY("sha256");
const HASH_PROTOTYPE: object = OBJECT_GET_PROTOTYPE_OF(HASH_PROBE);
type Hash = ReturnType<typeof createHash>;
const HASH_UPDATE = captureMethod<Hash, [Uint8Array], Hash>(HASH_PROTOTYPE, "update");
const HASH_DIGEST = captureMethod<Hash, ["hex"], string>(HASH_PROTOTYPE, "digest");
const NUMBER_IS_SAFE_INTEGER = Number.isSafeInteger;

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_CODE_A = 65;
const BASE64_CODE_Z = 90;
const BASE64_CODE_a = 97;
const BASE64_CODE_z = 122;
const BASE64_CODE_0 = 48;
const BASE64_CODE_9 = 57;
const BASE64_CODE_PLUS = 43;
const BASE64_CODE_SLASH = 47;
const BASE64_CODE_EQUALS = 61;
const STRING_CHAR_CODE_AT = captureMethod<string, [number], number>(String.prototype, "charCodeAt");
const STRING_CHAR_AT = captureMethod<string, [number], string>(String.prototype, "charAt");
const UINT32_MAX = 0xffff_ffff;

export function encodeUtf8(value: string): Uint8Array {
  return REFLECT_APPLY(TEXT_ENCODER_ENCODE, TEXT_ENCODER, [value]);
}

export function decodeUtf8(value: Uint8Array): string {
  return REFLECT_APPLY(TEXT_DECODER_DECODE, TEXT_DECODER, [value]);
}

/** Decode child-process output without relying on mutable Buffer methods. */
export function decodeProcessOutput(
  value: Uint8Array | string | null | undefined,
): string | undefined {
  if (value === null || value === undefined) return undefined;
  return typeof value === "string" ? value : decodeUtf8(value);
}

export function emptyBytes(): Uint8Array {
  return new UINT8_ARRAY(0);
}

export function copyBytes(value: Uint8Array, start = 0, end = value.byteLength): Uint8Array {
  if (
    !NUMBER_IS_SAFE_INTEGER(start) ||
    !NUMBER_IS_SAFE_INTEGER(end) ||
    start < 0 ||
    end < start ||
    end > value.byteLength
  ) {
    throw new RangeError("byte copy bounds are invalid");
  }
  const output = new UINT8_ARRAY(end - start);
  for (let index = start; index < end; index += 1) {
    output[index - start] = value[index] ?? 0;
  }
  return output;
}

export function concatBytes(left: Uint8Array, right: Uint8Array): Uint8Array {
  const output = new UINT8_ARRAY(left.byteLength + right.byteLength);
  for (let index = 0; index < left.byteLength; index += 1) {
    output[index] = left[index] ?? 0;
  }
  for (let index = 0; index < right.byteLength; index += 1) {
    output[left.byteLength + index] = right[index] ?? 0;
  }
  return output;
}

/** Encode one UTF-8 JSON frame with its canonical four-byte big-endian length. */
export function lengthPrefixedUtf8(value: string, limit: number): Uint8Array | null {
  if (!NUMBER_IS_SAFE_INTEGER(limit) || limit < 0) return null;
  const payload = encodeUtf8(value);
  if (payload.byteLength > limit || payload.byteLength > UINT32_MAX) return null;
  const packet = new UINT8_ARRAY(payload.byteLength + 4);
  writeUint32Be(packet, payload.byteLength, 0);
  for (let index = 0; index < payload.byteLength; index += 1) {
    packet[index + 4] = payload[index] ?? 0;
  }
  return packet;
}

export function readUint32Be(value: Uint8Array, offset: number): number {
  if (!NUMBER_IS_SAFE_INTEGER(offset) || offset < 0 || offset + 4 > value.byteLength) {
    throw new RangeError("byte length prefix is truncated");
  }
  return (
    (((value[offset] ?? 0) << 24) |
      ((value[offset + 1] ?? 0) << 16) |
      ((value[offset + 2] ?? 0) << 8) |
      (value[offset + 3] ?? 0)) >>>
    0
  );
}

export function writeUint32Be(value: Uint8Array, length: number, offset: number): void {
  if (
    !NUMBER_IS_SAFE_INTEGER(length) ||
    length < 0 ||
    length > UINT32_MAX ||
    !NUMBER_IS_SAFE_INTEGER(offset) ||
    offset < 0 ||
    offset + 4 > value.byteLength
  ) {
    throw new RangeError("byte length prefix is invalid");
  }
  value[offset] = Math.floor(length / 0x1000000) & 0xff;
  value[offset + 1] = Math.floor(length / 0x10000) & 0xff;
  value[offset + 2] = Math.floor(length / 0x100) & 0xff;
  value[offset + 3] = length & 0xff;
}

/** Decode only canonical standard base64 into host-owned bytes. */
export function decodeCanonicalBase64(value: string, maxBytes: number): Uint8Array | null {
  if (
    value.length === 0 ||
    value.length % 4 !== 0 ||
    !NUMBER_IS_SAFE_INTEGER(maxBytes) ||
    maxBytes < 1
  ) {
    return null;
  }
  const padding = trailingPadding(value);
  if (padding > 2) return null;
  const byteLength = (value.length / 4) * 3 - padding;
  if (byteLength <= 0 || byteLength > maxBytes) return null;
  const output = new UINT8_ARRAY(byteLength);
  let outputOffset = 0;
  for (let offset = 0; offset < value.length; offset += 4) {
    const group = decodeBase64Group(value, offset, offset + 4 === value.length);
    if (group === null) return null;
    outputOffset = writeBase64Group(output, outputOffset, byteLength, group);
  }
  return encodeCanonicalBase64(output) === value ? output : null;
}

export function encodeCanonicalBase64(value: Uint8Array): string {
  let output = "";
  for (let offset = 0; offset < value.byteLength; offset += 3) {
    const first = value[offset] ?? 0;
    const hasSecond = offset + 1 < value.byteLength;
    const hasThird = offset + 2 < value.byteLength;
    const second = hasSecond ? (value[offset + 1] ?? 0) : 0;
    const third = hasThird ? (value[offset + 2] ?? 0) : 0;
    output += base64Character(first >> 2);
    output += base64Character(((first & 0x03) << 4) | (second >> 4));
    output += hasSecond ? base64Character(((second & 0x0f) << 2) | (third >> 6)) : "=";
    output += hasThird ? base64Character(third & 0x3f) : "=";
  }
  return output;
}

export function sha256Hex(value: Uint8Array): string {
  const hash = HASH_FACTORY("sha256");
  REFLECT_APPLY(HASH_UPDATE, hash, [value]);
  return REFLECT_APPLY(HASH_DIGEST, hash, ["hex"]);
}

interface Base64Group {
  readonly first: number;
  readonly second: number;
  readonly third: number;
  readonly fourth: number;
}

function trailingPadding(value: string): number {
  let padding = 0;
  if (charCodeAt(value, value.length - 1) === BASE64_CODE_EQUALS) padding += 1;
  if (charCodeAt(value, value.length - 2) === BASE64_CODE_EQUALS) padding += 1;
  return padding;
}

function decodeBase64Group(value: string, offset: number, isFinal: boolean): Base64Group | null {
  const first = base64Value(value, offset);
  const second = base64Value(value, offset + 1);
  const third = base64Value(value, offset + 2);
  const fourth = base64Value(value, offset + 3);
  if (first < 0 || second < 0 || third < -2 || fourth < -2) return null;
  if (!isFinal && (third < 0 || fourth < 0)) return null;
  if (third === -2 && (!isFinal || fourth !== -2 || (second & 0x0f) !== 0)) return null;
  if (fourth === -2 && (third === -1 || (third >= 0 && (third & 0x03) !== 0))) return null;
  return { first, second, third, fourth };
}

function writeBase64Group(
  output: Uint8Array,
  outputOffset: number,
  byteLength: number,
  group: Base64Group,
): number {
  const firstByte = (group.first << 2) | (group.second >> 4);
  output[outputOffset] = firstByte;
  let nextOffset = outputOffset + 1;
  if (nextOffset < byteLength && group.third >= 0) {
    output[nextOffset] = ((group.second & 0x0f) << 4) | (group.third >> 2);
    nextOffset += 1;
  }
  if (nextOffset < byteLength && group.fourth >= 0) {
    output[nextOffset] = ((group.third & 0x03) << 6) | group.fourth;
    nextOffset += 1;
  }
  return nextOffset;
}

function base64Value(value: string, offset: number): number {
  const code = charCodeAt(value, offset);
  if (code === BASE64_CODE_EQUALS) return -2;
  if (code >= BASE64_CODE_A && code <= BASE64_CODE_Z) return code - BASE64_CODE_A;
  if (code >= BASE64_CODE_a && code <= BASE64_CODE_z) return code - BASE64_CODE_a + 26;
  if (code >= BASE64_CODE_0 && code <= BASE64_CODE_9) return code - BASE64_CODE_0 + 52;
  if (code === BASE64_CODE_PLUS) return 62;
  if (code === BASE64_CODE_SLASH) return 63;
  return -1;
}

function charCodeAt(value: string, offset: number): number {
  return REFLECT_APPLY(STRING_CHAR_CODE_AT, value, [offset]);
}

function base64Character(value: number): string {
  return REFLECT_APPLY(STRING_CHAR_AT, BASE64_ALPHABET, [value]);
}

type CapturedMethod<Receiver, Arguments extends readonly unknown[], Result> = (
  this: Receiver,
  ...arguments_: Arguments
) => Result;

function captureMethod<Receiver, Arguments extends readonly unknown[], Result>(
  prototype: object,
  key: PropertyKey,
): CapturedMethod<Receiver, Arguments, Result> {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(prototype, key);
  if (descriptor === undefined || !OBJECT_HAS_OWN(descriptor, "value")) {
    throw new TypeError("required intrinsic method is unavailable");
  }
  const candidate: unknown = descriptor.value;
  if (!isCapturedMethod<Receiver, Arguments, Result>(candidate)) {
    throw new TypeError("required intrinsic method is unavailable");
  }
  return candidate;
}

function isCapturedMethod<Receiver, Arguments extends readonly unknown[], Result>(
  value: unknown,
): value is CapturedMethod<Receiver, Arguments, Result> {
  return typeof value === "function";
}
