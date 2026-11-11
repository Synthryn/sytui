import { encodeStyleParameterValue } from "../../src/jsx/style-parameter-slice.ts";
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import {
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  SLICE_PROTOCOL_REVISION,
  SliceMutationError,
  type SliceMutation,
  type SlicePropertyValue,
} from "../../src/jsx/mutation-slice.ts";
import { encodeGradient, snapshotGradient } from "../../src/jsx/paint-value-slice.ts";
import { emitPropertyMap } from "../../src/jsx/mutation-batching.ts";

const handle = { session: 1n, node: 1n, generation: 1n };
const gradient: SlicePropertyValue = {
  kind: "gradient",
  value: {
    stops: [
      { position: 0, color: { kind: "ansi16", index: 12 } },
      { position: 10_000, color: { kind: "ansi256", index: 200 } },
    ],
  },
};

const manifest: unknown = JSON.parse(
  readFileSync(
    new URL("../../../../spec/sytui/native-slice-manifest.json", import.meta.url),
    "utf8",
  ),
);
function vector(id: string): Uint8Array {
  if (
    manifest === null ||
    typeof manifest !== "object" ||
    !("vectors" in manifest) ||
    !Array.isArray(manifest.vectors)
  )
    throw new Error("manifest vectors absent");
  const row: unknown = manifest.vectors.find(
    (entry: unknown) =>
      entry !== null && typeof entry === "object" && "id" in entry && entry.id === id,
  );
  if (row === null || typeof row !== "object" || !("hex" in row) || typeof row.hex !== "string")
    throw new Error(`missing vector ${id}`);
  return Uint8Array.from(Buffer.from(row.hex, "hex"));
}

describe("typed rich mutation values", () => {
  it("matches independent gradient, shadow, none and palette parameter vectors", () => {
    const cases: readonly [string, SliceMutation][] = [
      ["mutation-gradient", { kind: "set-style", handle, name: "gradient", value: gradient }],
      [
        "mutation-gradient-none",
        { kind: "set-style", handle, name: "gradient", value: { kind: "gradient", value: null } },
      ],
      [
        "mutation-shadow",
        {
          kind: "set-style",
          handle,
          name: "shadow",
          value: {
            kind: "shadow",
            value: {
              offset: { x: -1, y: 2 },
              blurRadius: 3,
              spread: 4,
              color: { kind: "rgba", red: 1, green: 2, blue: 3, alpha: 4 },
            },
          },
        },
      ],
      [
        "mutation-shadow-none",
        { kind: "set-style", handle, name: "shadow", value: { kind: "shadow", value: null } },
      ],
      [
        "mutation-parameter-ansi16",
        {
          kind: "set-style-parameter",
          parameter: { program: 1n, slotOwner: 2n, slotGeneration: 0, slotIndex: 0 },
          value: { kind: "semantic-color", value: { kind: "ansi16", index: 12 } },
        },
      ],
      [
        "mutation-parameter-ansi256",
        {
          kind: "set-style-parameter",
          parameter: { program: 1n, slotOwner: 2n, slotGeneration: 0, slotIndex: 0 },
          value: { kind: "semantic-color", value: { kind: "ansi256", index: 200 } },
        },
      ],
    ];
    for (const [id, operation] of cases) {
      const batch = {
        revision: SLICE_PROTOCOL_REVISION,
        operations: [operation, { kind: "commit" as const, transaction: 1n }],
      };
      const wire = vector(id);
      expect(encodeSliceMutationBatch(batch)).toEqual(wire);
      expect(decodeSliceMutationBatch(wire)).toEqual(batch);
      expect(() =>
        encodeSliceMutationBatch({ ...batch, revision: { major: 0, minor: 5 } }),
      ).toThrow(/invalid-revision/u);
      wire[6] = 5;
      expect(() => decodeSliceMutationBatch(wire)).toThrow(/invalid-revision/u);
    }
  });

  it("refuses rich host properties instead of treating them as styles", () => {
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          { kind: "set-property", handle, name: "gradient", value: gradient },
          { kind: "commit", transaction: 1n },
        ],
      }),
    ).toThrow(/require set-style/u);
    const bytes = vector("mutation-gradient");
    bytes[10] = 11;
    expect(() => decodeSliceMutationBatch(bytes)).toThrow(/require set-style/u);
  });

  it("bounds snapshots, refuses accessors and preserves duplicate order without aliasing", () => {
    const color = { kind: "ansi16", index: 12 };
    const source = {
      stops: [
        { position: 0, color },
        { position: 0, color },
      ],
    };
    const snapshot = snapshotGradient(source);
    color.index = 1;
    expect(snapshot?.stops).toEqual([
      { position: 0, color: { kind: "ansi16", index: 12 } },
      { position: 0, color: { kind: "ansi16", index: 12 } },
    ]);
    expect(() =>
      encodeGradient({
        stops: Array.from({ length: 257 }, () => ({ position: 0, color: { kind: "default" } })),
      }),
    ).toThrow(SliceMutationError);
    expect(() =>
      encodeGradient({
        stops: [
          { position: 1, color },
          { position: 0, color },
        ],
      }),
    ).toThrow(SliceMutationError);
    expect(() =>
      encodeGradient({ stops: [{ position: 0, color: { kind: "ansi16", index: 16 } }] }),
    ).toThrow(SliceMutationError);
    let invoked = false;
    expect(() =>
      encodeGradient({
        get stops() {
          invoked = true;
          return [];
        },
      }),
    ).toThrow(/data properties/u);
    expect(invoked).toBe(false);
  });

  it("distinguishes unchanged rich values, explicit none and removal in retained diffs", () => {
    const previous = new Map<string, SlicePropertyValue>([["gradient", gradient]]);
    const same = new Map<string, SlicePropertyValue>([["gradient", structuredClone(gradient)]]);
    const operations: SliceMutation[] = [];
    emitPropertyMap(handle, same, previous, "style", operations);
    expect(operations).toEqual([]);
    emitPropertyMap(
      handle,
      new Map([["gradient", { kind: "gradient", value: null }]]),
      previous,
      "style",
      operations,
    );
    expect(operations).toEqual([
      { kind: "set-style", handle, name: "gradient", value: { kind: "gradient", value: null } },
    ]);
    operations.length = 0;
    emitPropertyMap(handle, new Map(), previous, "style", operations);
    expect(operations).toEqual([{ kind: "remove-style", handle, name: "gradient" }]);
  });

  it("refuses palette accessors without invoking them before wire encoding", () => {
    let reads = 0;
    const palette = {
      kind: "ansi16" as const,
      get index() {
        reads += 1;
        return 12;
      },
    };
    expect(() => encodeStyleParameterValue({ kind: "semantic-color", value: palette })).toThrow(
      SliceMutationError,
    );
    expect(reads).toBe(0);
  });
});
