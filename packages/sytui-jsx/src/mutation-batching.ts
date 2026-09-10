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
  const paintDefault = nativePaintDefault(name, value);
  if (paintDefault !== undefined) return paintDefault;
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
    case "justify":
      return value.kind === "text" && value.value === "start";
    case "align":
      return value.kind === "text" && value.value === "stretch";
    case "textAlign":
      return value.kind === "text" && value.value === "start";
    case "truncate":
    case "disabled":
    case "focusable":
      return value.kind === "bool" && !value.value;
    default:
      return false;
  }
}

function nativePaintDefault(name: string, value: SlicePropertyValue): boolean | undefined {
  switch (name) {
    case "radius":
      return value.kind === "integer" && value.value === 0n;
    case "opacity":
      return value.kind === "integer" && value.value === 255n;
    case "foreground":
    case "background":
      return value.kind === "text" && value.value === "default";
    case "emphasis":
      return value.kind === "text" && value.value.length === 0;
    default:
      return undefined;
  }
}

export function appendStyleClassMutation(
  operations: SliceMutation[],
  runtime: "rust" | "typescript",
  className: string | null,
  previousClassName: string | null | undefined,
  handle: SliceHandle,
): void {
  if (runtime !== "rust" || className === previousClassName) return;
  if (className === null && (previousClassName === null || previousClassName === undefined)) return;
  operations.push({ kind: "set-style-classes", handle, source: className ?? "" });
}

export function emitPropertyMap(
  handle: SliceHandle,
  next: ReadonlyMap<string, SlicePropertyValue>,
  previous: ReadonlyMap<string, SlicePropertyValue>,
  kind: "property" | "style",
  operations: SliceMutation[],
): void {
  for (const name of [...previous.keys()].toSorted()) {
    if (next.has(name)) continue;
    operations.push(
      kind === "property"
        ? { kind: "remove-property", handle, name }
        : { kind: "remove-style", handle, name },
    );
  }
  for (const name of [...next.keys()].toSorted()) {
    const value = next.get(name);
    if (value === undefined) continue;
    const oldValue = previous.get(name);
    if (oldValue !== undefined && samePropertyValue(oldValue, value)) continue;
    operations.push(
      kind === "property"
        ? { kind: "set-property", handle, name, value }
        : { kind: "set-style", handle, name, value },
    );
  }
}

function samePropertyValue(first: SlicePropertyValue, second: SlicePropertyValue): boolean {
  if (first.kind !== second.kind) return false;
  switch (first.kind) {
    case "bool":
      return first.value === second.value;
    case "integer":
      return first.value === second.value;
    case "text":
      return first.value === second.value;
    case "bytes":
      if (second.kind !== "bytes" || first.value.byteLength !== second.value.byteLength)
        return false;
      return first.value.every((byte, index) => byte === second.value[index]);
  }
}
