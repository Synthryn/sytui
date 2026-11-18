import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { parseJsonStrict, serializeCanonicalJson, type JsonValue } from "../../src/spec/json.ts";
import { sha256Text } from "../../src/spec/manifest.ts";
import {
  SYTUI_NATIVE_SLICE_CONTRACT_ID,
  SYTUI_NATIVE_SLICE_PROTOCOL_REVISION,
  SYTUI_NATIVE_SLICE_REVISION,
  SYTUI_NATIVE_SLICE_SPEC_REVISION,
  TRUSTED_NATIVE_SLICE_REVISION_LEDGER,
  type NativeSliceManifest,
  verifyNativeSliceManifest,
} from "../../src/spec/native-ledger.ts";
import {
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  SLICE_MAX_BATCH_BYTES,
  SLICE_MAX_RECORDS,
  SLICE_MAX_TEXT_BYTES,
  SLICE_MUTATION_MAGIC,
  SLICE_MUTATION_HEADER_BYTES,
  SLICE_MUTATION_TAGS,
  SLICE_PROTOCOL_REVISION,
} from "../../src/jsx/mutation-slice.ts";
import {
  decodeSemanticEventBatch,
  CURRENT_PROTOCOL_REVISION,
  EVENT_MAGIC,
  EVENT_TAG_COMMAND,
  EVENT_TAG_DIAGNOSTIC,
  EVENT_TAG_FOCUS,
  EVENT_TAG_KEY,
  EVENT_TAG_LIFECYCLE,
  EVENT_TAG_POINTER,
  EVENT_TAG_RESIZE,
  MAX_EVENT_BYTES,
  MAX_EVENT_DIAGNOSTIC_BYTES,
  MAX_EVENT_RECORDS,
  MAX_EVENT_TEXT_BYTES,
} from "../../src/host/event-decoder.ts";

const manifestUrl = new URL("../../../../spec/sytui/native-slice-manifest.json", import.meta.url);
const ledgerUrl = new URL("../../../../spec/sytui/native-revision-ledger.json", import.meta.url);

type JsonObject = Readonly<{ readonly [key: string]: JsonValue }>;

function isJsonObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function readManifest(url: URL = manifestUrl): JsonObject {
  const parsed = parseJsonStrict(readFileSync(url, "utf8"));
  if (!parsed.ok) throw new Error(`native slice manifest is invalid JSON: ${parsed.error.code}`);
  const value = parsed.value;
  if (!isJsonObject(value)) throw new Error("native slice manifest must be an object");
  return value;
}

function requireJsonObject(value: JsonValue | undefined, message: string): JsonObject {
  if (value === undefined || !isJsonObject(value)) throw new Error(message);
  return value;
}

function requireVerifiedManifest(
  result: ReturnType<typeof verifyNativeSliceManifest>,
): NativeSliceManifest {
  if (!result.ok) throw new Error(`native slice manifest rejected: ${result.error.code}`);
  return result.value;
}

function requireFailureCode(result: ReturnType<typeof verifyNativeSliceManifest>): string {
  if (result.ok) throw new Error("expected native slice manifest verification to fail");
  return result.error.code;
}

function manifestVector(manifest: JsonObject, id: string): Uint8Array {
  const vectors = manifest["vectors"] ?? null;
  if (!isJsonArray(vectors)) throw new Error("native slice vectors must be an array");
  for (const candidate of vectors) {
    if (!isJsonObject(candidate) || candidate["id"] !== id) continue;
    const hex = candidate["hex"];
    if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9a-f]*$/u.test(hex)) {
      throw new Error(`native slice vector ${id} is not lowercase hexadecimal`);
    }
    const bytes = new Uint8Array(hex.length / 2);
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
    }
    return bytes;
  }
  throw new Error(`native slice vector ${id} is missing`);
}

function withU16(bytes: Uint8Array, offset: number, value: number): Uint8Array {
  const copy = bytes.slice();
  copy[offset] = value & 0xff;
  copy[offset + 1] = (value >>> 8) & 0xff;
  return copy;
}

function withByte(bytes: Uint8Array, offset: number, value: number): Uint8Array {
  const copy = bytes.slice();
  copy[offset] = value;
  return copy;
}

function withZeroRange(bytes: Uint8Array, start: number, end: number): Uint8Array {
  const copy = bytes.slice();
  copy.fill(0, start, end);
  return copy;
}

describe("native slice manifest", () => {
  it("verifies the closed manifest against its trusted revision", () => {
    const verified = requireVerifiedManifest(verifyNativeSliceManifest(readManifest()));

    expect(verified.manifestDigest).toBe(
      "fd86e1abf311ec23313899a9e36a4229291a3f5f485fa66f1d4f05576056dcd5",
    );
    expect(verified.revision).toBe("0.20");
    expect(verified.inputDeadlineContract).toEqual({
      standaloneEscapeTimeoutMs: { default: 50, minimum: 1, maximum: 4294967295 },
      pendingInputDeadline: {
        pending: "boolean",
        generation: "decimal uint64 operation fence",
        origin: "decimal uint64 Rust parser timestamp of pending record start; zero when idle",
        timeoutMs: "positive uint32 Rust-selected timeout measured from origin",
      },
      hostScheduling:
        "Anchor each new origin to its feed arrival time; retain the anchor only while origin is unchanged. Chain waits bounded by 2147483647ms.",
    });
    expect(verified.presentationContract).toMatchObject({
      retainedOverlay: {
        selector:
          "kind=retained requires retainedRoot and uses x/y as the final root origin, without width, height or clipToOwner. kind=rectangle requires width, height and clipToOwner, without retainedRoot.",
      },
    });
    expect(Object.isFrozen(verified)).toBe(true);
    expect(Object.isFrozen(verified.protocolRevision)).toBe(true);
    expect(Object.isFrozen(verified.mutationTags)).toBe(true);
    expect(Object.isFrozen(verified.eventTags)).toBe(true);
    expect(Object.isFrozen(verified.limits)).toBe(true);
    expect(Object.isFrozen(verified.vectors)).toBe(true);
    expect(Object.isFrozen(verified.fuzzSeeds)).toBe(true);
  });

  it.each([
    {
      name: "unknown field",
      mutate: (manifest: JsonObject) => ({ ...manifest, futureField: true }),
      code: "SYTUI_MANIFEST_MALFORMED",
    },
    {
      name: "protocol revision",
      mutate: (manifest: JsonObject) => ({
        ...manifest,
        protocolRevision: { major: 0, minor: 4 },
      }),
      code: "SYTUI_MANIFEST_MALFORMED",
    },
    {
      name: "manifest digest",
      mutate: (manifest: JsonObject) => ({ ...manifest, manifestDigest: "f".repeat(64) }),
      code: "SYTUI_HASH_MISMATCH",
    },
  ])("fails closed for a tampered $name", ({ mutate, code }) => {
    const result = verifyNativeSliceManifest(mutate(readManifest()));
    expect(requireFailureCode(result)).toBe(code);
  });

  it("pins the protocol revision, tags, limits, vectors, and digest", () => {
    const manifest = readManifest();
    const { manifestDigest, ...payload } = manifest;

    expect(manifest.contractId).toBe(SYTUI_NATIVE_SLICE_CONTRACT_ID);
    expect(manifest.revision).toBe(SYTUI_NATIVE_SLICE_REVISION);
    expect(manifest.specRevision).toBe(SYTUI_NATIVE_SLICE_SPEC_REVISION);
    expect(manifest.protocolRevision).toEqual(SYTUI_NATIVE_SLICE_PROTOCOL_REVISION);
    expect(manifest.hashAlgorithm).toBe("sha256");
    expect(manifest.mutationMagic).toBe("5359544d");
    expect(manifest.eventMagic).toBe("53595445");
    expect(manifest.mutationTags).toEqual({
      createRoot: 1,
      createView: 2,
      createText: 3,
      setText: 4,
      append: 5,
      callbackToken: 6,
      commit: 7,
      remove: 8,
      delete: 9,
      insertBefore: 10,
      setProperty: 11,
      removeProperty: 12,
      setStyle: 13,
      removeStyle: 14,
      insertText: 15,
      deleteText: 16,
      setStyleParameter: 17,
      setStyleClasses: 18,
      setCustomPaint: 19,
      setStyleAuthoring: 20,
      setStyleAuthoringTheme: 21,
      registerPrograms: 22,
      attachPrograms: 23,
      retirePrograms: 24,
      setThemeScope: 25,
      removeThemeScope: 26,
    });
    expect(manifest.eventTags).toEqual({
      key: 1,
      pointer: 2,
      resize: 3,
      focus: 4,
      command: 5,
      diagnostic: 6,
      lifecycle: 7,
    });
    expect(manifest.limits).toEqual({
      maxBatchBytes: 3_145_728,
      maxRecords: 4_096,
      maxTextBytes: 65_536,
      maxMediaBytes: 1_048_576,
      maxMediaBatchBytes: 2_097_152,
      maxEventBytes: 262_144,
      maxDiagnosticBytes: 16_384,
      maxPendingCommits: 256,
    });
    expect(manifestDigest).toBe("fd86e1abf311ec23313899a9e36a4229291a3f5f485fa66f1d4f05576056dcd5");
    expect(sha256Text(serializeCanonicalJson(payload))).toBe(manifestDigest);
    const preservedVectors = [
      {
        id: "mutation-commit",
        hex: "5359544d000006000100070100000000000000",
      },
      {
        id: "event-resize",
        hex: "5359544500000600010003010000000000000050001800",
      },
      {
        id: "mutation-style-parameter",
        hex: "5359544d0000060002001101000000000000000200000000000000000000000000000005010203ff070100000000000000",
      },
      {
        id: "mutation-style-classes",
        hex: "5359544d0000060002001201000000000000000200000000000000010000000000000009000000726f77206761702d32070100000000000000",
      },
      {
        id: "mutation-custom-paint",
        hex: "5359544d0000060002001301000000000000000200000000000000010000000000000001100000006368617274732e737061726b6c696e65000001000202000000000000000001000000010300000000000000010203ff000000000000000004000000020000000100000000000000000400000002000000000000000000000004000000020000000009000000737061726b6c696e6501020000003432000100010203ff070100000000000000",
      },
      {
        id: "event-key-super-hyper",
        hex: "535954450000060001000101000000000000000000010000006100300000",
      },
      {
        id: "mutation-gradient",
        hex: "5359544d0000060002000d010000000000000001000000000000000100000000000000080000006772616469656e74040102000000010c102702c8070100000000000000",
      },
      {
        id: "mutation-gradient-none",
        hex: "5359544d0000060002000d010000000000000001000000000000000100000000000000080000006772616469656e740400070100000000000000",
      },
      {
        id: "mutation-shadow",
        hex: "5359544d0000060002000d01000000000000000100000000000000010000000000000006000000736861646f770501ffffffff0200000003000000040000000301020304070100000000000000",
      },
      {
        id: "mutation-shadow-none",
        hex: "5359544d0000060002000d01000000000000000100000000000000010000000000000006000000736861646f770500070100000000000000",
      },
      {
        id: "mutation-parameter-ansi16",
        hex: "5359544d0000060002001101000000000000000200000000000000000000000000000006020c070100000000000000",
      },
      {
        id: "mutation-parameter-ansi256",
        hex: "5359544d000006000200110100000000000000020000000000000000000000000000000603c8070100000000000000",
      },
    ];
    const currentVectors = requireVerifiedManifest(verifyNativeSliceManifest(manifest)).vectors;
    for (const expected of preservedVectors) {
      const current = currentVectors.find((vector) => vector.id === expected.id);
      expect(current?.hex).toBe(`${expected.hex.slice(0, 8)}00000700${expected.hex.slice(16)}`);
    }
    expect(manifest.fuzzSeeds).toEqual([
      "mutation-commit",
      "event-resize",
      "operation-sequence-0",
      "wake-close-0",
      "style-parameter-update",
      "custom-paint-update",
    ]);
  });

  it("matches the Rust-compatible TypeScript codec exports", () => {
    const manifest = readManifest();
    const limits = requireJsonObject(
      manifest.limits,
      "native slice manifest limits must be an object",
    );
    expect(manifest.protocolRevision).toEqual(SLICE_PROTOCOL_REVISION);
    expect(manifest.mutationMagic).toBe(
      Array.from(SLICE_MUTATION_MAGIC)
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(""),
    );
    expect(manifest.eventMagic).toBe(
      Array.from(EVENT_MAGIC)
        .map((byte) => byte.toString(16).padStart(2, "0"))
        .join(""),
    );
    expect(manifest.mutationTags).toEqual({
      createRoot: SLICE_MUTATION_TAGS[0],
      createView: SLICE_MUTATION_TAGS[1],
      createText: SLICE_MUTATION_TAGS[2],
      setText: SLICE_MUTATION_TAGS[3],
      append: SLICE_MUTATION_TAGS[4],
      callbackToken: SLICE_MUTATION_TAGS[5],
      commit: SLICE_MUTATION_TAGS[6],
      remove: SLICE_MUTATION_TAGS[7],
      delete: SLICE_MUTATION_TAGS[8],
      insertBefore: SLICE_MUTATION_TAGS[9],
      setProperty: SLICE_MUTATION_TAGS[10],
      removeProperty: SLICE_MUTATION_TAGS[11],
      setStyle: SLICE_MUTATION_TAGS[12],
      removeStyle: SLICE_MUTATION_TAGS[13],
      insertText: SLICE_MUTATION_TAGS[14],
      deleteText: SLICE_MUTATION_TAGS[15],
      setStyleParameter: SLICE_MUTATION_TAGS[16],
      setStyleClasses: SLICE_MUTATION_TAGS[17],
      setCustomPaint: SLICE_MUTATION_TAGS[18],
      setStyleAuthoring: SLICE_MUTATION_TAGS[19],
      setStyleAuthoringTheme: SLICE_MUTATION_TAGS[20],
      registerPrograms: SLICE_MUTATION_TAGS[21],
      attachPrograms: SLICE_MUTATION_TAGS[22],
      retirePrograms: SLICE_MUTATION_TAGS[23],
      setThemeScope: SLICE_MUTATION_TAGS[24],
      removeThemeScope: SLICE_MUTATION_TAGS[25],
    });
    expect(manifest.eventTags).toEqual({
      key: EVENT_TAG_KEY,
      pointer: EVENT_TAG_POINTER,
      resize: EVENT_TAG_RESIZE,
      focus: EVENT_TAG_FOCUS,
      command: EVENT_TAG_COMMAND,
      diagnostic: EVENT_TAG_DIAGNOSTIC,
      lifecycle: EVENT_TAG_LIFECYCLE,
    });
    expect(limits).toMatchObject({
      maxBatchBytes: SLICE_MAX_BATCH_BYTES,
      maxRecords: SLICE_MAX_RECORDS,
      maxTextBytes: SLICE_MAX_TEXT_BYTES,
      maxEventBytes: MAX_EVENT_BYTES,
      maxDiagnosticBytes: MAX_EVENT_DIAGNOSTIC_BYTES,
      maxPendingCommits: 256,
    });
    expect(MAX_EVENT_RECORDS).toBe(limits.maxRecords);
    expect(MAX_EVENT_TEXT_BYTES).toBe(limits.maxTextBytes);
  });

  it("executes the checked-in wire vectors through the frontend codecs", () => {
    const manifest = readManifest();
    const mutationBytes = manifestVector(manifest, "mutation-commit");
    const styleParameterBytes = manifestVector(manifest, "mutation-style-parameter");
    const styleClassesBytes = manifestVector(manifest, "mutation-style-classes");
    const customPaintBytes = manifestVector(manifest, "mutation-custom-paint");
    const eventBytes = manifestVector(manifest, "event-resize");
    const extendedEventBytes = manifestVector(manifest, "event-key-super-hyper");

    expect(mutationBytes.byteLength).toBe(SLICE_MUTATION_HEADER_BYTES + 1 + 8);
    expect(
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [{ kind: "commit", transaction: 1n }],
      }),
    ).toEqual(mutationBytes);
    expect(decodeSliceMutationBatch(mutationBytes)).toEqual({
      revision: SLICE_PROTOCOL_REVISION,
      operations: [{ kind: "commit", transaction: 1n }],
    });
    expect(decodeSliceMutationBatch(styleParameterBytes)).toEqual({
      revision: SLICE_PROTOCOL_REVISION,
      operations: [
        {
          kind: "set-style-parameter",
          parameter: { program: 1n, slotOwner: 2n, slotGeneration: 0, slotIndex: 0 },
          value: { kind: "color", red: 1, green: 2, blue: 3, alpha: 255 },
        },
        { kind: "commit", transaction: 1n },
      ],
    });
    expect(decodeSliceMutationBatch(styleClassesBytes)).toEqual({
      revision: SLICE_PROTOCOL_REVISION,
      operations: [
        {
          kind: "set-style-classes",
          handle: { session: 1n, node: 2n, generation: 1n },
          source: "row gap-2",
        },
        { kind: "commit", transaction: 1n },
      ],
    });
    expect(decodeSliceMutationBatch(customPaintBytes)).toEqual({
      revision: SLICE_PROTOCOL_REVISION,
      operations: [
        {
          kind: "set-custom-paint",
          handle: { session: 1n, node: 2n, generation: 1n },
          value: {
            id: "charts.sparkline",
            revision: { major: 0, minor: 1 },
            payload: {
              kind: "path",
              commands: [
                { kind: "move-to", point: { x: 0, y: 1 } },
                { kind: "line-to", point: { x: 3, y: 0 } },
              ],
              fill: { red: 1, green: 2, blue: 3, alpha: 255 },
            },
            bounds: { x: 0, y: 0, width: 4, height: 2 },
            clip: { x: 0, y: 0, width: 4, height: 2 },
            damage: { x: 0, y: 0, width: 4, height: 2 },
            semantics: {
              role: "graphic",
              label: "sparkline",
              value: "42",
              description: null,
            },
            fallback: {
              kind: "cell",
              cell: { kind: "solid", color: { red: 1, green: 2, blue: 3, alpha: 255 } },
            },
          },
        },
        { kind: "commit", transaction: 1n },
      ],
    });

    expect(decodeSemanticEventBatch(eventBytes)).toEqual({
      revision: CURRENT_PROTOCOL_REVISION,
      events: [{ kind: "resize", sequence: 1n, columns: 80, rows: 24 }],
    });
    expect(decodeSemanticEventBatch(extendedEventBytes).events[0]).toMatchObject({
      kind: "key",
      modifiers: ["super", "hyper"],
      modifierBits: 0x30,
    });
  });

  it("fails closed for incompatible revisions and malformed wire values", () => {
    const manifest = readManifest();
    const mutationBytes = manifestVector(manifest, "mutation-commit");
    const eventBytes = manifestVector(manifest, "event-resize");

    expect(mutationBytes).toHaveLength(19);
    expect(eventBytes).toHaveLength(23);

    for (const [name, bytes, expected] of [
      [
        "mutation future minor",
        withU16(mutationBytes, 6, SLICE_PROTOCOL_REVISION.minor + 1),
        /invalid-revision/u,
      ],
      ["mutation major", withU16(mutationBytes, 4, 1), /invalid-revision/u],
      ["mutation tag", withByte(mutationBytes, 10, 0xff), /invalid-operation/u],
      ["mutation identifier", withZeroRange(mutationBytes, 11, 19), /invalid-identifier/u],
    ] as const) {
      expect(() => decodeSliceMutationBatch(bytes), name).toThrowError(expected);
    }

    for (const [name, bytes, expected] of [
      [
        "event future minor",
        withU16(eventBytes, 6, CURRENT_PROTOCOL_REVISION.minor + 1),
        /REVISION_UNSUPPORTED/u,
      ],
      ["event major", withU16(eventBytes, 4, 1), /REVISION_UNSUPPORTED/u],
      ["event tag", withByte(eventBytes, 10, 0xff), /UNKNOWN_EVENT/u],
      ["event viewport", withU16(eventBytes, 19, 0), /INVALID_VALUE/u],
    ] as const) {
      expect(() => decodeSemanticEventBatch(bytes), name).toThrowError(expected);
    }

    for (let end = 0; end < mutationBytes.length; end += 1) {
      expect(() => decodeSliceMutationBatch(mutationBytes.slice(0, end))).toThrowError(
        /truncated/u,
      );
    }
    for (let end = 0; end < eventBytes.length; end += 1) {
      expect(() => decodeSemanticEventBatch(eventBytes.slice(0, end))).toThrowError(/TRUNCATED/u);
    }
  });
});

function readLedger(): {
  readonly ledgerRevision: string;
  readonly hashAlgorithm: string;
  readonly entries: readonly JsonObject[];
} {
  const parsed = parseJsonStrict(readFileSync(ledgerUrl, "utf8"));
  if (!parsed.ok) throw new Error(`native revision ledger is invalid JSON: ${parsed.error.code}`);
  const value = parsed.value;
  if (!isJsonObject(value) || !Array.isArray(value.entries)) {
    throw new Error("native revision ledger must contain entries");
  }
  const entries = value.entries;
  if (!entries.every(isJsonObject)) throw new Error("native revision ledger entries are invalid");
  return {
    ledgerRevision: requireStringField(value, "ledgerRevision"),
    hashAlgorithm: requireStringField(value, "hashAlgorithm"),
    entries,
  };
}

function requireStringField(value: JsonObject, key: string): string {
  const field = value[key];
  if (typeof field !== "string") throw new Error(`native revision ledger ${key} is invalid`);
  return field;
}

describe("native slice revision ledger", () => {
  it("matches the checked-in trusted source and current manifest digest", () => {
    const ledger = readLedger();
    expect(ledger).toEqual(TRUSTED_NATIVE_SLICE_REVISION_LEDGER);
    const manifest = readManifest();
    const entry = ledger.entries.at(-1);
    expect(entry).toEqual({
      contractId: manifest.contractId,
      revision: manifest.revision,
      specRevision: manifest.specRevision,
      protocolRevision: manifest.protocolRevision,
      manifestDigest: manifest.manifestDigest,
    });
  });
});
