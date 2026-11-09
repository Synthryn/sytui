import {
  buildNativeOverlayPlan,
  type NativeOverlayDescriptor,
  type NativeOverlayNaturalCommit,
  type NativeOverlayPlan,
  type NativeOverlayRequest,
  type SliceHandle,
} from "@sytui/jsx";

/**
 * What the native overlay planner needs from one bridge subtree that contains an overlay
 * (dialog, popover, menu): its lowering and the native handles it was reconciled to.
 */
export interface BridgeOverlay {
  readonly request: NativeOverlayRequest;
  /** Host identity to native handle, as `NativeOverlayAdmission.handles`. */
  readonly handles: ReadonlyMap<string, SliceHandle>;
}

type Binding = NonNullable<ReturnType<NativeOverlayPlan["bindings"]["get"]>>;

/** Descriptor ids count down from here; the planner leaves the top value to the native root. */
const FIRST_OVERLAY_ID = (1n << 64n) - 2n;

/**
 * The two-phase native overlay plan of every bridge subtree. Call it with the geometry the
 * natural commit (the one carrying the subtrees' operations) reported, then send the
 * plan's `overlays` with an empty follow-up commit, as the legacy path does. Each subtree
 * is planned from its own scene, so the descriptor ids, which the planner allocates per
 * call, are renumbered to stay unique across subtrees. Null when no subtree holds an overlay.
 */
export function planBridgeOverlays(
  overlays: Iterable<BridgeOverlay>,
  natural: NativeOverlayNaturalCommit,
): NativeOverlayPlan | null {
  const descriptors: NativeOverlayDescriptor[] = [];
  const bindings = new Map<string, Binding>();
  const retained = new Set<string>();
  let nextId = FIRST_OVERLAY_ID;
  for (const overlay of overlays) {
    const plan = buildNativeOverlayPlan(overlay.request, { handles: overlay.handles }, natural);
    if (plan === null) continue;
    for (const descriptor of plan.overlays) {
      const id = (nextId--).toString(10);
      const binding = plan.bindings.get(descriptor.id);
      if (binding !== undefined) {
        // Direct interaction artifacts use the shared native identity space, not this subtree's scene.
        bindings.set(
          id,
          Object.freeze({
            ...binding,
            semanticNode: binding.nativeNode,
            semanticOwner: binding.semanticOwner === null ? null : binding.nativeOwner,
          }),
        );
      }
      descriptors.push(Object.freeze({ ...descriptor, id }));
    }
    for (const node of plan.retainedNativeNodes) retained.add(node);
  }
  if (descriptors.length === 0) return null;
  return Object.freeze({
    overlays: Object.freeze(descriptors),
    bindings,
    retainedNativeNodes: retained,
  });
}
