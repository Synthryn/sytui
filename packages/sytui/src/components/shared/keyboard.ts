import { focusReveals, passKeyRun } from "../../direct-event-records.ts";
import { watchHandlerResult } from "../../handler-errors.ts";
import type { DirectKeyEvent } from "../../direct-event-types.ts";
import type { KeyboardEvent } from "./events.ts";
import { useEvent } from "./utils.ts";

export interface UseKeyboardProps {
  onKeyDown?: (event: KeyboardEvent) => void;
  onKeyUp?: (event: KeyboardEvent) => void;
}

export interface KeyboardResult {
  keyboardProps: {
    onKeyDown?: (event: DirectKeyEvent) => void;
    onKeyUp?: (event: DirectKeyEvent) => void;
  };
}

/** Wraps a host key event: the handler stops propagation after it runs unless it continues it. */
function handled(event: DirectKeyEvent, run: (event: KeyboardEvent) => unknown): void {
  let continued = false;
  const wrapped: KeyboardEvent = {
    type: event.type,
    key: event.key,
    shortcutKey: event.shortcutKey,
    text: event.text,
    modifiers: event.modifiers,
    shiftKey: event.shiftKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
    repeat: event.repeat,
    location: event.location,
    target: event.target,
    currentTarget: event.currentTarget,
    get defaultPrevented() {
      return event.defaultPrevented;
    },
    preventDefault: () => event.preventDefault(),
    stopPropagation: () => event.stopPropagation(),
    stopImmediatePropagation: () => event.stopImmediatePropagation(),
    continuePropagation: () => {
      continued = true;
    },
  };
  if (focusReveals.has(event)) focusReveals.add(wrapped);
  passKeyRun(event, wrapped);
  watchHandlerResult(run(wrapped));
  if (!continued) event.stopPropagation();
}

/**
 * `onKeyDown`/`onKeyUp` with React Aria propagation: a component handler owns the key it
 * receives. `preventDefault()` also stops the host's own routing (Tab traversal, press).
 */
export function useKeyboard(props: UseKeyboardProps): KeyboardResult {
  const { onKeyDown: down, onKeyUp: up } = props;
  const onKeyDown = useEvent((event: DirectKeyEvent): void => {
    if (down !== undefined) handled(event, down);
  });
  const onKeyUp = useEvent((event: DirectKeyEvent): void => {
    if (up !== undefined) handled(event, up);
  });
  return {
    keyboardProps: {
      ...(down === undefined ? {} : { onKeyDown }),
      ...(up === undefined ? {} : { onKeyUp }),
    },
  };
}
