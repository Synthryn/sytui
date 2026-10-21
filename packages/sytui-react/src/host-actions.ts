import {
  retainElementActionResolver,
  semanticStyleState,
  type UIActionHandler,
  type UIElement,
  type UIPropValue,
} from "@sytui/jsx";
import {
  MAX_PROPS,
  MAX_STRING_LENGTH,
  ReactHostError,
  clonePropValue,
  equalPropValue,
  isPropArray,
  isPropObject,
  readEntries,
} from "./host-props.ts";

export interface ReactActionState {
  readonly props: Map<string, UIPropValue>;
  onAction: UIActionHandler | undefined;
  actionOwners: Map<string, object>;
}

export type ReactActionResolver = (
  owner: object,
  handler: UIActionHandler,
  disabled?: boolean,
) => string;
export function replaceProps(
  element: ReactActionState,
  props: Readonly<Record<string, unknown>>,
  normalized = false,
): void {
  const entries = readEntries(props, "properties");
  if (entries.length > MAX_PROPS + 3) {
    throw new ReactHostError("property count exceeds the adapter limit");
  }
  const nextProps = new Map<string, UIPropValue>();
  let onAction: UIActionHandler | undefined;
  for (const [key, value] of entries) {
    if (key === "children" || key === "key" || key === "ref" || value === undefined) continue;
    if (key === "onAction") {
      if (typeof value !== "function") throw new ReactHostError("onAction must be a function");
      onAction = (context) => Reflect.apply(value, undefined, [context]) as void | Promise<void>;
      continue;
    }
    if (key.startsWith("on")) {
      throw new ReactHostError(
        `callback property ${key} is unsupported; use onAction with semantic bindings instead`,
      );
    }
    if (key.length > MAX_STRING_LENGTH)
      throw new ReactHostError("property name exceeds the adapter limit");
    nextProps.set(key, normalized ? (value as UIPropValue) : clonePropValue(value, 0));
  }
  if (nextProps.size > MAX_PROPS) {
    throw new ReactHostError("property count exceeds the adapter limit");
  }
  if (onAction !== undefined && (!Array.isArray(props.bindings) || props.bindings.length === 0)) {
    throw new ReactHostError("onAction requires at least one semantic binding");
  }
  // Compare captured values, not React's freshly allocated inline style objects.
  if (
    !equalPropValue(element.props.get("style"), nextProps.get("style")) ||
    !equalPropValue(element.props.get("className"), nextProps.get("className")) ||
    !equalPropValue(element.props.get("responsive"), nextProps.get("responsive")) ||
    !equalPropValue(element.props.get("bindings"), nextProps.get("bindings")) ||
    !equalPropValue(
      semanticStyleState(element.props.get("semantics")),
      semanticStyleState(nextProps.get("semantics")),
    )
  ) {
    element.actionOwners.clear();
  }
  element.onAction = onAction;
  element.props.clear();
  for (const [key, value] of nextProps) element.props.set(key, value);
}
export function nativeProps(
  node: ReactActionState,
  resolveAction: ReactActionResolver,
): Readonly<Record<string, UIPropValue>> {
  const props = Object.fromEntries(node.props);
  const callback = node.onAction;
  const bindings = props.bindings;
  if (callback === undefined || !isPropArray(bindings)) {
    node.actionOwners = new Map();
    return props;
  }
  const owners = new Map<string, object>();
  props.bindings = Object.freeze(
    bindings.map((binding, index): UIPropValue => {
      if (!isPropObject(binding) || typeof binding.commandId !== "string") {
        throw new ReactHostError("onAction requires semantic command bindings");
      }
      const commandId = binding.commandId;
      const key = `${index}:${commandId}`;
      const owner = node.actionOwners.get(key) ?? {};
      owners.set(key, owner);
      const active = binding.disabled !== true;
      return Object.freeze({
        ...binding,
        disabled: !active,
        commandId: active
          ? resolveAction(owner, (context) => callback({ ...context, commandId }))
          : commandId,
      });
    }),
  );
  node.actionOwners = owners;
  return props;
}

export function retainActions(
  element: UIElement,
  node: ReactActionState,
  resolveAction: ReactActionResolver,
): UIElement {
  const callback = node.onAction;
  const bindings = node.props.get("bindings");
  const owners = node.actionOwners;
  if (callback === undefined || !isPropArray(bindings)) return element;
  return retainElementActionResolver(element, (index, disabled) => {
    const original = bindings[index];
    if (!isPropObject(original) || typeof original.commandId !== "string") {
      throw new ReactHostError("onAction requires semantic command bindings");
    }
    const commandId = original.commandId;
    const owner = owners.get(`${index}:${commandId}`);
    if (owner === undefined) return commandId;
    const resolved = resolveAction(
      owner,
      (context) => callback({ ...context, commandId }),
      disabled,
    );
    return disabled ? commandId : resolved;
  });
}
