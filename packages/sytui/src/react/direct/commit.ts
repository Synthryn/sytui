import {
  SLICE_PROTOCOL_REVISION,
  encodeSliceMutationCommit,
  type SliceHandle,
  type SliceMutation,
} from "../../jsx/index.ts";
import type { DirectCommit, InteractionDelta } from "./contract.ts";

/** A commit over `operations` (the commit op last) whose SYC1 envelope, splitting oversized batches, is encoded on first read. */
export function lazyCommit(
  operations: readonly SliceMutation[],
  revision: bigint,
  handles: ReadonlyMap<string, SliceHandle>,
  interaction: InteractionDelta | null,
): DirectCommit {
  let encoded: Uint8Array | undefined;
  return Object.freeze({
    operations,
    get encoded(): Uint8Array {
      encoded ??= encodeSliceMutationCommit({ revision: SLICE_PROTOCOL_REVISION, operations });
      return encoded;
    },
    revision,
    handles,
    interaction,
  });
}

/** Ends `operations` with the commit op. */
export function sealCommit(
  operations: SliceMutation[],
  transaction: bigint,
  revision: bigint,
  handles: ReadonlyMap<string, SliceHandle>,
  interaction: InteractionDelta | null,
): DirectCommit {
  operations.push({ kind: "commit", transaction });
  return lazyCommit(operations, revision, handles, interaction);
}

/** The operations that make the root node, ahead of its first child. */
export function rootOperations(
  handle: SliceHandle,
  { fitHeight, ascii }: Readonly<{ fitHeight: boolean; ascii: boolean }>,
): SliceMutation[] {
  const operations: SliceMutation[] = [{ kind: "create-root", handle }];
  if (fitHeight) {
    const value = { kind: "bool", value: true } as const;
    operations.push({ kind: "set-property", handle, name: "fitHeight", value });
  }
  if (ascii) {
    const value = { kind: "text", value: "ascii" } as const;
    operations.push({ kind: "set-style", handle, name: "glyphProfile", value });
  }
  return operations;
}
