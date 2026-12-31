import { focusReveals, passKeyRun } from "../../direct-event-records.ts";
import { watchHandlerResult } from "../../runtime/handler-result.ts";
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

/**
 * What one handler gets for a key. Every field is the event's own, so `{ ...event }` copies it whole
 * and a function taken out of it still works.
 */
class HandledKey implements KeyboardEvent {
  // One getter for all events: an object literal with a getter costs more than all the rest here.
  static readonly #prevented: PropertyDescriptor & ThisType<HandledKey> = {
    enumerable: true,
    configurable: true,
    get(): boolean {
      return this.#event.defaultPrevented;
    },
  };

  readonly type: KeyboardEvent["type"];
  readonly key: string;
  readonly shortcutKey: string;
  readonly text: string | null;
  readonly modifiers: KeyboardEvent["modifiers"];
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly repeat: boolean;
  readonly location: number;
  readonly target: KeyboardEvent["target"];
  readonly currentTarget: KeyboardEvent["currentTarget"];
  declare readonly defaultPrevented: boolean;
  readonly preventDefault: () => void;
  readonly stopPropagation: () => void;
  readonly stopImmediatePropagation: () => void;
  readonly continuePropagation: () => void;
  readonly #event: DirectKeyEvent;
  #continued = false;

  constructor(event: DirectKeyEvent) {
    this.#event = event;
    this.type = event.type;
    this.key = event.key;
    this.shortcutKey = event.shortcutKey;
    this.text = event.text;
    this.modifiers = event.modifiers;
    this.shiftKey = event.shiftKey;
    this.ctrlKey = event.ctrlKey;
    this.altKey = event.altKey;
    this.metaKey = event.metaKey;
    this.repeat = event.repeat;
    this.location = event.location;
    this.target = event.target;
    this.currentTarget = event.currentTarget;
    Object.defineProperty(this, "defaultPrevented", HandledKey.#prevented);
    this.preventDefault = () => event.preventDefault();
    this.stopPropagation = () => event.stopPropagation();
    this.stopImmediatePropagation = () => event.stopImmediatePropagation();
    this.continuePropagation = () => {
      this.#continued = true;
    };
  }

  /** Whether the handler of `event` let it travel on. */
  static continued(event: HandledKey): boolean {
    return event.#continued;
  }
}

/** Runs a handler on a host key event and stops its propagation unless the handler continues it. */
function handled(event: DirectKeyEvent, run: (event: KeyboardEvent) => unknown): void {
  const wrapped = new HandledKey(event);
  if (focusReveals.has(event)) focusReveals.add(wrapped);
  passKeyRun(event, wrapped);
  watchHandlerResult(run(wrapped));
  if (!HandledKey.continued(wrapped)) event.stopPropagation();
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
