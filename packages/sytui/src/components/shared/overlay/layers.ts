import type { RefObject } from "react";
import { instanceOfHandle, type DirectHandle, type DirectInstance } from "../../../react/index.ts";

/** An open overlay, by its root element. */
export interface Layer {
  readonly ref: RefObject<DirectHandle | null>;
}

export function instanceOf(layer: Layer): DirectInstance | undefined {
  return layer.ref.current === null ? undefined : instanceOfHandle(layer.ref.current);
}

export function within(node: DirectInstance | null, ancestor: DirectInstance): boolean {
  for (let current = node; current !== null; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}

/**
 * The topmost layer: an overlay rendered inside another is above it however they mounted (a child's
 * effects run before its parent's), and otherwise the one opened last.
 */
export function isTopmost(layers: readonly Layer[], layer: Layer): boolean {
  const own = instanceOf(layer);
  if (own === undefined) return false;
  const index = layers.indexOf(layer);
  return layers.every((other, position) => {
    if (other === layer) return true;
    const instance = instanceOf(other);
    if (instance === undefined) return true;
    if (within(instance.parent, own)) return false;
    if (within(own.parent, instance)) return true;
    return position < index;
  });
}
