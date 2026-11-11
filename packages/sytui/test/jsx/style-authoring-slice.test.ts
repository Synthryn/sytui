import { describe, expect, it } from "vitest";
import { NATIVE_WIRE_COMPATIBILITY_VECTORS } from "../../src/spec/index.ts";
import {
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  SLICE_PROTOCOL_REVISION,
  type SliceMutation,
  type SliceMutationBatch,
} from "../../src/jsx/mutation-slice.ts";
import { encodeStyleAuthoring } from "./support/style-authoring-packet.ts";
import { STYLE_AUTHORING_LIMITS } from "../../src/jsx/generated/style-authoring.ts";

const handle = { session: 1n, node: 2n, generation: 1n };
const node = encodeStyleAuthoring("node", { classUtilities: "w-8 h-2 bg-red" });
const theme = encodeStyleAuthoring("theme", {
  id: "native-source",
  mode: "dark",
  colorDepth: "truecolor",
  tokens: { accent: "red" },
  glyphs: {},
  recipes: {
    "focus-state": {
      base: { layout: { width: { kind: "cells", value: 8 }, height: { kind: "cells", value: 2 } } },
      variants: [
        {
          when: { state: { focus: false } },
          style: { layout: { width: { kind: "cells", value: 12 } } },
        },
      ],
    },
  },
});

function vector(id: string): Uint8Array {
  const fixture = NATIVE_WIRE_COMPATIBILITY_VECTORS.find((entry) => entry.id === id);
  if (fixture === undefined) throw new Error(`missing native vector ${id}`);
  return Uint8Array.from(fixture.hex.match(/../gu) ?? [], (byte) => Number.parseInt(byte, 16));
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
    const source = encodeStyleAuthoring("node", {
      conditions: ["x".repeat(40_000), "y".repeat(40_000)],
    });
    const input = batch({ kind: "set-style-authoring", handle, source });
    expect(decodeSliceMutationBatch(encodeSliceMutationBatch(input))).toEqual(input);
    const empty = batch({
      kind: "set-style-authoring",
      handle,
      source: encodeStyleAuthoring("node", {}),
    });
    expect(decodeSliceMutationBatch(encodeSliceMutationBatch(empty))).toEqual(empty);
    expect(encodeSliceMutationBatch(empty)).not.toEqual(vector("mutation-style-authoring-none"));
  });
});
