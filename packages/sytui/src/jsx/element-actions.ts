import type { ActionBinding } from "../spec/index.ts";
import type { UIElement } from "./types.ts";

/** Resolve host-owned callback generations after canonical style lowering. */
export type UIElementActionResolver = (index: number, disabled: boolean) => string;

const resolvers = new WeakMap<UIElement, UIElementActionResolver>();

export function retainElementActionResolver(
  element: UIElement,
  resolver: UIElementActionResolver,
): UIElement {
  resolvers.set(element, resolver);
  return element;
}

export function resolveElementActions(
  element: UIElement,
  bindings: readonly ActionBinding[],
  disabled: boolean,
): readonly ActionBinding[] | undefined {
  const resolveAction = resolvers.get(element);
  if (resolveAction === undefined) return undefined;
  return Object.freeze(
    bindings.map((binding, index) =>
      Object.freeze({
        ...binding,
        commandId: resolveAction(index, disabled || binding.disabled),
      }),
    ),
  );
}

export function copyElementActionResolver(
  source: UIElement,
  target: UIElement,
  fallback?: UIElement,
): void {
  const resolver =
    resolvers.get(source) ?? (fallback === undefined ? undefined : resolvers.get(fallback));
  if (resolver !== undefined) resolvers.set(target, resolver);
}
