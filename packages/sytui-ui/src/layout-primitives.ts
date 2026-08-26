import {
  Overlay as NativeOverlay,
  View as NativeView,
  type OverlayProps,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";
import { cleanProps } from "./component-utils.ts";
import type { CatalogueComponent, StackProps } from "./component-types.ts";
import { Stack } from "./layout.ts";

/** A neutral view boundary whose layout is solved by the canonical renderer. */
export interface BoxProps extends UICommonProps {
  readonly label?: string;
}

/** A vertical `Stack` with a fixed direction that cannot be overridden. */
export type ColumnProps = Omit<StackProps, "direction">;

/** A horizontal `Stack` with a fixed direction that cannot be overridden. */
export type RowProps = Omit<StackProps, "direction">;

/** A framework-neutral visual layer backed by the JSX overlay primitive. */
export const Overlay: CatalogueComponent<OverlayProps> = (props: OverlayProps): UIElement =>
  NativeOverlay(cleanProps({ ...props }));

/** Creates a neutral view boundary without taking ownership of geometry. */
export const Box: CatalogueComponent<BoxProps> = (props: BoxProps): UIElement => {
  const { children, label, ...rest } = props;
  return NativeView(cleanProps({ ...rest, children, label }));
};

/** Creates a column stack without requiring a direction prop at each callsite. */
export const Column: CatalogueComponent<ColumnProps> = (props: ColumnProps): UIElement =>
  Stack({ ...props, direction: "column" });

/** Creates a row stack without requiring a direction prop at each callsite. */
export const Row: CatalogueComponent<RowProps> = (props: RowProps): UIElement =>
  Stack({ ...props, direction: "row" });

export type { OverlayProps };
