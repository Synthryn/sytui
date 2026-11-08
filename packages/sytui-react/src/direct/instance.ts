import { CATALOGUE_HOST, CATALOGUE_SLOT } from "../catalogue.ts";
import { ReactHostError } from "../host-props.ts";
import type { DirectInstance, DirectKind, NodeAllocator } from "./contract.ts";

/** Host types the direct path renders itself. */
const NATIVE_KINDS: ReadonlyMap<string, DirectKind> = new Map<string, DirectKind>([
  ["input", "input"],
  ["scroll-area", "scroll-area"],
  ["text", "text"],
  ["view", "view"],
]);
/** Host types that belong to the legacy bridge (D-21); nothing is emitted for them or their subtree. */
const BRIDGE_TYPES: ReadonlySet<string> = new Set([
  "custom-surface",
  "overlay",
  "portal",
  CATALOGUE_HOST,
  CATALOGUE_SLOT,
]);

export function kindOfType(type: string): DirectKind {
  const native = NATIVE_KINDS.get(type);
  if (native !== undefined) return native;
  if (BRIDGE_TYPES.has(type)) return "bridge";
  throw new ReactHostError(`unsupported React host element ${type}`);
}

export function createInstance(
  nodes: NodeAllocator,
  type: string,
  kind: DirectKind,
  props: Readonly<Record<string, unknown>>,
  text: string | null,
): DirectInstance {
  return {
    handle: nodes.next(),
    kind,
    type,
    parent: null,
    children: [],
    props,
    text,
    classes: "",
    emitted: false,
    native: null,
    hidden: false,
  };
}
