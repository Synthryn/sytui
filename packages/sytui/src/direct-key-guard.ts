/**
 * Keeps a press from an element nobody has seen: a second Enter must not confirm the dialog the
 * first one opens. Keys follow the focus, and the focus is there before its frame is.
 */

import type { NativeKey } from "./direct-event-records.ts";
import { reachable } from "./direct-focus.ts";
import type { DirectInteractionGraph } from "./direct-interaction-graph.ts";
import type { DirectScroll } from "./direct-scroll.ts";
import type { DirectInstance } from "./react/index.ts";

/** Presses of one key that follow each other faster than this come from holding it down. */
const HELD_MS = 200;

type PressKey = "enter" | "space";

const PRESS_KEYS: ReadonlyMap<string, PressKey> = new Map([
  ["enter", "enter"],
  ["return", "enter"],
  ["space", "space"],
  [" ", "space"],
]);

export class KeyGuard {
  readonly #graph: Pick<DirectInteractionGraph, "focusedNode" | "pendingFocusTarget" | "topModal">;
  /** Places what the page on the screen has, and nothing else. */
  readonly #layout: Pick<DirectScroll, "rect">;
  /** Milliseconds on a monotonic clock. */
  readonly #now: () => number;
  /** The last press that was refused, until another key or a pause. Terminals do not tell a held key. */
  #refused: { readonly key: PressKey; readonly at: number } | null = null;
  /** The field, not shown yet, that the user has typed or moved in: a palette runs the match then. */
  #typedIn: DirectInstance | null = null;

  constructor(
    graph: DirectInteractionGraph,
    layout: Pick<DirectScroll, "rect">,
    now = (): number => performance.now(),
  ) {
    this.#graph = graph;
    this.#layout = layout;
    this.#now = now;
  }

  /** Text, or a key that presses nothing, went to `target`. */
  typed(target: DirectInstance): void {
    this.#refused = null;
    this.#typedIn = target.kind === "input" && !this.#isShown(target) ? target : null;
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
    const at = this.#now();
    const last = this.#refused;
    const held = last?.key === key && (repeats || at - last.at <= HELD_MS);
    if (!held && (this.#isShown(target) || target === this.#typedIn)) {
      this.#refused = null;
      this.#typedIn = null;
      return false;
    }
    this.#refused = { key, at };
    return true;
  }

  /** False for an element whose focus waits for its frame, and for one that the next frame covers. */
  #isShown(target: DirectInstance): boolean {
    const isPlaced = ({ handle }: DirectInstance): boolean =>
      this.#layout.rect(handle.node) !== null;
    const { node } = target.handle;
    if (this.#graph.pendingFocusTarget() === node) return isPlaced(target);
    if (this.#graph.focusedNode() !== node) return true;
    const modal = this.#graph.topModal();
    return modal === undefined || reachable(target, modal) || isPlaced(modal);
  }
}
