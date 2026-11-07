import { View as NativeView, type UIElement } from "@sytui/jsx";
import {
  cells,
  disableBindings,
  mergeInteraction,
  mergeLayout,
  mergeLayoutDefaults,
  mergeUIStyle,
  withDisabled,
  withExpanded,
  withRole,
} from "./component-helpers.ts";
import { applyPartStyleToChild, cleanProps } from "./component-utils.ts";
import type {
  CatalogueComponent,
  ButtonProps,
  CardProps,
  FocusableProps,
  NavbarProps,
  PanelProps,
  SidebarProps,
  StackProps,
} from "./component-types.ts";
import { boundedColumns, responsiveMode } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";
import { mergeUIClassName } from "./theme.ts";

export const Stack: CatalogueComponent<StackProps> = (props: StackProps): UIElement => {
  const { children, className, direction, gap, partStyles, ...rest } = props;
  const rootStyle = mergeUIStyle(rest.style, partStyles?.root?.style);
  return NativeView(
    cleanProps({
      ...rest,
      children: applyPartStyleToChild(children, partStyles?.content),
      className: mergeUIClassName(className, partStyles?.root?.className),
      style: mergeLayout(mergeLayoutDefaults(rootStyle, { direction: "column" }), {
        ...(direction === undefined ? {} : { direction }),
        ...(gap === undefined ? {} : { gap }),
      }),
    }),
  );
};

export const Sidebar: CatalogueComponent<SidebarProps> = (props: SidebarProps): UIElement => {
  const { children, label = "sidebar", width = 24, expanded, collapsedWidth = 3, ...rest } = props;
  const isExpanded = expanded ?? true;
  const effectiveWidth = isExpanded ? width : Math.min(width, collapsedWidth);
  const defaults = mergeLayoutDefaults(rest.style, { direction: "column", width: cells(24) });
  const style =
    props.width !== undefined || !isExpanded
      ? mergeLayout(defaults, { width: cells(effectiveWidth) })
      : defaults;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style,
      semantics: withRole(
        expanded === undefined ? rest.semantics : withExpanded(rest.semantics, isExpanded),
        "list",
        label,
      ),
    }),
  );
};

export const Navbar: CatalogueComponent<NavbarProps> = (props: NavbarProps): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => Navbar(resolvedProps));
  }
  const { children, columns, label = "navigation", ...rest } = props;
  const narrow = responsiveMode(boundedColumns(columns)) === "narrow";
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeLayoutDefaults(rest.style, {
        direction: narrow ? "column" : "row",
        flexShrink: 0,
        ...(narrow
          ? {
              width: { kind: "percent", basisPoints: 10_000 },
              overflow: "clip",
            }
          : {
              height: cells(1),
              overflow: "scroll",
            }),
      }),
      semantics: withRole(rest.semantics, "application", label),
    }),
  );
};

export const Panel: CatalogueComponent<PanelProps> = (props: PanelProps): UIElement => {
  const { children, label = "panel", ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeLayoutDefaults(rest.style, { direction: "column" }),
      semantics: withRole(rest.semantics, "region", label),
    }),
  );
};

/**
 * A surface for one self-contained piece of content. Its radius and
 * elevation use the theme's scales: graphics terminals round the corners and
 * draw the shadow, while cells keep a square border.
 */
export const Card: CatalogueComponent<CardProps> = (props: CardProps): UIElement => {
  const { children, label = "card", radius = "lg", elevation = "md", className, ...rest } = props;
  const surface =
    rest.style?.recipe === undefined
      ? mergeUIClassName(
          `col gap-1 px-1 bg-surface fg-text border border-border rounded-${radius}`,
          elevation === "none" ? undefined : `shadow-${elevation}`,
        )
      : undefined;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      className: mergeUIClassName(surface, className),
      style: mergeLayoutDefaults(rest.style, { direction: "column" }),
      semantics: withRole(rest.semantics, "region", label),
    }),
  );
};

export const Focusable: CatalogueComponent<FocusableProps> = (props: FocusableProps): UIElement => {
  const { children, label = "focusable", role = "region", disabled = false, ...rest } = props;
  return NativeView(
    cleanProps({
      ...rest,
      children,
      label,
      style: mergeInteraction(rest.style, { disabled, focusable: true }),
      semantics: withRole(withDisabled(rest.semantics, disabled), role, label),
      bindings: disabled ? disableBindings(rest.bindings) : rest.bindings,
    }),
  );
};

export type {
  ButtonProps,
  CardProps,
  FocusableProps,
  NavbarProps,
  PanelProps,
  SidebarProps,
  StackProps,
};
