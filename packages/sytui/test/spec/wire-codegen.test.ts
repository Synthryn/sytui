import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { decodeSemanticEventBatch } from "../../src/host/event-decoder.ts";
import { decodeSliceMutationBatch } from "../../src/jsx/mutation-slice.ts";
import {
  NATIVE_WIRE_COMPATIBILITY_VECTORS,
  NATIVE_WIRE_EVENT_MAGIC,
  NATIVE_WIRE_EVENT_TAGS,
  NATIVE_WIRE_LIMITS,
  NATIVE_WIRE_METADATA,
  NATIVE_WIRE_MUTATION_MAGIC,
  NATIVE_WIRE_MUTATION_TAGS,
  NATIVE_WIRE_PROTOCOL_REVISION,
} from "../../src/spec/generated/native-wire.ts";
import { parseJsonStrict } from "../../src/spec/json.ts";

const metadataUrl = new URL("../../../../spec/sytui/native-wire.json", import.meta.url);

describe("native wire code generation", () => {
  it("keeps checked-in declarations and metadata generated from both manifests", () => {
    expect(readMetadata()).toEqual(NATIVE_WIRE_METADATA);
  });

  it("publishes the wire revisions, bounds, tags, and compatibility vectors", () => {
    expect(NATIVE_WIRE_PROTOCOL_REVISION).toEqual({ major: 0, minor: 7 });
    expect(NATIVE_WIRE_MUTATION_MAGIC).toEqual([83, 89, 84, 77]);
    expect(NATIVE_WIRE_EVENT_MAGIC).toEqual([83, 89, 84, 69]);
    expect(NATIVE_WIRE_MUTATION_TAGS.commit).toBe(7);
    expect(NATIVE_WIRE_MUTATION_TAGS.setCustomPaint).toBe(19);
    expect(NATIVE_WIRE_EVENT_TAGS.resize).toBe(3);
    expect(NATIVE_WIRE_LIMITS.maxBatchBytes).toBe(3_145_728);
    expect(NATIVE_WIRE_LIMITS.maxMediaBytes).toBe(1_048_576);
    expect(NATIVE_WIRE_LIMITS.maxMediaBatchBytes).toBe(2_097_152);
    expect(NATIVE_WIRE_LIMITS.maxEventBytes).toBe(262_144);
    expect(NATIVE_WIRE_COMPATIBILITY_VECTORS.every(({ hex }) => /^[0-9a-f]+$/u.test(hex))).toBe(
      true,
    );
  });

  it("executes every generated compatibility vector through the consumers", () => {
    const mutations = NATIVE_WIRE_COMPATIBILITY_VECTORS.filter(({ id }) =>
      id.startsWith("mutation-"),
    );
    const events = NATIVE_WIRE_COMPATIBILITY_VECTORS.filter(({ id }) => id.startsWith("event-"));
    expect(mutations.map(({ id }) => id)).toEqual([
      "mutation-commit",
      "mutation-style-parameter",
      "mutation-style-classes",
      "mutation-custom-paint",
      "mutation-gradient",
      "mutation-gradient-none",
      "mutation-shadow",
      "mutation-shadow-none",
      "mutation-parameter-ansi16",
      "mutation-parameter-ansi256",
      "mutation-style-authoring",
      "mutation-style-authoring-none",
      "mutation-style-authoring-theme",
      "mutation-style-authoring-theme-none",
    ]);
    for (const { hex } of mutations) {
      expect(decodeSliceMutationBatch(fromHex(hex)).operations.at(-1)).toEqual({
        kind: "commit",
        transaction: 1n,
      });
    }
    expect(events.map(({ hex }) => decodeSemanticEventBatch(fromHex(hex)).events)).toMatchObject([
      [{ kind: "resize", sequence: 1n, columns: 80, rows: 24 }],
      [{ kind: "key", sequence: 1n, key: "a", modifiers: ["super", "hyper"] }],
    ]);
  });
});

function readMetadata(): unknown {
  const parsed = parseJsonStrict(readFileSync(metadataUrl, "utf8"));
  if (!parsed.ok) throw new Error(`native wire metadata is invalid: ${parsed.error.code}`);
  return parsed.value;
}

function fromHex(hex: string): Uint8Array {
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}
