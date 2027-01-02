import type { DirectInstance } from "./contract.ts";
import { arrivalOf, isFiber, sharesAround, weigh, type Fiber } from "./fiber.ts";
import {
  ElementLimitError,
  excess,
  isOfFrame,
  Load,
  MOST_SHARES,
  type Amounts,
  type Arrival,
} from "./load.ts";
import { RenderLedger } from "./render-ledger.ts";

/** How often one render may add up the whole tree; each time what it took for granted was thrown away. */
const MAX_WALKS = 4;

/**
 * Refuses what passes a limit while React still builds it: after the commit no boundary inside a
 * new subtree can take the error. Far from the limits a sum is enough, although React does not tell
 * what it takes out or throws away. Near them a ledger follows that.
 */
export class ElementRoom {
  readonly #mounted: Load;
  /** Drops from the next frame what it need not carry; false when there is nothing new to drop. */
  readonly compact: () => boolean;
  #built = new Load();
  #ledger: RenderLedger | null = null;
  #walks = 0;

  constructor(mounted: Load, compact: () => boolean) {
    this.#mounted = mounted;
    this.compact = compact;
  }

  /** React starts a render from the root: what an earlier one built is mounted or gone. */
  start(): void {
    this.#built = new Load();
    this.#ledger = null;
    this.#walks = 0;
  }

  /** Whether `more` has room in the render under way, when `shares` stay free. */
  fits(more: Amounts, shares: number): boolean {
    const built = new Load();
    built.merge(this.#built, 1);
    built.merge(more, 1);
    return excess(this.#mounted, built, Math.min(shares, MOST_SHARES)) === null;
  }

  add(instance: DirectInstance, source: unknown): void {
    const fiber = isFiber(source) ? source : null;
    const arrival = fiber === null ? "inserted" : arrivalOf(fiber);
    if (this.#ledger === null) {
      this.#built.add(instance, arrival);
      if (excess(this.#mounted, this.#built, MOST_SHARES) === null || fiber === null) return;
      // The sum has the instance; the ledger starts with what it takes out.
      this.#ledger = new RenderLedger(this.#built);
      this.#ledger.follow(fiber);
    } else {
      if (fiber !== null) this.#ledger.follow(fiber);
      this.#built.add(instance, arrival);
    }
    if (fiber === null) return;
    this.#ledger.add(fiber, instance, arrival);
    if (excess(this.#mounted, this.#built, MOST_SHARES) === null) return;
    const shares = sharesAround(fiber, MOST_SHARES);
    let measure = excess(this.#mounted, this.#built, shares);
    if (isOfFrame(measure) && this.compact()) measure = excess(this.#mounted, this.#built, shares);
    if (measure !== null && this.#ledger.isUnsure && this.#walks < MAX_WALKS) {
      this.#recount(fiber, instance, arrival);
      measure = excess(this.#mounted, this.#built, shares);
    }
    if (measure !== null)
      throw new ElementLimitError({ measure, shares }, this.#mounted, this.#built);
  }

  #recount(fiber: Fiber, instance: DirectInstance, arrival: Arrival): void {
    this.#walks += 1;
    let top = fiber;
    while (top.return !== null) top = top.return;
    const mounted = this.#mounted;
    const kept = new Load();
    const built = new Load();
    weigh(top.child, "inserted", kept, built);
    built.add(instance, arrival);
    // The root has no fiber of its own in the tree.
    kept.elements += 1;
    built.merge(kept, 1);
    built.elements -= mounted.elements;
    built.text -= mounted.text;
    built.context -= mounted.context;
    this.#built.become(built);
    if (this.#ledger !== null) this.#ledger.isUnsure = false;
  }
}
