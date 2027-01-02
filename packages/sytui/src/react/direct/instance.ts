import { ReactHostError } from "../host-props.ts";
import type { SliceHandle } from "../../jsx/index.ts";
import type { DirectInstance, DirectKind, NodeAllocator } from "./contract.ts";

/** The transparent host element a `ThemeProvider` renders: it names a theme scope and has no native node. */
const SCOPE_TYPE = "theme-scope";

const NATIVE_KINDS: ReadonlyMap<string, DirectKind> = new Map<string, DirectKind>([
  ["input", "input"],
  ["scroll-area", "scroll-area"],
  ["overlay", "overlay"],
  ["custom-surface", "custom-surface"],
  ["text", "text"],
  ["view", "view"],
  [SCOPE_TYPE, "scope"],
]);

const NO_PROGRAMS: readonly number[] = Object.freeze([]);

export function kindOfType(type: string): DirectKind {
  const native = NATIVE_KINDS.get(type);
  if (native !== undefined) return native;
  throw new ReactHostError(
    `unsupported React host element ${type}. SyTUI has no DOM: write HTML tags such as <div>, <span>, <p>, <button> and <input>.`,
  );
}

export function createInstance(
  nodes: NodeAllocator,
  type: string,
  kind: DirectKind,
  props: Readonly<Record<string, unknown>>,
  text: string | null,
  owner = "",
  tag = type,
): DirectInstance {
  return {
    handle: nodes.next(),
    kind,
    type,
    tag,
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
    changed: 0,
    placed: 0,
  };
}

export function depthOf(instance: DirectInstance): number {
  let depth = 0;
  for (let at = instance.parent; at !== null; at = at.parent) depth += 1;
  return depth;
}

/** The first native node at or inside `instance` that is shown. */
function firstNative(instance: DirectInstance): SliceHandle | null {
  if (instance.kind !== "scope") {
    return instance.native === null || instance.hidden ? null : instance.native;
  }
  for (const member of instance.children) {
    const native = firstNative(member);
    if (native !== null) return native;
  }
  return null;
}

/** The native node that follows `child` in its native parent, looking through theme scopes. */
export function nextShown(child: DirectInstance): SliceHandle | null {
  for (let at = child; at.parent !== null; at = at.parent) {
    const siblings = at.parent.children;
    for (let index = siblings.indexOf(at) + 1; index < siblings.length; index += 1) {
      const sibling = siblings[index];
      const native = sibling === undefined ? null : firstNative(sibling);
      if (native !== null) return native;
    }
    if (at.parent.kind !== "scope") return null;
  }
  return null;
}

/** The instance that owns `instance`'s native children: itself, or the nearest ancestor that is not a theme scope. */
export function ownerOf(instance: DirectInstance): DirectInstance | null {
  let at: DirectInstance | null = instance;
  while (at !== null && at.kind === "scope") at = at.parent;
  return at;
}

/** The theme scope the nearest enclosing `ThemeProvider` names (0 = session root). */
export function scopeOf(instance: DirectInstance): number {
  for (let at = instance.parent; at !== null; at = at.parent) {
    if (at.kind === "scope" && at.props.scopeId !== undefined) return at.props.scopeId as number;
  }
  return 0;
}
