import { propFunction } from "./direct-interaction-props.ts";
import type { DirectScroll } from "./direct-scroll.ts";
import type { DirectInstance } from "./react/index.ts";

/** A key stroke as scrolling reads it. */
interface ScrollKey {
  readonly key: string;
  readonly phase: string;
  readonly modifiers: readonly string[];
}

const PAGE_KEYS: ReadonlySet<string> = new Set(["pageup", "pagedown", "home", "end"]);

/** Which container the navigation keys of a stroke scroll. */
export class KeyScroll {
  readonly #scroll: DirectScroll;
  readonly #focused: () => bigint | null;
  /** The node last pressed, while focus has not moved since: a press into a scroller aims the keys at it. */
  #pressed: { readonly node: bigint; readonly focused: bigint | null } | null = null;

  constructor(scroll: DirectScroll, focused: () => bigint | null) {
    this.#scroll = scroll;
    this.#focused = focused;
  }

  press(node: bigint | null): void {
    this.#pressed = node === null ? null : { node, focused: this.#focused() };
  }

  /**
   * Navigation keys scroll the container around the pressed or focused node, unless the node edits
   * text with them. Space pages a focused scroller itself, Shift+Space pages back. Page keys, Home
   * and End scroll the page instead where the focus is `unseen`: to the user nothing holds them.
   */
  key(input: ScrollKey, target: DirectInstance, unseen = false): boolean {
    if (input.phase === "release" || target.kind === "input") return false;
    const node = target.handle.node;
    if (input.key === " " || input.key.toLowerCase() === "space") {
      if (input.modifiers.some((name) => name !== "shift") || !this.#isScroller(target)) {
        return false;
      }
      return this.#scroll.key(node, input.modifiers.includes("shift") ? "pageup" : "pagedown");
    }
    if (input.modifiers.length > 0) return false;
    if (unseen && PAGE_KEYS.has(input.key.toLowerCase())) return this.#scroll.pageKey(input.key);
    const pressed = this.#pressed;
    if (pressed !== null && pressed.focused === this.#focused()) {
      if (this.#scroll.key(pressed.node, input.key)) return true;
    }
    return this.#scroll.key(node, input.key);
  }

  /** Whether `target` scrolls its own content and does nothing else on a press. */
  #isScroller(target: DirectInstance): boolean {
    if (propFunction(target, "onPress") !== null) return false;
    const rect = this.#scroll.contentRect(target.handle.node);
    const extent = this.#scroll.scrollInfo(target.handle.node)?.extent;
    return rect !== null && extent !== undefined && extent.height > rect.height;
  }
}
