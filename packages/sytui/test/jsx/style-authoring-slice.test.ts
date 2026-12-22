import { describe, expect, it } from "vitest";
import { NATIVE_WIRE_COMPATIBILITY_VECTORS } from "../../src/spec/index.ts";
import {
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  SLICE_PROTOCOL_REVISION,
  type SliceMutation,
  type SliceMutationBatch,
} from "../../src/jsx/mutation-slice.ts";
import { STYLE_AUTHORING_LIMITS } from "../../src/jsx/generated/style-authoring.ts";

const handle = { session: 1n, node: 2n, generation: 1n };

function vector(id: string): Uint8Array {
  const fixture = NATIVE_WIRE_COMPATIBILITY_VECTORS.find((entry) => entry.id === id);
  if (fixture === undefined) throw new Error(`missing native vector ${id}`);
  return Uint8Array.from(fixture.hex.match(/../gu) ?? [], (byte) => Number.parseInt(byte, 16));
}

// The transport treats a source packet as opaque, so take the ones embedded in the vectors.
function embeddedSource(id: string, lengthOffset: number): Uint8Array {
  const wire = vector(id);
  const length = new DataView(wire.buffer).getUint32(lengthOffset, true);
  return wire.slice(lengthOffset + 4, lengthOffset + 4 + length);
}

const node = embeddedSource("mutation-style-authoring", 36);
const theme = embeddedSource("mutation-style-authoring-theme", 21);

/** A node packet of `size` bytes: the real header, an empty root record, then padding. */
function nodeSourceOfSize(size: number): Uint8Array {
  const source = new Uint8Array(size);
  source.set(node.subarray(0, 42));
  new DataView(source.buffer).setUint32(42, size - 50, true);
  return source;
}

function batch(operation: SliceMutation): SliceMutationBatch {
  return {
    revision: SLICE_PROTOCOL_REVISION,
    operations: [operation, { kind: "commit", transaction: 1n }],
  };
}

const cases: readonly (readonly [string, SliceMutation])[] = [
  ["mutation-style-authoring", { kind: "set-style-authoring", handle, source: node }],
  ["mutation-style-authoring-none", { kind: "set-style-authoring", handle, source: null }],
  [
    "mutation-style-authoring-theme",
    { kind: "set-style-authoring-theme", session: 1n, source: theme, light: true, ascii: true },
  ],
  [
    "mutation-style-authoring-theme-none",
    { kind: "set-style-authoring-theme", session: 1n, source: null, light: false, ascii: false },
  ],
];

describe("original authoring mutation transport", () => {
  it.each(cases)(
    "matches independent %s bytes and refuses historical revision",
    (id, operation) => {
      const expected = batch(operation);
      const wire = vector(id);
      expect(encodeSliceMutationBatch(expected)).toEqual(wire);
      expect(decodeSliceMutationBatch(wire)).toEqual(expected);
      expect(() =>
        encodeSliceMutationBatch({ ...expected, revision: { major: 0, minor: 6 } }),
      ).toThrow(/invalid-revision/u);
      wire[6] = 6;
      expect(() => decodeSliceMutationBatch(wire)).toThrow(/invalid-revision/u);
    },
  );

  it("keeps the two theme preference bits independent", () => {
    for (const [flags, light, ascii] of [
      [1, true, false],
      [2, false, true],
    ] as const) {
      const wire = vector("mutation-style-authoring-theme");
      wire[19] = flags;
      const expected = batch({
        kind: "set-style-authoring-theme",
        session: 1n,
        source: theme,
        light,
        ascii,
      });
      expect(decodeSliceMutationBatch(wire)).toEqual(expected);
      expect(encodeSliceMutationBatch(expected)).toEqual(wire);
    }
  });

  it("refuses mismatched roots, invalid preferences and forged source bounds", () => {
    expect(() =>
      encodeSliceMutationBatch(batch({ kind: "set-style-authoring", handle, source: theme })),
    ).toThrow(/invalid-value/u);
    expect(() =>
      encodeSliceMutationBatch(
        batch({
          kind: "set-style-authoring-theme",
          session: 1n,
          source: null,
          light: true,
          ascii: false,
        }),
      ),
    ).toThrow(/invalid-operation/u);
    for (const flags of [1, 4, 255]) {
      const wire = vector("mutation-style-authoring-theme-none");
      wire[19] = flags;
      expect(() => decodeSliceMutationBatch(wire)).toThrow(/invalid-operation/u);
    }
    const wrongKind = vector("mutation-style-authoring");
    wrongKind[80] = 2;
    expect(() => decodeSliceMutationBatch(wrongKind)).toThrow(/invalid-value/u);
    const presence = vector("mutation-style-authoring");
    presence[35] = 2;
    expect(() => decodeSliceMutationBatch(presence)).toThrow(/invalid-operation/u);
    const length = vector("mutation-style-authoring");
    new DataView(length.buffer).setUint32(36, 0xffff_ffff, true);
    expect(() => decodeSliceMutationBatch(length)).toThrow(/batch-limit/u);
    const oversized = new Uint8Array(STYLE_AUTHORING_LIMITS.packetBytes + 1);
    expect(() =>
      encodeSliceMutationBatch(batch({ kind: "set-style-authoring", handle, source: oversized })),
    ).toThrow(/batch-limit/u);
  });

  it("keeps opaque source limits distinct from legacy text and empty-source removal", () => {
    const input = batch({ kind: "set-style-authoring", handle, source: nodeSourceOfSize(80_000) });
    expect(decodeSliceMutationBatch(encodeSliceMutationBatch(input))).toEqual(input);
    const empty = batch({ kind: "set-style-authoring", handle, source: nodeSourceOfSize(50) });
    expect(decodeSliceMutationBatch(encodeSliceMutationBatch(empty))).toEqual(empty);
    expect(encodeSliceMutationBatch(empty)).not.toEqual(vector("mutation-style-authoring-none"));
  });
});
