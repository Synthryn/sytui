import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { decodeSemanticEventBatch } from "../../sytui-host-node/src/event-decoder.ts";
import { decodeSliceMutationBatch } from "../../sytui-jsx/src/mutation-slice.ts";
import {
  NATIVE_WIRE_COMPATIBILITY_VECTORS,
  NATIVE_WIRE_EVENT_MAGIC,
  NATIVE_WIRE_EVENT_TAGS,
  NATIVE_WIRE_LIMITS,
  NATIVE_WIRE_METADATA,
  NATIVE_WIRE_MUTATION_MAGIC,
  NATIVE_WIRE_MUTATION_TAGS,
  NATIVE_WIRE_PROTOCOL_REVISION,
} from "../src/generated/native-wire.ts";
import { parseJsonStrict } from "../src/json.ts";

const metadataUrl = new URL("../../../spec/sytui/native-wire.json", import.meta.url);

describe("native wire code generation", () => {
  it("keeps checked-in declarations and metadata generated from both manifests", () => {
    expect(readMetadata()).toEqual(NATIVE_WIRE_METADATA);
  });

  it("publishes the wire revisions, bounds, tags, and compatibility vectors", () => {
    expect(NATIVE_WIRE_PROTOCOL_REVISION).toEqual({ major: 0, minor: 5 });
    expect(NATIVE_WIRE_MUTATION_MAGIC).toEqual([83, 89, 84, 77]);
    expect(NATIVE_WIRE_EVENT_MAGIC).toEqual([83, 89, 84, 69]);
    expect(NATIVE_WIRE_MUTATION_TAGS.commit).toBe(7);
    expect(NATIVE_WIRE_MUTATION_TAGS.setCustomPaint).toBe(19);
    expect(NATIVE_WIRE_EVENT_TAGS.resize).toBe(3);
    expect(NATIVE_WIRE_LIMITS.maxBatchBytes).toBe(1_048_576);
    expect(NATIVE_WIRE_LIMITS.maxEventBytes).toBe(262_144);
    expect(NATIVE_WIRE_COMPATIBILITY_VECTORS).toHaveLength(6);
    expect(NATIVE_WIRE_COMPATIBILITY_VECTORS.every(({ hex }) => /^[0-9a-f]+$/u.test(hex))).toBe(
      true,
    );
  });

  it("executes every generated compatibility vector through the consumers", () => {
    const mutations = NATIVE_WIRE_COMPATIBILITY_VECTORS.filter(({ id }) =>
      id.startsWith("mutation-"),
    );
    const events = NATIVE_WIRE_COMPATIBILITY_VECTORS.filter(({ id }) => id.startsWith("event-"));
    expect(mutations.map(({ hex }) => decodeSliceMutationBatch(fromHex(hex)))).toHaveLength(4);
    expect(events.map(({ hex }) => decodeSemanticEventBatch(fromHex(hex)))).toHaveLength(2);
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
