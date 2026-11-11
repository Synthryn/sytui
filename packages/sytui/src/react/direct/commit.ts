import {
  SLICE_PROTOCOL_REVISION,
  encodeSliceMutationCommit,
  type SliceHandle,
  type SliceMutation,
} from "../../jsx/index.ts";
import type { DirectCommit, InteractionDelta } from "./contract.ts";

/** Ends `operations` with the commit op and encodes the SYC1 envelope (splits oversized batches). */
export function sealCommit(
  operations: SliceMutation[],
  transaction: bigint,
  revision: bigint,
  handles: ReadonlyMap<string, SliceHandle>,
  interaction: InteractionDelta | null,
): DirectCommit {
  operations.push({ kind: "commit", transaction });
  const encoded = encodeSliceMutationCommit({ revision: SLICE_PROTOCOL_REVISION, operations });
  return Object.freeze({ encoded, revision, handles, interaction });
}
