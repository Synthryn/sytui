/** The presses held by the mouse: which element each pointer pressed, and whether it is still on it. */

import type { InputInteractionReceipt } from "./host/index.ts";
import type { InputModifier } from "./host/input-types.ts";
import type { NativePointer } from "./direct-event-records.ts";
import type { DirectPressEvent } from "./direct-event-types.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import type { DirectInstance, PointerPlace, PointerPoint } from "./react/index.ts";
import { reachable } from "./direct-focus.ts";
import { isPressable, pressCommandId } from "./direct-interaction-props.ts";
import { underPointer } from "./direct-pointer-buttons.ts";
import { pressAfter } from "./runtime/press-drag.ts";

export const NO_MODIFIERS: readonly InputModifier[] = Object.freeze([]);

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
  /** The cell each pointer pressed, dropped once it has been somewhere else. */
  readonly #still = new Map<number, string>();

  constructor(options: PointerPressesOptions) {
    this.#options = options;
  }

  pointers(): Iterable<number> {
    return this.#pressed.keys();
  }

  has(pointer: number): boolean {
    return this.#pressed.has(pointer);
  }

  /** The nearest element at or above the native target that has a press callback. */
  #target(node: bigint | null): DirectInstance | null {
    let at = node === null ? undefined : this.#options.graph.resolve(node);
    while (at !== undefined && !isPressable(at)) at = at.parent ?? undefined;
    return at ?? null;
  }

  start({ pointer, target, modifiers, column, row }: NativePointer): void {
    const instance = this.#target(target);
    if (instance === null) return;
    this.#pressed.set(pointer, instance);
    this.#still.set(pointer, `${column},${row}`);
    this.#options.fire(instance, "onPressStart", "pressstart", modifiers);
  }

  /** Whether the pointer is over the element it pressed: by hit target, or by its box while captured. */
  over(input: NativePointer, captured: boolean): boolean {
    const instance = this.#pressed.get(input.pointer);
    if (instance === undefined) return false;
    if (input.target !== null && !captured) return this.#target(input.target) === instance;
    return underPointer(this.#options.place, instance.handle.node, input);
  }

  /** Notes a pointer that left the cell it pressed. */
  moved({ pointer, column, row }: NativePointer): void {
    if (this.#still.get(pointer) !== `${column},${row}`) this.#still.delete(pointer);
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
    if (!this.#outside.delete(pointer)) {
      this.#options.fire(instance, "onPressEnd", "pressend", modifiers);
    }
    // Without a receipt, a modal opened while the button was held still keeps the press out.
    const accepted =
      receipt === null
        ? reachable(instance, this.#options.graph.topModal())
        : receipt.command?.commandId === pressCommandId(instance.handle.node);
    const dragged = !this.#still.delete(pointer);
    if (!released || !accepted) return;
    pressAfter(dragged, () => this.#options.fire(instance, "onPress", "press", modifiers));
  }
}
