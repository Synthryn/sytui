import { NONE, sum } from "./amounts.ts";
import type { DirectInstance } from "./contract.ts";
import { weighInside } from "./fiber.ts";
import { Load, type Amounts } from "./load.ts";

/** How deep below what is asked for the weights are kept: the blocks of a document. */
const KEPT_LEVELS = 1;

interface Weight {
  /** `changed` of the element when it was weighed. */
  readonly stamp: number;
  readonly amounts: Amounts;
}

/** What mounted elements take with everything inside, kept until something in them changes. */
export class Weights {
  #kept = new WeakMap<DirectInstance, Weight>();
  #isUsed = false;

  /** The text or the props of `instance` changed: that leaves no stamp on the elements around it. */
  forget(instance: DirectInstance): void {
    if (!this.#isUsed) return;
    for (let at: DirectInstance | null = instance; at !== null; at = at.parent)
      this.#kept.delete(at);
  }

  /** Forgets everything, so that changes cost nothing until the next weighing. */
  clear(): void {
    if (!this.#isUsed) return;
    this.#isUsed = false;
    this.#kept = new WeakMap();
  }

  of(instance: DirectInstance, levels = KEPT_LEVELS): Amounts {
    this.#isUsed = true;
    const kept = this.#kept.get(instance);
    if (kept?.stamp === instance.changed) return kept.amounts;
    const own = new Load();
    if (instance.emitted) own.add(instance, "mounted");
    let amounts: Amounts = own;
    if (levels === 0) weighInside(instance, own);
    else
      amounts = instance.children.reduce(
        (total, child) => sum(total, this.of(child, levels - 1)),
        sum(NONE, own),
      );
    this.#kept.set(instance, { stamp: instance.changed, amounts });
    return amounts;
  }
}
