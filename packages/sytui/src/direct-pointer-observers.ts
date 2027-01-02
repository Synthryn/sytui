/** The global pointer observers, such as an overlay that closes on a press outside it. */

import type { NativePointer } from "./direct-event-records.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import { pointOf, publicInstanceOf } from "./react/index.ts";

/**
 * Tells the observers; true when one consumed a press, or this is the release of one that did.
 * `consumed` holds those pointers.
 */
export function observePointer(
  graph: DirectInteractionGraph,
  batch: (run: () => void) => void,
  consumed: Set<number>,
  input: NativePointer,
): boolean {
  // The release of an earlier press that was consumed may be lost.
  if (input.phase === "press") consumed.delete(input.pointer);
  let taken = false;
  const at = input.target === null ? undefined : graph.resolve(input.target);
  // The host hit an element the app already unmounted (its next frame has not landed): a press on
  // something, not on nothing, so it must not dismiss the overlay beneath that element.
  if (input.target !== null && at === undefined) return false;
  batch(() =>
    graph.observePointer({
      phase: input.phase,
      ...pointOf(input),
      button: input.button,
      target: at === undefined ? null : publicInstanceOf(at),
      consume: () => {
        taken = true;
      },
    }),
  );
  if (input.phase === "press") {
    if (taken) consumed.add(input.pointer);
    return taken;
  }
  return (input.phase === "release" || input.phase === "cancel") && consumed.delete(input.pointer);
}
