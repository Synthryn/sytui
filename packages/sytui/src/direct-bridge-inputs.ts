import { loadNativeTextWrap } from "@sytui/host-node";
import type { UIElement, UIViewport } from "@sytui/jsx";
import { resolveViewportTree } from "@sytui/jsx/_internal/semantic-projection";
import type { DirectInstance } from "@sytui/react";
import {
  createInputAttachmentManager,
  type SytuiInputAttachmentManager,
} from "./input-attachment.ts";
import type { SytuiInputBinding } from "./input-binding.ts";

/** Each catalogue subtree retains its controllers while native ids follow its reconciler. */
export class DirectBridgeInputs {
  readonly #entries = new Map<
    DirectInstance,
    {
      manager: SytuiInputAttachmentManager;
      unsubscribe: () => void;
      bindings: readonly SytuiInputBinding[];
    }
  >();
  readonly #notify: (wrapper: DirectInstance) => void;
  readonly #textWrap = loadNativeTextWrap();

  constructor(notify: (wrapper: DirectInstance) => void) {
    this.#notify = notify;
  }

  discover(wrapper: DirectInstance, element: UIElement, viewport: UIViewport): UIElement {
    let entry = this.#entries.get(wrapper);
    if (entry === undefined) {
      const manager = createInputAttachmentManager([]);
      entry = {
        manager,
        unsubscribe: manager.subscribe(() => this.#notify(wrapper)),
        bindings: [],
      };
      this.#entries.set(wrapper, entry);
    }
    return entry.manager.discover(
      resolveViewportTree(element, {
        viewport,
        ...(this.#textWrap === undefined ? {} : { textWrap: this.#textWrap }),
      }),
    );
  }

  remap(wrapper: DirectInstance, native: ReadonlyMap<string, bigint>): void {
    const entry = this.#entries.get(wrapper);
    if (entry === undefined) return;
    entry.bindings = entry.manager.bindings().map((binding) => {
      const nodeId = native.get(binding.nodeId.toString(10));
      if (nodeId === undefined) throw new TypeError("a bridge input has no native identity");
      return { ...binding, nodeId };
    });
  }

  readonly bindings = (): readonly SytuiInputBinding[] =>
    [...this.#entries.values()].flatMap((entry) => entry.bindings);

  remove(wrapper: DirectInstance): void {
    const entry = this.#entries.get(wrapper);
    if (entry === undefined) return;
    this.#entries.delete(wrapper);
    entry.unsubscribe();
    entry.manager.dispose();
  }

  dispose(): void {
    for (const wrapper of this.#entries.keys()) this.remove(wrapper);
  }
}
