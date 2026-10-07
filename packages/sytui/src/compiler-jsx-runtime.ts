import { createElementFallback, type UIElement, type UIElementType, type UIKey } from "@sytui/jsx";
import type { jsx as jsxImplementation, jsxs as jsxsImplementation } from "@sytui/jsx/jsx-runtime";
import type { jsxDEV as jsxDevImplementation } from "@sytui/jsx/jsx-dev-runtime";

function createCompilerElement(
  type: UIElementType,
  props: Readonly<object> | null,
  key?: UIKey | null,
): UIElement {
  const compilerProps: Record<string, unknown> = { ...props };
  const propKey: unknown = Object.hasOwn(compilerProps, "key")
    ? Reflect.get(compilerProps, "key")
    : undefined;
  compilerProps.key = propKey === undefined ? key : propKey;

  if (typeof type === "function") return createElementFallback(type, compilerProps);
  return createElementFallback(type, compilerProps);
}

export const jsx: typeof jsxImplementation = (
  type: UIElementType,
  props: Readonly<object> | null = {},
  key?: UIKey | null,
): UIElement => createCompilerElement(type, props, key);

export const jsxs: typeof jsxsImplementation = (
  type: UIElementType,
  props: Readonly<object> | null = {},
  key?: UIKey | null,
): UIElement => createCompilerElement(type, props, key);

export const jsxDEV: typeof jsxDevImplementation = (
  type: UIElementType,
  props: Readonly<object> | null = {},
  key?: UIKey | null,
  _isStaticChildren?: boolean,
  _source?: unknown,
  _self?: unknown,
): UIElement => createCompilerElement(type, props, key);
