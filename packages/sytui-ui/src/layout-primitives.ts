import {
  Overlay as NativeOverlay,
  View as NativeView,
  type OverlayProps,
  type UICommonProps,
  type UIElement,
} from "@sytui/jsx";
import { applyPartStyleToChild, cleanProps } from "./component-utils.ts";
import { mergeUIStyle } from "./component-helpers.ts";
import type { CatalogueComponent, LayoutPartStyles, StackProps } from "./component-types.ts";
import { Stack } from "./layout.ts";
import { mergeUIClassName } from "./theme.ts";

/** A neutral view boundary whose layout is solved by the canonical renderer. */
export interface BoxProps extends UICommonProps {
  readonly label?: string;
  readonly partStyles?: LayoutPartStyles;
}

/** A zero-content view boundary for flexible or fractional layout space. */
export type SpacerProps = Omit<UICommonProps, "children">;

/** A vertical `Stack` with a fixed direction that cannot be overridden. */
export type ColumnProps = Omit<StackProps, "direction">;

/** A horizontal `Stack` with a fixed direction that cannot be overridden. */
export type RowProps = Omit<StackProps, "direction">;

/** A framework-neutral visual layer backed by the JSX overlay primitive. */
export const Overlay: CatalogueComponent<OverlayProps> = (props: OverlayProps): UIElement =>
  NativeOverlay(cleanProps({ ...props }));

/** Creates a neutral view boundary without taking ownership of geometry. */
export const Box: CatalogueComponent<BoxProps> = (props: BoxProps): UIElement => {
  const { children, label, className, partStyles, ...rest } = props;
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  return NativeView(
    cleanProps({
      ...rest,
      children: applyPartStyleToChild(children, partStyles?.content),
      className: mergeUIClassName(className, partStyles?.root?.className),
      label,
      style: rootStyle,
    }),
  );
};

/** Creates a view with no content; callers control its size through styles. */
export const Spacer: CatalogueComponent<SpacerProps> = (props: SpacerProps): UIElement =>
  NativeView(cleanProps({ ...props, children: undefined }));

/** Creates a column stack without requiring a direction prop at each callsite. */
export const Column: CatalogueComponent<ColumnProps> = (props: ColumnProps): UIElement =>
  Stack({ ...props, direction: "column" });

/** Creates a row stack without requiring a direction prop at each callsite. */
export const Row: CatalogueComponent<RowProps> = (props: RowProps): UIElement =>
  Stack({ ...props, direction: "row" });

export type { OverlayProps };
