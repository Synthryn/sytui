import * as React from "react";
import type { Key, ReactElement, ReactNode } from "react";
import * as Native from "@sytui/ui";
import type { UIActionHandler, UICommonProps, UIElement } from "@sytui/jsx";
import { catalogueText } from "./catalogue-text.ts";

/** Native declarations remain the only source of component prop shapes. */
export type ReactCatalogueProps<Props extends object> = Omit<Props, "children"> & {
  readonly children?: "children" extends keyof Props ? ReactNode : never;
  readonly key?: Key;
  readonly onAction?: UIActionHandler;
};

export type ReactCatalogueComponent<Props extends object> = <
  Input extends ReactCatalogueProps<Props> & {
    readonly [Name in Exclude<keyof Input, keyof ReactCatalogueProps<Props>>]: never;
  },
>(
  props: Input,
) => ReactElement;

/** Erase only the registry transport type; public bindings retain native props. */
export function nativeBinding<Props extends object>(
  factory: (props: Props) => UIElement,
): (props: UICommonProps) => UIElement {
  return (props) => factory(props as Props);
}
export const catalogueBindings = {
  Box: Native.Box,
  Breadcrumb: nativeBinding<Native.BreadcrumbProps>(Native.Breadcrumb),
  Button: Native.Button,
  Column: Native.Column,
  EmptyState: Native.EmptyState,
  FailureState: Native.FailureState,
  Focusable: Native.Focusable,
  LoadingState: Native.LoadingState,
  Panel: Native.Panel,
  Row: Native.Row,
  Sidebar: Native.Sidebar,
  Spacer: ({ children: _children, ...props }: UICommonProps): UIElement => Native.Spacer(props),
  Spinner: Native.Spinner,
  Stack: Native.Stack,
  StatusState: nativeBinding<Native.StatusStateProps>(Native.StatusState),
  Text: catalogueText,
  ThemePreview: nativeBinding<Native.ThemePreviewProps>(Native.ThemePreview),
} satisfies Readonly<Record<string, (props: UICommonProps) => UIElement>>;

export type CatalogueBindingName = keyof typeof catalogueBindings;
export const CATALOGUE_HOST = "sytui-catalogue";

function bind<Props extends object>(name: CatalogueBindingName): ReactCatalogueComponent<Props> {
  return (props: ReactCatalogueProps<Props>): ReactElement => {
    const { children, onAction, key: _key, ...componentProps } = props;
    const controller = "controller" in componentProps ? componentProps.controller : undefined;
    return React.createElement(
      CATALOGUE_HOST,
      { componentName: name, componentProps, controller, onAction },
      children,
    );
  };
}

export const Box = bind<Native.BoxProps>("Box");
export const Breadcrumb = bind<Native.BreadcrumbProps>("Breadcrumb");
export const Button = bind<Native.ButtonProps>("Button");
export const Column = bind<Native.ColumnProps>("Column");
export const EmptyState = bind<Native.EmptyStateProps>("EmptyState");
export const FailureState = bind<Native.FailureStateProps>("FailureState");
export const Focusable = bind<Native.FocusableProps>("Focusable");
export const LoadingState = bind<Native.LoadingStateProps>("LoadingState");
export const Panel = bind<Native.PanelProps>("Panel");
export const Row = bind<Native.RowProps>("Row");
export const Sidebar = bind<Native.SidebarProps>("Sidebar");
export const Spacer = bind<Native.SpacerProps>("Spacer");
export const Spinner = bind<Native.SpinnerProps>("Spinner");
export const Stack = bind<Native.StackProps>("Stack");
export const StatusState = bind<Native.StatusStateProps>("StatusState");
export const Text = bind<Native.TextProps>("Text");
export const ThemePreview = bind<Native.ThemePreviewProps>("ThemePreview");
