import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  concatBytes,
  copyBytes,
  decodeCanonicalBase64,
  decodeProcessOutput,
  decodeUtf8,
  emptyBytes,
  encodeCanonicalBase64,
  encodeUtf8,
  lengthPrefixedUtf8,
  readUint32Be,
  sha256Hex,
  writeUint32Be,
} from "../src/trusted-bytes.ts";

const OBJECT_DEFINE_PROPERTY = Object.defineProperty;
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const HASH_PROBE = createHash("sha256");
const HASH_PROTOTYPE = Reflect.getPrototypeOf(HASH_PROBE);
if (HASH_PROTOTYPE === null) throw new Error("hash prototype is unavailable");

function replaceIntrinsic(target: object, property: PropertyKey, replacement: unknown): () => void {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(target, property);
  if (descriptor === undefined) throw new Error(`intrinsic ${String(property)} is unavailable`);
  OBJECT_DEFINE_PROPERTY(target, property, { ...descriptor, value: replacement });
  return (): void => {
    OBJECT_DEFINE_PROPERTY(target, property, descriptor);
  };
}

function requirePacket(value: Uint8Array | null): Uint8Array {
  if (value === null) throw new Error("test packet was not encoded");
  return value;
}

describe("trusted Component byte boundaries", () => {
  it("round-trips canonical UTF-8 and standard base64 without Buffer methods", () => {
    const source = "trusted é漢🙂";
    const bytes = encodeUtf8(source);
    const encoded = encodeCanonicalBase64(bytes);

    expect(decodeUtf8(bytes)).toBe(source);
    expect(decodeCanonicalBase64(encoded, bytes.byteLength)).toEqual(bytes);
    expect(decodeCanonicalBase64(encoded, bytes.byteLength - 1)).toBeNull();
    expect(decodeCanonicalBase64(`${encoded.slice(0, -1)}A`, bytes.byteLength)).toBeNull();
  });

  it("rejects malformed and non-canonical base64", () => {
    const invalid = ["", "A", "AAAA=", "AA=A", "A===", "////=", "AB==", "Zm9v\n"];

    for (const value of invalid) {
      expect(decodeCanonicalBase64(value, 64)).toBeNull();
    }
    expect(decodeCanonicalBase64("Zh==", 64)).toBeNull();
    expect(decodeCanonicalBase64("Zm8=", 64)).toEqual(encodeUtf8("fo"));
  });

  it("writes and reads bounded big-endian length prefixes", () => {
    const packet = requirePacket(lengthPrefixedUtf8("ready", 5));

    expect(readUint32Be(packet, 0)).toBe(5);
    expect(decodeUtf8(copyBytes(packet, 4))).toBe("ready");
    expect(lengthPrefixedUtf8("too long", 2)).toBeNull();

    const prefix = new Uint8Array(4);
    writeUint32Be(prefix, 0x1234_5678, 0);
    expect(readUint32Be(prefix, 0)).toBe(0x1234_5678);
    expect(concatBytes(emptyBytes(), prefix)).toEqual(prefix);
  });

  it("uses captured byte and hash methods after public intrinsics are replaced", () => {
    const source = "captured bytes";
    const bytes = encodeUtf8(source);
    const expectedDigest = createHash("sha256").update(bytes).digest("hex");
    const restores = [
      replaceIntrinsic(Buffer, "from", (): never => {
        throw new Error("tampered Buffer.from was called");
      }),
      replaceIntrinsic(Buffer, "alloc", (): never => {
        throw new Error("tampered Buffer.alloc was called");
      }),
      replaceIntrinsic(TextEncoder.prototype, "encode", (): never => {
        throw new Error("tampered TextEncoder.prototype.encode was called");
      }),
      replaceIntrinsic(TextDecoder.prototype, "decode", (): never => {
        throw new Error("tampered TextDecoder.prototype.decode was called");
      }),
      replaceIntrinsic(HASH_PROTOTYPE, "update", (): never => {
        throw new Error("tampered hash update was called");
      }),
      replaceIntrinsic(HASH_PROTOTYPE, "digest", (): never => {
        throw new Error("tampered hash digest was called");
      }),
    ];
    try {
      expect(decodeProcessOutput(bytes)).toBe(source);
      expect(sha256Hex(bytes)).toBe(expectedDigest);
    } finally {
      for (let index = restores.length - 1; index >= 0; index -= 1) {
        restores[index]?.();
      }
    }
  });
});
