import type { InputInteractionReceipt } from "./host/index.ts";
import { shortcutKey } from "./runtime/layout-fallback-key.ts";
import { startEngineTimer, type Timer } from "./runtime/timers.ts";

/** A full repaint sends every image again, so requests closer together than this share one. */
export const SCREEN_REPAINT_INTERVAL_MS = 250;

/**
 * Runs the first request at once and folds those that follow within the interval into one more. It
 * is told whether the terminal was only `resized` for all of them: nothing else wrote to the screen
 * then, and a split footer is still there.
 */
export class ScreenRepaint {
  readonly #run: (resized: boolean) => Promise<void>;
  readonly #onError: (error: unknown) => void;
  #cooldown: Timer | null = null;
  #running = false;
  #requested = false;
  #onlyResized = true;
  #closed = false;

  constructor(run: (resized: boolean) => Promise<void>, onError: (error: unknown) => void) {
    this.#run = run;
    this.#onError = onError;
  }

  request(resized = false): void {
    if (this.#closed) return;
    this.#requested = true;
    this.#onlyResized &&= resized;
    if (this.#running || this.#cooldown !== null) return;
    void this.#repaint();
  }

  close(): void {
    this.#closed = true;
    this.#cooldown?.cancel();
    this.#cooldown = null;
  }

  async #repaint(): Promise<void> {
    const resized = this.#onlyResized;
    this.#onlyResized = true;
    this.#requested = false;
    this.#running = true;
    try {
      await this.#run(resized);
    } catch (error: unknown) {
      if (!this.#closed) this.#onError(error);
    }
    this.#running = false;
    if (this.#closed) return;
    this.#cooldown = startEngineTimer(
      () => {
        this.#cooldown = null;
        if (this.#requested) void this.#repaint();
      },
      SCREEN_REPAINT_INTERVAL_MS,
      { unref: true },
    );
  }
}

/**
 * Whether Ctrl with `letter` arrived and no handler took it: the keys a shell acts on, Ctrl+L
 * (repaint) and Ctrl+Z (suspend).
 */
export function hasUnclaimedControlKey(
  receipts: readonly InputInteractionReceipt[] | undefined,
  letter: "l" | "z",
): boolean {
  return (
    receipts?.some(
      ({ event, handled }) =>
        !handled &&
        event.type === "key" &&
        event.eventType !== "release" &&
        isControlKey(event, letter),
    ) ?? false
  );
}

/** Whether a key is Ctrl with `letter` and no other modifier. */
export function isControlKey(event: Parameters<typeof shortcutKey>[0], letter: "l" | "z"): boolean {
  return (
    event.modifiers.length === 1 &&
    event.modifiers[0] === "ctrl" &&
    shortcutKey(event).toLowerCase() === letter
  );
}
