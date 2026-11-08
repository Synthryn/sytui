import type { SemanticArtifacts, SliceMutation, UIViewport } from "@sytui/jsx";
import type { DirectInstance } from "../direct/contract.ts";
/** One catalogue/legacy subtree lowered through the legacy pipeline, mounted under its wrapper view. */
export interface BridgeMountResult {
  /** Ops for this subtree only, parented under `wrapper.handle`; appended before the commit op. */
  readonly mutations: readonly SliceMutation[];
  /** Interaction/accessibility artifacts with every node id remapped to the native handle node id (decimal string); null when unchanged since the previous mount. */
  readonly artifacts: SemanticArtifacts | null;
}
export interface BridgeMounter {
  mount(wrapper: DirectInstance, context: BridgeMountContext): BridgeMountResult;
  unmount(wrapper: DirectInstance): readonly SliceMutation[];
}
export interface BridgeMountContext {
  readonly viewport: UIViewport;
  /** Native handle node id of the focused node, if any. */
  readonly focusedNode: bigint | null;
}
