/**
 * Which element a press goes to, and the presses held by the mouse: which element each pointer
 * pressed, and whether it is still on it.
 */

import type { InputInteractionReceipt } from "./host/index.ts";
import type { InputModifier } from "./host/input-types.ts";
import { POINTER_PROPS, type NativePointer } from "./direct-event-records.ts";
import type { DirectPressEvent } from "./direct-event-types.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import type { DirectInstance, PointerPlace, PointerPoint } from "./react/index.ts";
import { overColumn } from "./core/pointer-column.ts";
import { reachable } from "./direct-focus.ts";
import {
  isDisabled,
  isPressable,
  nearestWithHandler,
  pressCommandId,
} from "./direct-interaction-props.ts";
import { underPointer } from "./direct-pointer-buttons.ts";

export const NO_MODIFIERS: readonly InputModifier[] = Object.freeze([]);

/**
 * The nearest element at or above `hit` that has a press callback. A press on a disabled element
 * is for nobody: its command is refused, so nothing around it is pressed either.
 */
function pressableAt(hit: DirectInstance | undefined): DirectInstance | null {
  let at = hit === undefined || isDisabled(hit) ? undefined : hit;
  while (at !== undefined && !isPressable(at)) at = at.parent ?? undefined;
  return at ?? null;
}

/** The element that gets the pointer events of a press on `hit`; a disabled one keeps them to itself. */
export function pointerTaker(hit: DirectInstance | undefined): DirectInstance | null {
  return nearestWithHandler(hit, POINTER_PROPS);
}

/**
 * Which element a primary press on `hit` goes to: `field`, the input it places the caret in, else
 * the innermost of those at or above it that take the press with a pointer handler, a press
 * callback or as `link`. Null when none does, or the open `modal` covers it.
 */
export function pressReceiverOf(
  hit: DirectInstance,
  field: DirectInstance | null,
  link: DirectInstance | null,
  modal: DirectInstance | undefined,
): DirectInstance | null {
  let receiver = field;
  if (receiver === null) {
    const pointer = pointerTaker(hit);
    const press = pressableAt(hit);
    for (let at: DirectInstance | null = hit; at !== null; at = at.parent) {
      if (at !== press && at !== link && (at !== pointer || isDisabled(at))) continue;
      receiver = at;
      break;
    }
  }
  return receiver !== null && reachable(receiver, modal) ? receiver : null;
}

export interface PointerPressesOptions {
  readonly graph: DirectInteractionGraph;
  readonly place: (node: bigint, point: PointerPoint) => PointerPlace | null;
  readonly fire: (
    instance: DirectInstance,
    name: "onPressStart" | "onPressEnd" | "onPress",
    type: DirectPressEvent["type"],
    modifiers: readonly InputModifier[],
  ) => void;
}

export class PointerPresses {
  readonly #options: PointerPressesOptions;
  readonly #pressed = new Map<number, DirectInstance>();
  /** Pointers dragged off their pressed element: that press has ended until they return. */
  readonly #outside = new Set<number>();

  /** The cell each pointer pressed that also started a text selection there. */
  readonly #textCell = new Map<number, { readonly column: number; readonly row: number }>();

  constructor(options: PointerPressesOptions) {
    this.#options = options;
  }

  pointers(): Iterable<number> {
    return this.#pressed.keys();
  }

  has(pointer: number): boolean {
    return this.#pressed.has(pointer);
  }

  /** The element the native target presses. */
  #target(node: bigint | null): DirectInstance | null {
    return pressableAt(node === null ? undefined : this.#options.graph.resolve(node));
  }

  /** `selects`: the press also started a text selection. */
  start(input: NativePointer, selects: boolean): void {
    const { pointer, target, modifiers } = input;
    const instance = this.#target(target);
    if (instance === null) return;
    this.#pressed.set(pointer, instance);
    if (selects) this.#textCell.set(pointer, { column: overColumn(input), row: input.row });
    this.#options.fire(instance, "onPressStart", "pressstart", modifiers);
  }

  /** A pointer that leaves the cell it pressed selects the text there: it no longer presses. */
  leave(input: NativePointer): void {
    const cell = this.#textCell.get(input.pointer);
    if (cell === undefined || (cell.column === overColumn(input) && cell.row === input.row)) return;
    this.end(input.pointer, false, null, input.modifiers);
  }

  /** Whether the pointer is over the element it pressed: by hit target, or by its box while captured. */
  over(input: NativePointer, captured: boolean): boolean {
    const instance = this.#pressed.get(input.pointer);
    if (instance === undefined) return false;
    if (input.target !== null && !captured) return this.#target(input.target) === instance;
    return underPointer(this.#options.place, instance.handle.node, input);
  }

  /** As in a browser with React Aria: leaving the element ends the press, returning starts it again. */
  track({ pointer, modifiers }: NativePointer, over: boolean): void {
    const instance = this.#pressed.get(pointer);
    if (instance === undefined || this.#outside.has(pointer) !== over) return;
    if (over) this.#outside.delete(pointer);
    else this.#outside.add(pointer);
    if (over) this.#options.fire(instance, "onPressStart", "pressstart", modifiers);
    else this.#options.fire(instance, "onPressEnd", "pressend", modifiers);
  }

  /**
   * Ends the press of `pointer`; `onPress` follows a release over the element, unless the route
   * accepted it as something other than the press command.
   */
  end(
    pointer: number,
    released: boolean,
    receipt: InputInteractionReceipt | null,
    modifiers: readonly InputModifier[] = NO_MODIFIERS,
  ): void {
    const instance = this.#pressed.get(pointer);
    if (instance === undefined) return;
    this.#pressed.delete(pointer);
    this.#textCell.delete(pointer);
    if (!this.#outside.delete(pointer)) {
      this.#options.fire(instance, "onPressEnd", "pressend", modifiers);
    }
    // Without a receipt, a modal opened while the button was held still keeps the press out.
    const accepted =
      receipt === null
        ? reachable(instance, this.#options.graph.topModal())
        : receipt.command?.commandId === pressCommandId(instance.handle.node);
    if (released && accepted) this.#options.fire(instance, "onPress", "press", modifiers);
  }
}
