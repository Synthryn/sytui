import type { DirectInstance } from "./contract.ts";
import { hasThrownAway, isUnder, mayHaveTaken, weighMounted, type Fiber } from "./fiber.ts";
import { Load, type Arrival } from "./load.ts";

type Entry =
  | { readonly fiber: Fiber; readonly instance: DirectInstance; readonly arrival: Arrival }
  | { readonly fiber: Fiber; readonly taken: Load | null };

/**
 * What one render adds and takes out, followed element by element near a limit. React builds the
 * tree in order, parents' removals first, so each new element's way up to the last one passes every
 * parent finished in between: their removals are taken off once. What a boundary threw away is the
 * end of the list.
 */
export class RenderLedger {
  readonly #built: Load;
  readonly #entries: Entry[] = [];
  /** The child of each parent on the way to the last element; the ones before it are done. */
  readonly #last = new Map<Fiber, Fiber>();
  /** How many of a parent's removals are taken off. */
  readonly #taken = new Map<Fiber, number>();
  readonly #captured = new Set<Fiber>();
  readonly #way: Fiber[] = [];
  /** Whether React may have thrown away elements from before the first entry. */
  isUnsure = true;

  constructor(built: Load) {
    this.#built = built;
  }

  /** Takes note of everything React did between the last element and `fiber`. */
  follow(fiber: Fiber): void {
    const way = this.#way;
    for (let at = fiber; at.return !== null; at = at.return) {
      way.push(at);
      if (this.#last.get(at.return) === at) break;
    }
    for (let at = way.pop(); at !== undefined; at = way.pop()) {
      const parent = at.return;
      if (parent === null) continue;
      this.#visit(parent);
      const last = this.#last.get(parent);
      if (last === at) continue;
      for (let done = last ?? parent.child; done !== null && done !== at; done = done.sibling)
        this.#finish(done);
      this.#last.set(parent, at);
    }
  }

  add(fiber: Fiber, instance: DirectInstance, arrival: Arrival): void {
    this.#entries.push({ fiber, instance, arrival });
  }

  /** A part of the tree that React is through with. */
  #finish(fiber: Fiber): void {
    if (!mayHaveTaken(fiber)) return;
    this.#visit(fiber);
    for (let at = this.#last.get(fiber) ?? fiber.child; at !== null; at = at.sibling)
      this.#finish(at);
  }

  #visit(fiber: Fiber): void {
    if (hasThrownAway(fiber) && !this.#captured.has(fiber)) {
      this.#captured.add(fiber);
      this.#undo(fiber);
    }
    const { deletions } = fiber;
    const before = this.#taken.get(fiber);
    if (before === undefined) this.#entries.push({ fiber, taken: null });
    const count = deletions?.length ?? 0;
    this.#taken.set(fiber, count);
    if (deletions === null || count <= (before ?? 0)) return;
    const taken = new Load();
    for (const gone of deletions.slice(before ?? 0)) weighMounted(gone, taken);
    this.#built.merge(taken, -1);
    this.#entries.push({ fiber, taken });
  }

  /** `boundary` threw away what was built in it. */
  #undo(boundary: Fiber): void {
    const entries = this.#entries;
    for (let entry = entries.at(-1); entry !== undefined; entry = entries.at(-1)) {
      if (!isUnder(entry.fiber, boundary)) break;
      entries.pop();
      if ("instance" in entry) this.#built.add(entry.instance, entry.arrival, -1);
      else if (entry.taken === null) {
        this.#last.delete(entry.fiber);
        this.#taken.delete(entry.fiber);
      } else this.#built.merge(entry.taken, 1);
    }
    this.#last.delete(boundary);
    this.#taken.delete(boundary);
    if (entries.length === 0) this.isUnsure = true;
  }
}
