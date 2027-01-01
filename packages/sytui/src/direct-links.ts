/**
 * Opening a link by itself: the one place that does it. An `<a href>` (a `Link` and a Markdown
 * link are anchors) without an `onPress` of its own opens its address on a click or Enter. It gets
 * no handler for that, so it stays selectable text and a box around it keeps its own press.
 */

import type { NativeKey, NativePointer } from "./direct-event-records.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import type { DirectInstance, PointerPlace, PointerPoint } from "./react/index.ts";
import { reachable } from "./direct-focus.ts";
import { isDisabled, isPressable, propFunction } from "./direct-interaction-props.ts";
import { underPointer } from "./direct-pointer-buttons.ts";
import { openAddress } from "./terminal-services/open-address.ts";

/** The address this element opens by itself, or null. */
function ownAddress(instance: DirectInstance): string | null {
  const { href } = instance.props;
  if (instance.tag !== "a" || typeof href !== "string") return null;
  return isDisabled(instance) || propFunction(instance, "onPress") !== null ? null : href;
}

interface Held {
  readonly link: DirectInstance;
  readonly address: string;
  readonly column: number;
  readonly row: number;
}

export class LinkOpening {
  /** The links a pointer pressed and has not left the cell of. */
  readonly #held = new Map<number, Held>();
  readonly #enabled: boolean;
  readonly #graph: DirectInteractionGraph;
  readonly #place: (node: bigint, point: PointerPoint) => PointerPlace | null;

  constructor(
    enabled: boolean,
    graph: DirectInteractionGraph,
    place: (node: bigint, point: PointerPoint) => PointerPlace | null,
  ) {
    this.#enabled = enabled;
    this.#graph = graph;
    this.#place = place;
  }

  /** The link a press on `hit` opens by itself, and its address; null for none. */
  at(hit: DirectInstance | undefined): Pick<Held, "link" | "address"> | null {
    if (!this.#enabled) return null;
    // The innermost element that takes a press wins: a button inside a link is pressed alone.
    for (let at = hit; at !== undefined; at = at.parent ?? undefined) {
      const address = ownAddress(at);
      if (address !== null) return { link: at, address };
      if (isPressable(at) || at.tag === "a") return null;
    }
    return null;
  }

  press({ pointer, button, target, column, row }: NativePointer): void {
    if (button !== "primary" || target === null) return;
    const opens = this.at(this.#graph.resolve(target));
    if (opens !== null) this.#held.set(pointer, { ...opens, column, row });
  }

  /** A pointer that leaves the cell it pressed selects text: it no longer clicks. */
  move({ pointer, column, row }: NativePointer): void {
    const held = this.#held.get(pointer);
    if (held !== undefined && (held.column !== column || held.row !== row)) this.cancel(pointer);
  }

  cancel(pointer: number): void {
    this.#held.delete(pointer);
  }

  cancelAll(): void {
    this.#held.clear();
  }

  release(input: NativePointer): void {
    this.move(input);
    const held = this.#held.get(input.pointer);
    this.cancel(input.pointer);
    if (held === undefined) return;
    const { link, address } = held;
    // Text that changed under a held button does not open what moved there.
    if (ownAddress(link) !== address || !reachable(link, this.#graph.topModal())) return;
    if (underPointer(this.#place, link.handle.node, input)) openAddress(address);
  }

  /** Enter on a focused link, unless a key handler took it. */
  key({ key, modifiers, phase }: NativeKey, focused: DirectInstance, prevented: boolean): void {
    if (!this.#enabled || prevented || phase !== "press" || modifiers.length > 0) return;
    const address = key.toLowerCase() === "enter" ? ownAddress(focused) : null;
    if (address !== null) openAddress(address);
  }
}
