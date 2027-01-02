import { MAX_ELEMENTS, MAX_FRAME_BYTES, MAX_TEXT_BYTES, MAX_WAITING_BYTES } from "../host-props.ts";
import type { DirectInstance } from "./contract.ts";
import {
  arrivalOf,
  isFiber,
  partBuilt,
  sharesAround,
  weigh,
  weighBoundary,
  type Fiber,
} from "./fiber.ts";
import {
  ElementLimitError,
  excess,
  isOfFrame,
  lastingOf,
  Load,
  MOST_SHARES,
  type Arrival,
  type Measure,
} from "./load.ts";
import { RenderLedger } from "./render-ledger.ts";

/** How often one render may add up the whole tree; each time what it took for granted was thrown away. */
const MAX_WALKS = 4;

/** What someone waits for. */
export interface Need {
  /** What was full. */
  readonly measure: Measure;
  readonly shares: number;
  /** How much of each must be free. */
  readonly room: Load;
  /** What {@link ElementRoom.lasting} was when it did not fit; null to try as soon as `room` is free. */
  readonly tried: number | null;
  /** Whether the next frame was full, so that there is room only once it has left. */
  readonly isAfterFrame: boolean;
  readonly retry: () => void;
}

/** A part of the limits. */
export function shareOfLimits(part: number): Load {
  const share = new Load();
  share.elements = Math.ceil(MAX_ELEMENTS * part);
  share.text = Math.ceil(MAX_TEXT_BYTES * part);
  share.context = Math.ceil(MAX_WAITING_BYTES * part);
  share.sent = Math.ceil(MAX_FRAME_BYTES * part);
  return share;
}

/**
 * Refuses what passes a limit while React still builds it: after the commit no boundary inside a
 * new subtree can take the error. Far from the limits a sum is enough, although React does not tell
 * what it takes out or throws away. Near them a ledger follows that.
 */
export class ElementRoom {
  readonly #mounted: Load;
  /** Drops from the next frame what it need not carry; false when there is nothing new to drop. */
  readonly #compact: () => boolean;
  #built = new Load();
  #ledger: RenderLedger | null = null;
  #walks = 0;
  /** Each with the count of frames that had left when it came. */
  readonly #waiting = new Map<Need, number>();
  #frames = 0;
  #isOffering = false;

  constructor(mounted: Load, compact: () => boolean) {
    this.#mounted = mounted;
    this.#compact = compact;
  }

  /** React starts a render from the root: what an earlier one built is mounted or gone. */
  start(): void {
    this.#built = new Load();
    this.#ledger = null;
    this.#walks = 0;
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
    if (isOfFrame(measure) && this.#compact()) measure = excess(this.#mounted, this.#built, shares);
    if (measure !== null && this.#ledger.isUnsure && this.#walks < MAX_WALKS) {
      this.#recount(fiber, instance, arrival);
      measure = excess(this.#mounted, this.#built, shares);
    }
    if (measure !== null) throw this.#refusal(measure, fiber, shares);
  }

  #refusal(measure: Measure, fiber: Fiber, shares: number): ElementLimitError {
    const inside = new Load();
    weighBoundary(fiber, inside);
    const refusal = { part: partBuilt(fiber), inside, measure, shares, room: this };
    return new ElementLimitError(refusal, this.#mounted, this.#built, refusal);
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

  /** How much is mounted of what `measure` limits, without what the next frame carries away. */
  lasting(measure: Measure): number {
    return lastingOf(measure, this.#mounted);
  }

  /** Calls `need.retry` once, when there is room. Returns what stops the wait. */
  whenFree(need: Need): () => void {
    this.#waiting.set(need, this.#frames);
    // The content that took the room may have gone already.
    this.#offerSoon();
    return () => void this.#waiting.delete(need);
  }

  /** The next frame is on its way, and the one after it is empty. */
  sent(): void {
    this.#mounted.sentFrame();
    this.#frames += 1;
    if (this.#waiting.size > 0) this.#offerSoon();
  }

  #offerSoon(): void {
    if (this.#isOffering) return;
    this.#isOffering = true;
    queueMicrotask(() => {
      this.#isOffering = false;
      this.offer();
    });
  }

  /** Content may have gone: those who wait try again, the last to come first, as far as it goes. */
  offer(): void {
    if (this.#waiting.size === 0) return;
    const given = new Load();
    for (const [need, since] of [...this.#waiting].toReversed()) {
      const { measure, shares, room, tried, isAfterFrame, retry } = need;
      if (isAfterFrame && since === this.#frames) continue;
      if (tried !== null && this.lasting(measure) + lastingOf(measure, room) > tried) continue;
      given.merge(room, 1);
      if (excess(this.#mounted, given, shares) === null) {
        this.#waiting.delete(need);
        retry();
      } else given.merge(room, -1);
    }
  }
}
