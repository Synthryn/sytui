import type { ActionBinding, PrimitiveProps } from "@sytui/spec";
import type { UIElement } from "./types.ts";

const defaultTextSelection = new WeakSet<UIElement>();

export function retainDefaultTextSelection(element: UIElement): UIElement {
  defaultTextSelection.add(element);
  return element;
}

export function copyDefaultTextSelection(
  source: UIElement,
  target: UIElement,
  patch?: Readonly<object>,
): UIElement {
  if (
    defaultTextSelection.has(source) &&
    (patch === undefined || !Object.hasOwn(patch, "selectable"))
  )
    defaultTextSelection.add(target);
  return target;
}

export function effectiveTextSelection(
  element: UIElement,
  primaryScope: boolean,
  selectable: boolean,
): boolean {
  return defaultTextSelection.has(element) && primaryScope ? false : selectable;
}

export function primaryTextSelectionScope(
  element: UIElement,
  input: boolean,
  inherited: boolean,
  bindings: readonly ActionBinding[],
): boolean {
  const boundary = input || element.kind === "portal" || element.kind === "overlay";
  return (
    (!boundary && inherited) ||
    bindings.some((binding) =>
      binding.pointerRoutes.some(
        (route) =>
          (route.gesture === "activate" || route.gesture === "drag") &&
          (route.button === "primary" || route.button === null),
      ),
    )
  );
}

export function resolveTextSelection(
  element: UIElement,
  props: PrimitiveProps,
  bindings: readonly ActionBinding[],
  inherited: boolean,
): Readonly<{
  props: PrimitiveProps;
  bindings: readonly ActionBinding[];
  primaryTextScope: boolean;
}> {
  const primaryTextScope = primaryTextSelectionScope(
    element,
    props.kind === "input",
    inherited,
    bindings,
  );
  return {
    primaryTextScope,
    bindings,
    props:
      props.kind === "text"
        ? Object.freeze({
            ...props,
            selectable: effectiveTextSelection(element, primaryTextScope, props.selectable),
          })
        : props,
  };
}
