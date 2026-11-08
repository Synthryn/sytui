import type { SemanticArtifacts, SliceHandle, SliceMutation, UIViewport } from "@sytui/jsx";
import type { DirectInstance } from "../direct/contract.ts";
import type { BridgeOverlay } from "./overlay.ts";
/**
 * One catalogue/legacy subtree lowered through the legacy pipeline and mounted under the wrapper's
 * parent: the wrapper has no native node, so the subtree lays out as if written in place.
 */
export interface BridgeMountResult {
  /** Ops for this subtree only, parented under the wrapper's parent; appended before the commit op. */
  readonly mutations: readonly SliceMutation[];
  /** Interaction/accessibility artifacts with every node id remapped to the native handle node id (decimal string); null when unchanged since the previous mount. */
  readonly artifacts: SemanticArtifacts | null;
  /** The native root of the subtree. When it differs from the last mount the caller places it at the wrapper's position. */
  readonly root: SliceHandle;
}
export interface BridgeMounter {
  mount(wrapper: DirectInstance, context: BridgeMountContext): BridgeMountResult;
  unmount(wrapper: DirectInstance): readonly SliceMutation[];
  /** The overlay-holding subtrees currently mounted, for `planBridgeOverlays`. */
  overlays(): readonly BridgeOverlay[];
  /** Whether `node` (a native handle node id) belongs to the subtree last mounted for `wrapper`. */
  owns(wrapper: DirectInstance, node: bigint): boolean;
}
export interface BridgeMountContext {
  readonly viewport: UIViewport;
  /** Native handle node id of the focused node, if any. */
  readonly focusedNode: bigint | null;
  /** Native node id of the committed hover owner, if any. */
  readonly hoveredNode: bigint | null;
  /** Native node id of the pressed node, if any. */
  readonly activeNode: bigint | null;
}
