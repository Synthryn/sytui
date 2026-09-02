import {
  SLICE_MAX_RECORDS,
  type SliceHandle,
  type SliceMutation,
  type SlicePropertyValue,
} from "./mutation-slice.ts";

/**
 * Keep one atomic batch within the protocol record cap by removing only
 * default styles written while creating a node. New native nodes already have
 * those defaults; all structural and non-default style operations remain.
 */
export function boundedMutationOperations(
  operations: readonly SliceMutation[],
): readonly SliceMutation[] {
  if (operations.length <= SLICE_MAX_RECORDS) return operations;
  const createdNodes = new Set<string>();
  for (const operation of operations) {
    if (
      operation.kind === "create-root" ||
      operation.kind === "create-view" ||
      operation.kind === "create-text"
    ) {
      createdNodes.add(handleKey(operation.handle));
    }
  }
  return operations.filter((operation) => {
    if (operation.kind !== "set-style" || !createdNodes.has(handleKey(operation.handle))) {
      return true;
    }
    return !isNativeDefaultStyle(operation.name, operation.value);
  });
}

function handleKey(handle: SliceHandle): string {
  return `${handle.session}:${handle.node}:${handle.generation}`;
}

export function isNativeDefaultStyle(name: string, value: SlicePropertyValue): boolean {
  switch (name) {
    case "direction":
      return value.kind === "text" && value.value === "column";
    case "overflow":
      return value.kind === "text" && value.value === "visible";
    case "overflowX":
    case "overflowY":
      return value.kind === "text" && value.value === "visible";
    case "scrollbarWidth":
      return value.kind === "integer" && value.value === 0n;
    case "pointerEvents":
      return value.kind === "text" && value.value === "auto";
    case "glyphProfile":
      return value.kind === "text" && value.value === "unicode";
    case "width":
    case "height":
      return value.kind === "text" && value.value === "auto";
    case "gap":
    case "padding":
      return value.kind === "integer" && value.value === 0n;
    case "foreground":
    case "background":
      return value.kind === "text" && value.value === "default";
    case "emphasis":
      return value.kind === "text" && value.value.length === 0;
    case "truncate":
    case "disabled":
    case "focusable":
      return value.kind === "bool" && !value.value;
    default:
      return false;
  }
}
