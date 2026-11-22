import {
  invalidInput,
  isFiniteInteger,
  type ControllerInput,
  type ControllerResult,
} from "./shared.ts";
import type { TreeVisibleItem } from "./tree.ts";
import { success, failure } from "../runtime/result.ts";

export type TreeCommand =
  | Readonly<{
      readonly kind: "move";
      readonly delta: number;
      readonly extend: boolean;
      readonly commandId: string;
    }>
  | Readonly<{ readonly kind: "first" | "last"; readonly commandId: string }>
  | Readonly<{ readonly kind: "parent" | "child"; readonly commandId: string }>
  | Readonly<{
      readonly kind: "toggle" | "expand" | "collapse";
      readonly commandId: string;
    }>
  | Readonly<{
      readonly kind: "typeahead";
      readonly text: string;
      readonly commandId: string;
    }>
  | Readonly<{
      readonly kind: "select";
      readonly toggle: boolean;
      readonly extend: boolean;
      readonly commandId: string;
    }>
  | Readonly<{ readonly kind: "select-all" | "clear-selection"; readonly commandId: string }>
  | Readonly<{ readonly kind: "activate"; readonly commandId: string }>;

export function treeCommand(input: ControllerInput): ControllerResult<TreeCommand> {
  if (typeof input !== "object" || input === null) {
    return failure(invalidInput("tree.dispatch", "invalid", "a tree controller input"));
  }
  if (input.kind === "command") {
    return treeCommandInput(input.commandId, input.amount, input.modifiers, input.text);
  }
  if (input.kind === "keyboard") return treeKeyboardCommand(input.key, input.modifiers);
  return treePointerCommand(input.gesture, input.delta, input.modifiers);
}

function treeCommandInput(
  commandId: string,
  amount?: number,
  modifiers?: readonly ("alt" | "control" | "meta" | "shift" | "super")[],
  text?: string,
): ControllerResult<TreeCommand> {
  const toggle = modifiers?.includes("control") === true || modifiers?.includes("meta") === true;
  const extend = modifiers?.includes("shift") === true;
  switch (commandId) {
    case "tree.previous":
      return success({ kind: "move", delta: -1, extend, commandId });
    case "tree.next":
      return success({ kind: "move", delta: 1, extend, commandId });
    case "tree.first":
      return success({ kind: "first", commandId });
    case "tree.last":
      return success({ kind: "last", commandId });
    case "tree.parent":
      return success({ kind: "parent", commandId });
    case "tree.child":
      return success({ kind: "child", commandId });
    case "tree.toggle":
      return success({ kind: "toggle", commandId });
    case "tree.expand":
      return success({ kind: "expand", commandId });
    case "tree.collapse":
      return success({ kind: "collapse", commandId });
    case "tree.typeahead":
      return typeaheadCommand(text, commandId);
    case "tree.select":
      return success({ kind: "select", toggle, extend, commandId });
    case "tree.toggle-select":
      return success({ kind: "select", toggle: true, extend: false, commandId });
    case "tree.select-all":
      return success({ kind: "select-all", commandId });
    case "tree.clear-selection":
      return success({ kind: "clear-selection", commandId });
    case "tree.activate":
      return success({ kind: "activate", commandId });
    case "tree.scroll": {
      const scrollAmount = amount ?? 0;
      if (!isFiniteInteger(scrollAmount) || scrollAmount === 0) {
        return failure(
          invalidInput("tree.command", String(scrollAmount), "a non-zero integer amount"),
        );
      }
      return success({ kind: "move", delta: scrollAmount, extend, commandId });
    }
    default:
      return failure(invalidInput("tree.command", commandId, "a tree command"));
  }
}

function treeKeyboardCommand(
  key: string,
  modifiers: readonly ("alt" | "control" | "meta" | "shift" | "super")[] | undefined,
): ControllerResult<TreeCommand> {
  const shift = modifiers?.includes("shift") === true;
  const toggle = modifiers?.includes("control") === true || modifiers?.includes("meta") === true;
  switch (key) {
    case "ArrowUp":
    case "k":
      return success({ kind: "move", delta: -1, extend: shift, commandId: "tree.previous" });
    case "ArrowDown":
    case "j":
      return success({ kind: "move", delta: 1, extend: shift, commandId: "tree.next" });
    case "ArrowLeft":
      return success({ kind: "parent", commandId: "tree.parent" });
    case "ArrowRight":
      return success({ kind: "child", commandId: "tree.child" });
    case "Home":
      return success({ kind: "first", commandId: "tree.first" });
    case "End":
      return success({ kind: "last", commandId: "tree.last" });
    case "Enter":
      return success({ kind: "activate", commandId: "tree.activate" });
    case " ":
      return success({ kind: "select", toggle, extend: false, commandId: "tree.select" });
    case "a":
    case "A":
      return toggle
        ? success({ kind: "select-all", commandId: "tree.select-all" })
        : typeaheadKey(key, modifiers);
    default:
      return typeaheadKey(key, modifiers);
  }
}

function typeaheadCommand(
  text: string | undefined,
  commandId: string,
): ControllerResult<TreeCommand> {
  if (!isPrintableText(text)) {
    return failure(invalidInput("tree.typeahead", "invalid", "bounded printable typeahead text"));
  }
  return success({ kind: "typeahead", text, commandId });
}

function typeaheadKey(
  key: string,
  modifiers: readonly ("alt" | "control" | "meta" | "shift" | "super")[] | undefined,
): ControllerResult<TreeCommand> {
  if (modifiers?.includes("control") || modifiers?.includes("meta") || modifiers?.includes("alt")) {
    return failure(invalidInput("tree.keyboard", key, "a supported tree key"));
  }
  return typeaheadCommand(key, "tree.typeahead");
}

function isPrintableText(value: string | undefined): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 65_536) return false;
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
      continue;
    }
    if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) return false;
    if (codeUnit < 0x20 || (codeUnit >= 0x7f && codeUnit <= 0x9f)) return false;
  }
  return true;
}

function treePointerCommand(
  gesture: Extract<ControllerInput, { readonly kind: "pointer" }>["gesture"],
  delta: number | undefined,
  modifiers: readonly ("alt" | "control" | "meta" | "shift" | "super")[] | undefined,
): ControllerResult<TreeCommand> {
  const toggle = modifiers?.includes("control") === true || modifiers?.includes("meta") === true;
  const extend = modifiers?.includes("shift") === true;
  if (gesture === "activate") {
    return success({ kind: "select", toggle, extend, commandId: "tree.select" });
  }
  if (gesture === "context") return success({ kind: "toggle", commandId: "tree.toggle" });
  if (gesture === "scroll") {
    const scrollDelta = delta ?? 0;
    if (!isFiniteInteger(scrollDelta) || scrollDelta === 0) {
      return failure(invalidInput("tree.pointer", String(scrollDelta), "a non-zero integer delta"));
    }
    return success({ kind: "move", delta: scrollDelta, extend, commandId: "tree.scroll" });
  }
  return failure(invalidInput("tree.pointer", gesture, "activate, context, or scroll"));
}

export function targetIndex(
  input: ControllerInput,
  visible: readonly TreeVisibleItem[],
): ControllerResult<number | undefined> {
  const index = input.kind === "command" || input.kind === "pointer" ? input.index : undefined;
  const id =
    input.kind === "command" || input.kind === "pointer"
      ? (input.itemId ?? input.targetId ?? input.sourceId)
      : undefined;
  if (id !== undefined) {
    if (typeof id !== "string" || id.length === 0 || id.length > 256) {
      return failure(
        invalidInput(
          "tree.target",
          typeof id !== "string" ? "invalid" : id.length === 0 ? "empty" : "oversized",
          "a bounded item ID",
        ),
      );
    }
    const semanticIndex = visible.findIndex((item) => item.id === id);
    if (semanticIndex < 0) {
      return failure(invalidInput("tree.target", id, "an existing visible tree ID"));
    }
    if (visible[semanticIndex]?.disabled) {
      return failure(invalidInput("tree.target", id, "an enabled visible tree ID"));
    }
    return success(semanticIndex);
  }
  if (index === undefined) return success(undefined);
  if (!isFiniteInteger(index) || index < 0 || index >= visible.length) {
    return failure(invalidInput("tree.target", String(index), "an existing visible tree index"));
  }
  if (visible[index]?.disabled) {
    return failure(invalidInput("tree.target", String(index), "an enabled visible tree index"));
  }
  return success(index);
}
