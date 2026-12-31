import type { UIElement, UIElementKind, UIPropValue } from "./jsx/index.ts";

export type {
  AppRenderContext,
  RenderContext,
  UIChild,
  UIElement,
  UIViewport,
} from "./jsx/index.ts";

export type SytuiUIElementKind = UIElementKind;
export type SytuiUIPropValue = UIPropValue;

/** Typed component authoring function for custom facade-owned components. */
export type UIComponent<Props extends object = object> = (props: Props) => UIElement;
