import {
  SLICE_PROTOCOL_REVISION,
  encodeSliceMutationCommit,
  type SemanticArtifacts,
  type SliceHandle,
  type SliceMutation,
} from "@sytui/jsx";
import type { DirectCommit, DirectInstance, InteractionDelta } from "./contract.ts";

/** Ends `operations` with the commit op and encodes the SYC1 envelope (splits oversized batches). */
export function sealCommit(
  operations: SliceMutation[],
  transaction: bigint,
  revision: bigint,
  handles: ReadonlyMap<string, SliceHandle>,
  interaction: InteractionDelta | null,
  bridgeArtifacts: ReadonlyMap<DirectInstance, SemanticArtifacts>,
): DirectCommit {
  operations.push({ kind: "commit", transaction });
  const encoded = encodeSliceMutationCommit({ revision: SLICE_PROTOCOL_REVISION, operations });
  return Object.freeze({ encoded, revision, handles, interaction, bridgeArtifacts });
}
