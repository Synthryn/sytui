import type { SliceMutation } from "../jsx/index.ts";

/** What a frame changes. */
export function describeOperations(operations: readonly SliceMutation[]): {
  readonly transaction: string | null;
  readonly ops: number;
  readonly nodes: number;
} {
  const nodes = new Set<bigint>();
  let transaction: string | null = null;
  let ops = 0;
  for (const operation of operations) {
    if (operation.kind === "commit") {
      transaction = operation.transaction.toString(10);
      continue;
    }
    const node =
      "handle" in operation
        ? operation.handle.node
        : "child" in operation
          ? operation.child.node
          : null;
    ops += 1;
    if (node !== null) nodes.add(node);
  }
  return { transaction, ops, nodes: nodes.size };
}
