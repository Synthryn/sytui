import * as React from "react";
import type { Key, ReactElement, ReactNode } from "react";
import * as Native from "@sytui/ui";
import type { UIActionHandler, UICommonProps, UIElement } from "@sytui/jsx";

/** Native declarations remain the only source of component prop shapes. */
export type ReactCatalogueProps<Props extends object> = Omit<Props, "children"> & {
  readonly children?: "children" extends keyof Props ? ReactNode : never;
  readonly key?: Key;
  readonly onAction?: UIActionHandler;
};

export type ReactCatalogueComponent<Props extends object> = <
  Input extends ReactCatalogueProps<Props>,
>(
  props: Input & {
    readonly [Name in Exclude<keyof Input, keyof ReactCatalogueProps<Props>>]: never;
  },
) => ReactElement;

// Only native view factories without controller or viewport metadata belong here.
export const catalogueBindings = {
  Box: Native.Box,
  Button: Native.Button,
  Column: Native.Column,
  Focusable: Native.Focusable,
  Panel: Native.Panel,
  Row: Native.Row,
  Sidebar: Native.Sidebar,
  Spacer: ({ children: _children, ...props }: UICommonProps): UIElement => Native.Spacer(props),
  Stack: Native.Stack,
} satisfies Readonly<Record<string, (props: UICommonProps) => UIElement>>;

export type CatalogueBindingName = keyof typeof catalogueBindings;
export const CATALOGUE_HOST = "sytui-catalogue";

function bind<Props extends object>(name: CatalogueBindingName): ReactCatalogueComponent<Props> {
  return (props: ReactCatalogueProps<Props>): ReactElement => {
    const { children, onAction, key: _key, ...componentProps } = props;
    return React.createElement(
      CATALOGUE_HOST,
      { componentName: name, componentProps, onAction },
      children,
    );
  };
}

export const Box = bind<Native.BoxProps>("Box");
export const Button = bind<Native.ButtonProps>("Button");
export const Column = bind<Native.ColumnProps>("Column");
export const Focusable = bind<Native.FocusableProps>("Focusable");
export const Panel = bind<Native.PanelProps>("Panel");
export const Row = bind<Native.RowProps>("Row");
export const Sidebar = bind<Native.SidebarProps>("Sidebar");
export const Spacer = bind<Native.SpacerProps>("Spacer");
export const Stack = bind<Native.StackProps>("Stack");
