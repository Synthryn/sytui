import { CATALOGUE_HOST, CATALOGUE_SLOT } from "../catalogue.ts";
import { ReactHostError } from "../host-props.ts";
import type { DirectInstance, DirectKind, NodeAllocator } from "./contract.ts";

/** The transparent host element a `ThemeProvider` renders: it names a theme scope and has no native node. */
export const SCOPE_TYPE = "theme-scope";

/** Host types the direct path renders itself. */
const NATIVE_KINDS: ReadonlyMap<string, DirectKind> = new Map<string, DirectKind>([
  ["input", "input"],
  ["scroll-area", "scroll-area"],
  ["overlay", "overlay"],
  ["custom-surface", "custom-surface"],
  ["text", "text"],
  ["view", "view"],
  [SCOPE_TYPE, "scope"],
]);
/** Host types that belong to the legacy bridge (D-21); nothing is emitted for them or their subtree. */
const BRIDGE_TYPES: ReadonlySet<string> = new Set(["portal", CATALOGUE_HOST, CATALOGUE_SLOT]);

const NO_PROGRAMS: readonly number[] = Object.freeze([]);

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
  owner = "",
): DirectInstance {
  return {
    handle: nodes.next(),
    kind,
    type,
    owner,
    parent: null,
    children: [],
    props,
    text,
    classes: "",
    inline: "",
    programs: NO_PROGRAMS,
    scopeId: 0,
    emitted: false,
    native: null,
    hidden: false,
  };
}
