import type { TextSelectionController } from "../controllers/text-selection.ts";
import type { SytuiClipboard, SytuiEnvironment, SytuiMultiplexer } from "../capabilities.ts";

/**
 * Whether a finished selection is copied: `true` and `false` decide outright; `auto` copies unless
 * the detected multiplexer or host is one that already copies a selection itself.
 */
export function copiesOnSelect(
  setting: boolean | "auto",
  hosts: readonly SytuiMultiplexer[],
  environment: SytuiEnvironment,
): boolean {
  if (setting !== "auto") return setting;
  const host = environment.multiplexer.value;
  return host === null || !hosts.includes(host);
}

/**
 * Copy the selection to the clipboard each time a pointer drag, or a double or triple click, ends on a selection, when
 * `enabled()` says so at that moment. Returns the function that stops listening.
 */
export function installCopyOnSelect(
  selection: TextSelectionController,
  clipboard: Pick<SytuiClipboard, "write">,
  enabled: () => boolean,
): () => void {
  let dragging = selection.snapshot.dragging;
  return selection.subscribe((snapshot) => {
    const ended = dragging && !snapshot.dragging;
    dragging = snapshot.dragging;
    // A click selects the cell under it, and replacing the clipboard with that is never meant.
    if (ended && !snapshot.clicked && snapshot.selectedText !== "" && enabled()) {
      // A failed write is reported by the receipt; the selection stays either way.
      void clipboard.write(snapshot.selectedText);
    }
  });
}
