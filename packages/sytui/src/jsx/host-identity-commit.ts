import {
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  SliceMutationError,
  SLICE_MAX_RECORDS,
  SLICE_PROTOCOL_REVISION,
  type SliceMutation,
  type SliceMutationBatch,
} from "./mutation-slice.ts";
import type { SliceRevision } from "./custom-paint-slice.ts";

// One native submission owns all bounded batches; only its final merged transaction is presented.
const COMMIT_MAGIC = new Uint8Array([83, 89, 67, 49]);
// Mirror the native session's 16 MiB resident-work ceiling, not its per-batch wire bound.
const MAX_COMMIT_BYTES = 16 * 1024 * 1024;

export function encodeSliceMutationCommit(batch: SliceMutationBatch): Uint8Array {
  const commit = batch.operations.at(-1);
  if (
    commit?.kind !== "commit" ||
    batch.operations.slice(0, -1).some((op) => op.kind === "commit")
  ) {
    throw new SliceMutationError("commit-invalid", "commit must occur exactly once and be last");
  }
  const batches: Uint8Array[] = [];
  let size = 4;
  const append = (operations: readonly SliceMutation[]): void => {
    let encoded: Uint8Array;
    try {
      encoded = encodeSliceMutationBatch({
        revision: batch.revision,
        operations: [...operations, commit],
      });
    } catch (error: unknown) {
      if (
        !(error instanceof SliceMutationError) ||
        error.code !== "batch-limit" ||
        operations.length < 2
      )
        throw error;
      const middle = Math.floor(operations.length / 2);
      append(operations.slice(0, middle));
      append(operations.slice(middle));
      return;
    }
    size += 4 + encoded.byteLength;
    if (size > MAX_COMMIT_BYTES) {
      throw new SliceMutationError(
        "batch-limit",
        `commit bytes ${size} exceed limit ${MAX_COMMIT_BYTES}`,
      );
    }
    batches.push(encoded);
  };
  const operations = batch.operations.slice(0, -1);
  if (operations.length === 0) append([]);
  for (let offset = 0; offset < operations.length; offset += SLICE_MAX_RECORDS - 1) {
    append(operations.slice(offset, offset + SLICE_MAX_RECORDS - 1));
  }
  const single = batches[0];
  if (batches.length === 1 && single !== undefined) return single;
  const encoded = new Uint8Array(size);
  encoded.set(COMMIT_MAGIC);
  const view = new DataView(encoded.buffer);
  let offset = 4;
  for (const bytes of batches) {
    view.setUint32(offset, bytes.byteLength, true);
    encoded.set(bytes, offset + 4);
    offset += 4 + bytes.byteLength;
  }
  return encoded;
}

export function decodeSliceMutationCommit(encoded: Uint8Array): SliceMutationBatch {
  if (!COMMIT_MAGIC.every((byte, index) => encoded[index] === byte))
    return decodeSliceMutationBatch(encoded);
  if (encoded.byteLength > MAX_COMMIT_BYTES)
    throw new SliceMutationError("batch-limit", "commit exceeds byte limit");
  const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  const operations: SliceMutation[] = [];
  let transaction: bigint | undefined;
  let revision: SliceRevision = SLICE_PROTOCOL_REVISION;
  for (let offset = 4; offset < encoded.byteLength;) {
    if (offset + 4 > encoded.byteLength)
      throw new SliceMutationError("truncated", "commit batch length missing");
    const length = view.getUint32(offset, true);
    offset += 4;
    if (length > encoded.byteLength - offset)
      throw new SliceMutationError("truncated", "commit batch incomplete");
    const batch = decodeSliceMutationBatch(encoded.subarray(offset, offset + length));
    const commit = batch.operations.at(-1);
    if (
      commit?.kind !== "commit" ||
      (transaction !== undefined && transaction !== commit.transaction)
    )
      throw new SliceMutationError("commit-invalid", "commit batch transactions differ");
    transaction = commit.transaction;
    revision = batch.revision;
    for (const operation of batch.operations.slice(0, -1)) operations.push(operation);
    offset += length;
  }
  if (transaction === undefined)
    throw new SliceMutationError("commit-invalid", "commit has no batches");
  operations.push({ kind: "commit", transaction });
  return { revision, operations };
}
