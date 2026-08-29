import { describe, expect, it } from "vitest";

import {
  encodeSliceMutationBatch,
  SLICE_MAX_RECORDS,
  SLICE_PROTOCOL_REVISION,
  type SliceHandle,
  type SliceMutation,
} from "../src/mutation-slice.ts";
import { boundedMutationOperations } from "../src/mutation-batching.ts";

const root: SliceHandle = Object.freeze({ session: 1n, node: 1n, generation: 1n });
const child: SliceHandle = Object.freeze({ session: 1n, node: 2n, generation: 1n });

function properties(count: number): SliceMutation[] {
  return Array.from({ length: count }, (_, index) => ({
    kind: "set-property" as const,
    handle: root,
    name: `property-${String(index)}`,
    value: { kind: "integer" as const, value: BigInt(index) },
  }));
}

function batch(operations: readonly SliceMutation[]): Uint8Array {
  return encodeSliceMutationBatch({ revision: SLICE_PROTOCOL_REVISION, operations });
}

describe("bounded mutation operations", () => {
  it("retains every operation at the native record boundary", () => {
    const operations: SliceMutation[] = [
      { kind: "create-root", handle: root },
      ...properties(SLICE_MAX_RECORDS - 3),
      { kind: "append", parent: root, child },
      { kind: "commit", transaction: 1n },
    ];

    expect(operations).toHaveLength(SLICE_MAX_RECORDS);
    expect(boundedMutationOperations(operations)).toBe(operations);
    expect(batch(operations).byteLength).toBeGreaterThan(0);
  });

  it("compacts one over-cap default style while retaining parent attachment", () => {
    const operations: SliceMutation[] = [
      { kind: "create-root", handle: root },
      { kind: "create-view", handle: child, parent: root },
      ...properties(SLICE_MAX_RECORDS - 4),
      {
        kind: "set-style",
        handle: root,
        name: "direction",
        value: { kind: "text", value: "column" },
      },
      { kind: "append", parent: root, child },
      { kind: "commit", transaction: 1n },
    ];

    expect(operations).toHaveLength(SLICE_MAX_RECORDS + 1);
    const compacted = boundedMutationOperations(operations);
    expect(compacted).toHaveLength(SLICE_MAX_RECORDS);
    expect(compacted).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "create-view", handle: child, parent: root }),
        expect.objectContaining({ kind: "append", parent: root, child }),
        expect.objectContaining({ kind: "set-property", name: "property-0" }),
      ]),
    );
    expect(compacted).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "set-style", name: "direction" })]),
    );
    expect(batch(compacted).byteLength).toBeGreaterThan(0);
  });
});
