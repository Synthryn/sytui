import type { DragAndDropHooks, DragAndDropOptions } from "./types.ts";

/**
 * In-app drag and drop for `ListBox`, `GridList`, `Tree` and `Table` (React Aria's `useDragAndDrop`
 * shape): pass the result as `dragAndDropHooks`. A pointer drag follows the pointer with a
 * preview and drop indicators between rows; a keyboard drag starts with Enter on a
 * `<Button slot="drag">` (or Alt+Enter on an item), Arrow keys choose the target (Tab the next
 * collection), Enter drops, Escape cancels, and a live region announces each step.
 */
export function useDragAndDrop(options: DragAndDropOptions): {
  dragAndDropHooks: DragAndDropHooks;
} {
  return { dragAndDropHooks: { options } };
}
