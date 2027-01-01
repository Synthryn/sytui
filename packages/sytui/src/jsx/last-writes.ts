import type { SliceMutation } from "./mutation-slice.ts";

/**
 * `operations` without the texts and properties that a later one of the same list replaces. All
 * else stays, in its order, and a node made anew under a used handle starts over.
 */
export function lastWrites(operations: readonly SliceMutation[]): SliceMutation[] {
  const texts = new Set<bigint>();
  const properties = new Map<bigint, Set<string>>();
  const kept: SliceMutation[] = [];
  for (let index = operations.length - 1; index >= 0; index -= 1) {
    const operation = operations[index];
    if (operation === undefined) continue;
    const { kind } = operation;
    if (kind === "set-text" || kind === "insert-text" || kind === "delete-text") {
      // An edit is of the text before it.
      if (texts.has(operation.handle.node)) continue;
      if (kind === "set-text") texts.add(operation.handle.node);
    } else if (kind === "set-property" || kind === "remove-property") {
      const { node } = operation.handle;
      let names = properties.get(node);
      if (names === undefined) {
        names = new Set();
        properties.set(node, names);
      }
      if (names.has(operation.name)) continue;
      names.add(operation.name);
    } else if (
      kind === "create-root" ||
      kind === "create-view" ||
      kind === "create-text" ||
      kind === "delete"
    ) {
      texts.delete(operation.handle.node);
      properties.delete(operation.handle.node);
    }
    kept.push(operation);
  }
  return kept.toReversed();
}
