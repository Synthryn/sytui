import { SLICE_MAX_RECORDS, type SliceHandle, type SliceMutation } from "./mutation-slice.ts";

/**
 * Keep one atomic batch within the protocol record cap without repeating the
 * parent append already performed by a create-child operation.
 */
export function boundedMutationOperations(
  operations: readonly SliceMutation[],
): readonly SliceMutation[] {
  if (operations.length <= SLICE_MAX_RECORDS) return operations;
  const createdChildren = new Set<string>();
  for (const operation of operations) {
    if (operation.kind === "create-view" || operation.kind === "create-text") {
      createdChildren.add(handleKey(operation.handle));
    }
  }
  return operations.filter(
    (operation) => operation.kind !== "append" || !createdChildren.has(handleKey(operation.child)),
  );
}

function handleKey(handle: SliceHandle): string {
  return `${handle.session}:${handle.node}:${handle.generation}`;
}
