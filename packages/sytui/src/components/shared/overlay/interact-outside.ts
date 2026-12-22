import { useLayoutEffect, type RefObject } from "react";
import {
  focusHostOf,
  instanceOfHandle,
  latestFocusHost,
  type DirectFocusHost,
  type DirectHandle,
  type DirectInstance,
  type DirectPointerObservation,
} from "../../../react/index.ts";
import { useEvent } from "../utils.ts";

interface Layer {
  readonly ref: RefObject<DirectHandle | null>;
}

/** Open layers per application, oldest first. */
const stacks = new WeakMap<DirectFocusHost, Layer[]>();

function instanceOf(layer: Layer): DirectInstance | undefined {
  return layer.ref.current === null ? undefined : instanceOfHandle(layer.ref.current);
}

function within(node: DirectInstance | null, ancestor: DirectInstance): boolean {
  for (let current = node; current !== null; current = current.parent) {
    if (current === ancestor) return true;
  }
  return false;
}

/**
 * The topmost layer: an overlay rendered inside another is above it however they mounted (a child's
 * effects run before its parent's), and otherwise the one opened last.
 */
function isTopmost(layers: readonly Layer[], layer: Layer): boolean {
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

export interface UseInteractOutsideProps {
  /** The overlay's root element; a press inside it (or inside an overlay rendered in it) is not outside. */
  ref: RefObject<DirectHandle | null>;
  isDisabled?: boolean | undefined;
  /** A press outside the topmost enabled overlay; `event.consume()` keeps it from what is underneath. */
  onInteractOutside?: ((event: DirectPointerObservation) => void) | undefined;
}

/** Only the topmost enabled overlay reports, so a press outside two nested ones dismisses the inner first. */
export function useInteractOutside(props: UseInteractOutsideProps): void {
  const { ref, isDisabled = false } = props;
  const onInteractOutside = useEvent(props.onInteractOutside);
  useLayoutEffect(() => {
    if (isDisabled) return undefined;
    const handle = ref.current;
    const instance = handle === null ? undefined : instanceOfHandle(handle);
    const host = (instance === undefined ? undefined : focusHostOf(instance)) ?? latestFocusHost();
    if (host === undefined) return undefined;
    const layer: Layer = { ref };
    const layers = stacks.get(host) ?? [];
    stacks.set(host, layers);
    layers.push(layer);
    const stop = host.subscribePointer((event) => {
      if (event.phase !== "press" || !isTopmost(layers, layer)) return;
      const own = instanceOf(layer);
      const target = event.target === null ? undefined : instanceOfHandle(event.target);
      if (own === undefined || (target !== undefined && within(target, own))) return;
      onInteractOutside(event);
    });
    return () => {
      stop();
      layers.splice(layers.indexOf(layer), 1);
    };
  }, [ref, isDisabled, onInteractOutside]);
}
