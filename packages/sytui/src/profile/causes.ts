import type { FrameTrigger } from "./options.ts";

/** What a frame was drawn for. */
export interface FrameCause {
  readonly trigger: FrameTrigger;
  readonly startedAt: number;
  /** The element the input went to, where an observer names it. */
  readonly target: string | null;
}

/**
 * The input the next frame is drawn for. An input counts only when its handling asked for a frame:
 * one that changed nothing, or whose handler threw, is over and must not name a later frame.
 */
export class InputCauses {
  readonly #pendingWork: () => number;
  #resizedAt: number | null = null;
  /** The oldest input being handled. Wheels are handled in a batch, so several can be. */
  #open: FrameCause | null = null;
  #handling = 0;
  /** What is being handled asked for a frame that is not made yet. */
  #asks = false;
  /** The oldest handled input whose frame is not made yet, with the React work it left. */
  #waiting: { readonly cause: FrameCause; readonly work: number } | null = null;

  /** `pendingWork` gives the kinds of update React has still to render, a bit each. */
  constructor(pendingWork: () => number) {
    this.#pendingWork = pendingWork;
  }

  /** A resize redraws everything whatever else came, so the next frame is always its own. */
  resized(at: number): void {
    this.#resizedAt = at;
  }

  /** An event is being handled; `cause` is null for one that names no frame, a focus report say. */
  begin(cause: FrameCause | null): void {
    this.#handling += 1;
    this.#open ??= cause;
  }

  /** A frame was asked for. */
  requested(): void {
    if (this.#handling > 0) this.#asks = true;
  }

  /** The oldest event being handled is done; `draws` when the host draws a frame for it by itself. */
  end(draws: boolean): void {
    this.#handling = Math.max(0, this.#handling - 1);
    if (draws) this.#asks = true;
    if (this.#handling > 0) return;
    if (this.#asks && this.#open !== null) {
      this.#waiting ??= { cause: this.#open, work: this.#pendingWork() };
    }
    this.#open = null;
    this.#asks = false;
  }

  /** What the frame made now was drawn for; null when no input asked for it. */
  take(isEmpty: boolean): FrameCause | null {
    const resizedAt = this.#resizedAt;
    this.#resizedAt = null;
    const input = this.settle(isEmpty);
    return resizedAt === null ? input : { trigger: "resize", startedAt: resizedAt, target: null };
  }

  /**
   * A frame was made, so no input waits for it any more. React renders a transition after the frame
   * that was asked for with it: an empty frame leaves its input waiting while that work is pending.
   */
  settle(isEmpty: boolean): FrameCause | null {
    const cause = this.#waiting?.cause ?? (this.#asks ? this.#open : null);
    const pending = isEmpty ? this.#pendingWork() : 0;
    const work = (this.#waiting?.work ?? 0) & pending;
    this.#waiting = this.#waiting !== null && work !== 0 ? { ...this.#waiting, work } : null;
    this.#asks &&= pending !== 0;
    return cause;
  }
}
