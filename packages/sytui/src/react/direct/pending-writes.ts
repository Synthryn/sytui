import { lastWrites, withoutPassing } from "../../jsx/last-writes.ts";
import type { SliceMutation } from "../../jsx/index.ts";
import type { DirectInstance } from "./contract.ts";
import { excess, isOfFrame, Load, type Measure } from "./load.ts";

/** From this many on, pending writes that a later one replaces are dropped before the next take. */
const MERGE_FROM = 1_024;
const NOTHING = new Load();

/** The mutations of the next frame, without those that later ones undo or replace. */
export class PendingWrites {
  /** Always the same array. */
  readonly operations: SliceMutation[] = [];
  readonly #load: Load;
  readonly #written = new Set<DirectInstance>();
  /** The elements made since the last take. */
  readonly #made = new Set<bigint>();
  #isRewritten = false;
  /** Drop replaced writes at this many; grows with what stays, so a commit looks at each a few times at most. */
  #mergeAt = MERGE_FROM;
  /** How many were left when some were dropped last. */
  #left = 0;

  constructor(load: Load) {
    this.#load = load;
  }

  /** `instance` is about to be written. */
  note(instance: DirectInstance): void {
    if (!this.#written.has(instance)) {
      this.#written.add(instance);
      return;
    }
    this.#isRewritten = true;
    this.merge();
  }

  made(node: bigint): void {
    this.#made.add(node);
  }

  gone(node: bigint): void {
    if (this.#made.delete(node)) this.#isRewritten = true;
  }

  merge(): void {
    if (this.operations.length >= this.#mergeAt) this.compact();
  }

  /** Drops what need not be sent; false when there is nothing new to drop. */
  compact(): boolean {
    const before = this.operations.length;
    if (!this.#isRewritten || before === this.#left) return false;
    const kept = lastWrites(withoutPassing(this.operations));
    this.operations.length = 0;
    for (const operation of kept) this.operations.push(operation);
    this.#left = kept.length;
    this.#mergeAt = Math.max(MERGE_FROM, kept.length * 2);
    this.#load.measureFrame(kept);
    return kept.length < before;
  }

  /** The limit that what is mounted passes, or null. */
  excess(): Measure | null {
    const measure = excess(this.#load, NOTHING, 0);
    return isOfFrame(measure) && this.compact() ? excess(this.#load, NOTHING, 0) : measure;
  }

  /** Empties the frame. */
  take(): readonly SliceMutation[] {
    this.compact();
    const taken = this.operations.slice();
    this.operations.length = 0;
    this.#load.takeFrame();
    this.#written.clear();
    this.#made.clear();
    this.#isRewritten = false;
    this.#mergeAt = MERGE_FROM;
    this.#left = 0;
    return taken;
  }
}
