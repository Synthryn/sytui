import { useContext, useLayoutEffect, type RefObject } from "react";
import {
  focusHostOf,
  instanceOfHandle,
  type DirectFocusHost,
  type DirectHandle,
} from "../../../react/index.ts";
import { FocusHostContext } from "../../../direct-focus.ts";
import { useEvent } from "../utils.ts";
import { instanceOf, isTopmost, within, type Layer } from "./layers.ts";

interface WaitingLayer extends Layer {
  readonly isWaiting: () => boolean;
}

/** Overlays per application that take the focus once they are placed, oldest first. */
const stacks = new WeakMap<DirectFocusHost, WaitingLayer[]>();

export interface UseEarlyEscapeProps {
  ref: RefObject<DirectHandle | null>;
  isDisabled: boolean;
  /** Whether the overlay has yet to move the focus into itself. */
  isWaiting: () => boolean;
  onEscape: () => void;
}

/**
 * An overlay takes the focus with its first placement, a frame after it opened. An Escape typed
 * before that would go to the page under it: here it reaches the topmost overlay that waits.
 */
export function useEarlyEscape(props: UseEarlyEscapeProps): void {
  const { ref, isDisabled } = props;
  const isWaiting = useEvent(props.isWaiting);
  const onEscape = useEvent(props.onEscape);
  const app = useContext(FocusHostContext);
  useLayoutEffect(() => {
    if (isDisabled) return undefined;
    const handle = ref.current;
    const instance = handle === null ? undefined : instanceOfHandle(handle);
    const host = (instance === undefined ? undefined : focusHostOf(instance)) ?? app;
    if (host === undefined) return undefined;
    const layer: WaitingLayer = { ref, isWaiting };
    const layers = stacks.get(host) ?? [];
    stacks.set(host, layers);
    layers.push(layer);
    const stop = host.subscribeKey((event) => {
      if (event.phase === "release" || event.key.toLowerCase() !== "escape") return;
      if (
        !isWaiting() ||
        !isTopmost(
          layers.filter((other) => other.isWaiting()),
          layer,
        )
      )
        return;
      const own = instanceOf(layer);
      const target = event.target === null ? undefined : instanceOfHandle(event.target);
      // An element with `autoFocus` has the focus already: the key takes its usual way.
      if (own === undefined || (target !== undefined && within(target, own))) return;
      event.consume();
      onEscape();
    });
    return () => {
      stop();
      layers.splice(layers.indexOf(layer), 1);
    };
  }, [ref, app, isDisabled, isWaiting, onEscape]);
}
