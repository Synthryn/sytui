import { sameGradient, sameShadow } from "./paint-value-slice.ts";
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
  const expected = nativeDefaultStyles.get(name);
  return expected !== undefined && samePropertyValue(expected, value);
}

const nativeDefaultStyles: ReadonlyMap<string, SlicePropertyValue> = new Map([
  ["direction", { kind: "text", value: "column" }],
  ["overflow", { kind: "text", value: "visible" }],
  ["overflowX", { kind: "text", value: "visible" }],
  ["overflowY", { kind: "text", value: "visible" }],
  ["scrollbarWidth", { kind: "integer", value: 0n }],
  ["pointerEvents", { kind: "text", value: "auto" }],
  ["glyphProfile", { kind: "text", value: "unicode" }],
  ["fontWeight", { kind: "integer", value: 400n }],
  ["fontFamily", { kind: "text", value: "sans" }],
  ["fontSize", { kind: "integer", value: 1n }],
  ["width", { kind: "text", value: "auto" }],
  ["height", { kind: "text", value: "auto" }],
  ["gap", { kind: "integer", value: 0n }],
  ["padding", { kind: "integer", value: 0n }],
  ["justify", { kind: "text", value: "start" }],
  ["align", { kind: "text", value: "stretch" }],
  ["textAlign", { kind: "text", value: "start" }],
  ["truncate", { kind: "bool", value: false }],
  ["disabled", { kind: "bool", value: false }],
  ["focusable", { kind: "bool", value: false }],
  ["radius", { kind: "integer", value: 0n }],
  ["opacity", { kind: "integer", value: 255n }],
  ["foreground", { kind: "text", value: "default" }],
  ["background", { kind: "text", value: "default" }],
  ["emphasis", { kind: "text", value: "" }],
  ["borderWidth", { kind: "integer", value: 0n }],
  ["borderTopWidth", { kind: "integer", value: 0n }],
  ["borderRightWidth", { kind: "integer", value: 0n }],
  ["borderBottomWidth", { kind: "integer", value: 0n }],
  ["borderLeftWidth", { kind: "integer", value: 0n }],
]);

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
  force = false,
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
    if (!force && oldValue !== undefined && samePropertyValue(oldValue, value)) continue;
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
    case "gradient":
      return second.kind === "gradient" && sameGradient(first.value, second.value);
    case "shadow":
      return second.kind === "shadow" && sameShadow(first.value, second.value);
    case "bytes":
      if (second.kind !== "bytes" || first.value.byteLength !== second.value.byteLength)
        return false;
      return first.value.every((byte, index) => byte === second.value[index]);
  }
}
