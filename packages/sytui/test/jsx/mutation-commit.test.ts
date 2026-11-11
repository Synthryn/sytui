import { describe, expect, it } from "vitest";
import {
  decodeSliceMutationBatch,
  SLICE_MAX_BATCH_BYTES,
  SLICE_MAX_RECORDS,
  SLICE_PROTOCOL_REVISION,
  type SliceMutation,
} from "../../src/jsx/mutation-slice.ts";
import {
  decodeSliceMutationCommit,
  encodeSliceMutationCommit,
} from "../../src/jsx/host-identity-commit.ts";

const handle = { session: 1n, node: 1n, generation: 1n };
const commit = { kind: "commit", transaction: 7n } as const;

function encode(operations: readonly SliceMutation[]): Uint8Array {
  return encodeSliceMutationCommit({ revision: SLICE_PROTOCOL_REVISION, operations });
}

function batches(encoded: Uint8Array): readonly Uint8Array[] {
  const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  const result: Uint8Array[] = [];
  for (let offset = 4; offset < encoded.length;) {
    const length = view.getUint32(offset, true);
    result.push(encoded.subarray(offset + 4, offset + 4 + length));
    offset += length + 4;
  }
  return result;
}

describe("logical mutation commits", () => {
  it("keeps every batch conforming and retains one transaction for over 4096 records", () => {
    const operations: SliceMutation[] = Array.from({ length: 10_000 }, () => ({
      kind: "set-text",
      handle,
      text: "value",
    }));
    operations.push(commit);
    const encoded = encode(operations);
    const chunks = batches(encoded);
    expect(chunks).toHaveLength(3);
    for (const chunk of chunks) {
      const decoded = decodeSliceMutationBatch(chunk);
      expect(chunk.byteLength).toBeLessThanOrEqual(SLICE_MAX_BATCH_BYTES);
      expect(decoded.operations.length).toBeLessThanOrEqual(SLICE_MAX_RECORDS);
      expect(decoded.operations.at(-1)).toEqual(commit);
    }
    expect(decodeSliceMutationCommit(encoded).operations).toEqual(operations);
  });

  it("also splits aggregate text without changing values or operation order", () => {
    const operations: SliceMutation[] = [
      { kind: "set-text", handle, text: "a".repeat(40_000) },
      { kind: "set-text", handle, text: "b".repeat(40_000) },
      commit,
    ];
    const encoded = encode(operations);
    expect(batches(encoded)).toHaveLength(2);
    expect(decodeSliceMutationCommit(encoded).operations).toEqual(operations);
  });

  it("bounds logical wire storage across otherwise conforming media batches", () => {
    const value = { kind: "bytes", value: new Uint8Array(1024 * 1024) } as const;
    const operations: SliceMutation[] = Array.from({ length: 17 }, () => ({
      kind: "set-property",
      handle,
      name: "source",
      value,
    }));
    operations.push(commit);
    expect(() => encode(operations)).toThrow(/commit bytes \d+ exceed limit 16777216/u);
  });

  it("rejects invalid operations, truncated chunks and mismatched transactions", () => {
    expect(() => encode([{ kind: "set-text", handle, text: "x".repeat(65_537) }, commit])).toThrow(
      /byte limit/u,
    );
    expect(() => encode([commit, commit])).toThrow(/exactly once/u);
    const encoded = encode([
      { kind: "set-text", handle, text: "a".repeat(40_000) },
      { kind: "set-text", handle, text: "b".repeat(40_000) },
      commit,
    ]);
    expect(() => decodeSliceMutationCommit(encoded.subarray(0, -1))).toThrow(/incomplete/u);
    const changed = encoded.slice();
    changed[changed.length - 8] = 8;
    expect(() => decodeSliceMutationCommit(changed)).toThrow(/transactions differ/u);
  });
});
