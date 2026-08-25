import { describe, expect, it } from "vitest";

import {
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  SliceMutationError,
  SLICE_MUTATION_MAGIC,
  SLICE_PROTOCOL_REVISION,
  type SliceHandle,
  type SliceMutationBatch,
} from "../src/mutation-slice.ts";

const root: SliceHandle = { session: 1n, node: 1n, generation: 1n };
const view: SliceHandle = { session: 1n, node: 2n, generation: 1n };
const textNode: SliceHandle = { session: 1n, node: 3n, generation: 1n };

function firstFrame(): SliceMutationBatch {
  return {
    revision: SLICE_PROTOCOL_REVISION,
    operations: [
      { kind: "create-root", handle: root },
      { kind: "create-view", handle: view, parent: root },
      { kind: "create-text", handle: textNode, parent: view, text: "ready" },
      { kind: "append", parent: view, child: textNode },
      { kind: "commit", transaction: 1n },
    ],
  };
}

describe("minimal mutation protocol", () => {
  it("round-trips the first and second slice frames", () => {
    const encoded = encodeSliceMutationBatch(firstFrame());
    expect(Array.from(encoded.slice(0, SLICE_MUTATION_MAGIC.length))).toEqual([
      ...SLICE_MUTATION_MAGIC,
    ]);
    expect(decodeSliceMutationBatch(encoded)).toEqual(firstFrame());

    const secondFrame: SliceMutationBatch = {
      revision: SLICE_PROTOCOL_REVISION,
      operations: [
        { kind: "set-text", handle: textNode, text: "updated" },
        { kind: "callback-token", handle: view, token: 9n },
        { kind: "commit", transaction: 2n },
      ],
    };
    expect(decodeSliceMutationBatch(encodeSliceMutationBatch(secondFrame))).toEqual(secondFrame);
  });

  it("rejects malformed, uncommitted, and incompatible batches", () => {
    expect(() => decodeSliceMutationBatch(new Uint8Array([1, 2, 3]))).toThrowError(
      SliceMutationError,
    );
    expect(() =>
      encodeSliceMutationBatch({ revision: SLICE_PROTOCOL_REVISION, operations: [] }),
    ).toThrow(/commit-invalid/u);
    expect(() =>
      encodeSliceMutationBatch({
        revision: { major: 0, minor: 2 },
        operations: [{ kind: "commit", transaction: 1n }],
      }),
    ).toThrow(/invalid-revision/u);
  });

  it("rejects zero identifiers and oversized text before encoding", () => {
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          { kind: "create-root", handle: { ...root, node: 0n } },
          { kind: "commit", transaction: 1n },
        ],
      }),
    ).toThrow(/invalid-identifier/u);
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          { kind: "set-text", handle: textNode, text: "x".repeat(65_537) },
          { kind: "commit", transaction: 1n },
        ],
      }),
    ).toThrow(/batch-limit/u);
  });
});
