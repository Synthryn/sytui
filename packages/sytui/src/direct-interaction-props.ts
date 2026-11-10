import type { AccessibilitySourceNode } from "@sytui/core";
import { isSemanticRole, semanticRoleSemantics, type SemanticRole } from "@sytui/spec";
import type { DirectInstance } from "@sytui/react";

const MAX_NAME = 512;
const PRESS_COMMAND = /^@sytui\/react\/(\d+)\/press$/u;

function isHandler(value: unknown): value is (event: unknown) => unknown {
  return typeof value === "function";
}

export function propFunction(
  instance: DirectInstance,
  name: string,
): ((event: unknown) => unknown) | null {
  const value = instance.props[name];
  return isHandler(value) ? value : null;
}

export function isDisabled(instance: DirectInstance): boolean {
  return instance.props.isDisabled === true;
}

/** An enabled element that authored any press callback. */
export function isPressable(instance: DirectInstance): boolean {
  return (
    !isDisabled(instance) &&
    (propFunction(instance, "onPress") !== null ||
      propFunction(instance, "onPressStart") !== null ||
      propFunction(instance, "onPressEnd") !== null)
  );
}

export function isFocusable(instance: DirectInstance): boolean {
  if (isDisabled(instance)) return false;
  return (
    instance.kind === "input" ||
    isPressable(instance) ||
    instance.props.focusable === true ||
    instance.props.tabIndex === 0
  );
}

/** Focusable, and reached by Tab: `excludeFromTabOrder` and `tabIndex={-1}` leave only `ref.focus()`. */
export function isTabStop(instance: DirectInstance): boolean {
  return (
    isFocusable(instance) &&
    instance.props.excludeFromTabOrder !== true &&
    instance.props.tabIndex !== -1
  );
}

export function hasHandler(instance: DirectInstance, names: readonly string[]): boolean {
  return names.some((name) => propFunction(instance, name) !== null);
}

export function pressCommandId(node: bigint): string {
  return `@sytui/react/${node.toString(10)}/press`;
}

export function pressCommandNode(commandId: string): bigint | null {
  const match = PRESS_COMMAND.exec(commandId);
  return match?.[1] === undefined ? null : BigInt(match[1]);
}

function textOf(instance: DirectInstance, budget: { left: number }): string {
  if (budget.left <= 0) return "";
  if (instance.text !== null && instance.kind !== "input") {
    budget.left -= instance.text.length;
    return instance.text;
  }
  let text = "";
  for (const child of instance.children) if (!child.hidden) text += textOf(child, budget);
  return text;
}

function ariaBoolean(props: DirectInstance["props"], name: string): boolean | null {
  const value = props[name];
  if (typeof value === "boolean") return value;
  return value === "true" ? true : value === "false" ? false : null;
}

/**
 * The accessibility record of one element, or null when it has no role or no
 * name to publish. `role`/`aria-*` follow the web names; `isDisabled` wins.
 */
export function accessibilitySource(
  instance: DirectInstance,
  parentId: bigint | null,
): AccessibilitySourceNode | null {
  const props = instance.props;
  const explicit = typeof props.role === "string" && isSemanticRole(props.role) ? props.role : null;
  const label = typeof props["aria-label"] === "string" ? props["aria-label"] : null;
  const pressable = isPressable(instance);
  const role: SemanticRole | null =
    explicit ??
    (instance.kind === "input"
      ? "textbox"
      : pressable
        ? "button"
        : label !== null
          ? "group"
          : null);
  if (role === null) return null;
  const input = instance.kind === "input";
  const name = (label ?? textOf(instance, { left: MAX_NAME })).slice(0, MAX_NAME).trim();
  if (name.length === 0 && !input) return null;
  const support = semanticRoleSemantics(role).state;
  const flag = (key: "checked" | "expanded", aria: string): boolean | null => {
    if (support[key] === "unsupported") return null;
    return ariaBoolean(props, aria) ?? (support[key] === "required" ? false : null);
  };
  const disabled =
    support.disabled !== "unsupported" &&
    (isDisabled(instance) || ariaBoolean(props, "aria-disabled") === true);
  const selected =
    support.selected !== "unsupported" && ariaBoolean(props, "aria-selected") === true;
  const focusable = isFocusable(instance);
  return {
    id: instance.handle.node,
    parentId,
    role,
    name:
      name.length === 0
        ? typeof props.placeholder === "string" && props.placeholder.trim().length > 0
          ? props.placeholder
          : role
        : name,
    value: input && typeof props.value === "string" ? props.value : null,
    state: Object.freeze({
      checked: flag("checked", "aria-checked"),
      disabled,
      expanded: flag("expanded", "aria-expanded"),
      selected,
    }),
    actions: Object.freeze([
      ...(pressable ? (["activate"] as const) : []),
      ...(focusable ? (["focus"] as const) : []),
      ...(input ? (["set-value"] as const) : []),
    ]),
  };
}
