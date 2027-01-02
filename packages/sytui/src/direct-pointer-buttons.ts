import { MULTI_CLICK_MS } from "./controllers/shared.ts";
import { overColumn } from "./core/pointer-column.ts";
import type { NativePointer } from "./direct-event-records.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import {
  pointerInside,
  type DirectInstance,
  type PointerPlace,
  type PointerPoint,
} from "./react/index.ts";

const BUTTON_BITS: Readonly<Record<string, number>> = { primary: 1, secondary: 2, middle: 4 };

/** Each pointer's held buttons, and the one that began its gesture. */
export class HeldButtons {
  /** `first` is null once the button that began the gesture is up. */
  readonly #held = new Map<number, { first: string | null; mask: number }>();

  /** The buttons still down, as the DOM's `buttons` bit set. */
  mask(pointer: number): number {
    return this.#held.get(pointer)?.mask ?? 0;
  }

  /** The pointers with a button down. */
  pointers(): Iterable<number> {
    return this.#held.keys();
  }

  forget(pointer: number): void {
    this.#held.delete(pointer);
  }

  /** True for a button other than the one that began the gesture going down or up. */
  chorded({ phase, button, pointer }: NativePointer): boolean {
    if (phase === "cancel") this.#held.delete(pointer);
    if (phase !== "press" && phase !== "release") return false;
    const held = this.#held.get(pointer) ?? { first: null, mask: 0 };
    const bit = BUTTON_BITS[button] ?? 0;
    held.mask = phase === "press" ? held.mask | bit : held.mask & ~bit;
    if (phase === "press") held.first ??= button;
    const chorded = held.first !== null && held.first !== button;
    if (phase === "release" && !chorded) held.first = null;
    if (held.mask === 0) this.#held.delete(pointer);
    else this.#held.set(pointer, held);
    return chorded;
  }
}

/** How many presses came in a row: at most a cell and `MULTI_CLICK_MS` apart. */
export class ClickCount {
  #last: { button: string; column: number; row: number; at: number; count: number } | null = null;

  /** Zero before the first press. */
  get count(): number {
    return this.#last?.count ?? 0;
  }

  reset(): void {
    this.#last = null;
  }

  /** A clock the host supplies counts alone; otherwise a press counts from when it arrived. */
  press(input: NativePointer, now: number | undefined): void {
    const at = now ?? input.at ?? performance.now();
    const last = this.#last;
    const again =
      last !== null &&
      last.button === input.button &&
      last.row === input.row &&
      Math.abs(last.column - input.column) <= 1 &&
      at - last.at <= MULTI_CLICK_MS;
    this.#last = {
      button: input.button,
      column: input.column,
      row: input.row,
      at,
      count: again ? last.count + 1 : 1,
    };
  }
}

/** Where elements stand, and which one takes the pointer. */
export class PointerGround {
  readonly place: (node: bigint, point: PointerPoint) => PointerPlace | null;
  readonly #nodeAt: ((column: number, row: number) => bigint | null) | undefined;
  readonly #graph: Pick<DirectInteractionGraph, "resolve">;

  constructor(
    place: (node: bigint, point: PointerPoint) => PointerPlace | null,
    nodeAt: ((column: number, row: number) => bigint | null) | undefined,
    graph: Pick<DirectInteractionGraph, "resolve">,
  ) {
    this.place = place;
    this.#nodeAt = nodeAt;
    this.#graph = graph;
  }

  /**
   * Whether the pointer is on an element: on its box, or on something in it that reaches out of
   * that. What an overlay in it shows is not. True for an element with no placement yet.
   */
  under(node: bigint, point: PointerPoint & { readonly textColumn?: number | undefined }): boolean {
    const box = this.place(node, { ...point, column: overColumn(point) });
    if (box === null || pointerInside(box)) return true;
    const hit = this.#nodeAt?.(point.column, point.row) ?? null;
    let at: DirectInstance | null = (hit === null ? undefined : this.#graph.resolve(hit)) ?? null;
    while (at !== null && at.handle.node !== node) at = at.kind === "overlay" ? null : at.parent;
    return at !== null;
  }
}
