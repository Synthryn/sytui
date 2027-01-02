import { useContext, useLayoutEffect, type RefObject } from "react";
import {
  focusHostOf,
  instanceOfHandle,
  type DirectFocusHost,
  type DirectHandle,
  type DirectPointerObservation,
} from "../../../react/index.ts";
import { FocusHostContext } from "../../../direct-focus.ts";
import { useEvent } from "../utils.ts";
import { instanceOf, isTopmost, within, type Layer } from "./layers.ts";

/** Open layers per application, oldest first. */
const stacks = new WeakMap<DirectFocusHost, Layer[]>();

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
  const app = useContext(FocusHostContext);
  useLayoutEffect(() => {
    if (isDisabled) return undefined;
    const handle = ref.current;
    const instance = handle === null ? undefined : instanceOfHandle(handle);
    const host = (instance === undefined ? undefined : focusHostOf(instance)) ?? app;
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
  }, [ref, app, isDisabled, onInteractOutside]);
}
