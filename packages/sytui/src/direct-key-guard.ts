/**
 * Keeps a press from an element nobody has seen: a second Enter must not confirm the dialog the
 * first one opens. Keys follow the focus, and the focus is there before its frame is.
 */

import type { NativeKey } from "./direct-event-records.ts";
import type { DirectInstance } from "./react/index.ts";

/** Presses of one key that follow each other faster than this come from holding it down. */
const HELD_MS = 200;

export interface KeyGuardOptions {
  /** Whether the user sees `target` and can reach it. */
  readonly isShown: (target: DirectInstance) => boolean;
  /** Milliseconds on a monotonic clock. */
  readonly now: () => number;
}

type PressKey = "enter" | "space";

const PRESS_KEYS: ReadonlyMap<string, PressKey> = new Map([
  ["enter", "enter"],
  ["return", "enter"],
  ["space", "space"],
  [" ", "space"],
]);

export class KeyGuard {
  readonly #options: KeyGuardOptions;
  /** The last press that was refused, until another key or a pause. Terminals do not tell a held key. */
  #refused: { readonly key: PressKey; readonly at: number } | null = null;
  /** The field, not shown yet, that the user has typed or moved in: a palette runs the match then. */
  #typedIn: DirectInstance | null = null;

  constructor(options: KeyGuardOptions) {
    this.#options = options;
  }

  /** Text, or a key that presses nothing, went to `target`. */
  typed(target: DirectInstance): void {
    this.#refused = null;
    this.#typedIn = target.kind === "input" && !this.#options.isShown(target) ? target : null;
  }

  /** Whether `input` would press `target` although it is not on the screen, or is such a press held on. */
  refuses(input: Pick<NativeKey, "key" | "modifiers" | "phase">, target: DirectInstance): boolean {
    const key = PRESS_KEYS.get(input.key.toLowerCase());
    const presses = key === "enter" || (key === "space" && target.kind !== "input");
    if (input.phase === "release") {
      if (key === this.#refused?.key) this.#refused = null;
      return false;
    }
    if (presses) return this.#refusesPress(key, input.phase === "repeat", target);
    if (input.modifiers.length === 0) this.typed(target);
    return false;
  }

  /** `refuses` for text, which is how most terminals send Space; characters read together are one text. */
  refusesText(text: string, target: DirectInstance): boolean {
    if (target.kind !== "input" && text.includes(" "))
      return this.#refusesPress("space", false, target);
    this.typed(target);
    return false;
  }

  #refusesPress(key: PressKey, repeats: boolean, target: DirectInstance): boolean {
    const at = this.#options.now();
    const last = this.#refused;
    const held = last?.key === key && (repeats || at - last.at <= HELD_MS);
    if (!held && (this.#options.isShown(target) || target === this.#typedIn)) {
      this.#refused = null;
      this.#typedIn = null;
      return false;
    }
    this.#refused = { key, at };
    return true;
  }
}
