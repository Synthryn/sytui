import * as React from "react";
import type { ReactNode } from "react";
import type * as Native from "@sytui/ui";
import {
  bind,
  CATALOGUE_HOST,
  CATALOGUE_SLOT,
  type ReactCatalogueComponent,
  type ReactCatalogueProps,
} from "./catalogue.ts";

type ReactSlots<Props, Names extends keyof Props> = Omit<Props, Names> & {
  readonly [Name in Names]?: ReactNode;
};

type ShellSlot = "navbar" | "softCommandBar" | "commandBar" | "legend" | "sidebar" | "statusBar";
export type AppShellProps = ReactSlots<Native.AppShellProps, ShellSlot>;
export type ResponsiveShellProps = ReactSlots<Native.ResponsiveShellProps, "sidebar">;
export type GridItem = ReactSlots<Native.GridItem, "children" | "child" | "content" | "element">;
export type GridProps = Omit<Native.GridProps, "items"> & { readonly items?: readonly GridItem[] };

export const AppShell = bind<AppShellProps>("AppShell", [
  "navbar",
  "softCommandBar",
  "commandBar",
  "legend",
  "sidebar",
  "statusBar",
]);
export const CenteredStage = bind<Native.CenteredStageProps>("CenteredStage");
export const Navbar = bind<Native.NavbarProps>("Navbar");
export const ResponsiveShell = bind<ResponsiveShellProps>(
  "ResponsiveShell",
  ["sidebar"],
  ["drawerController"],
);

export const Grid: ReactCatalogueComponent<GridProps> = (props: ReactCatalogueProps<GridProps>) => {
  const { children, items, onAction, ...rest } = props;
  const slots: ReactNode[] = [];
  const descriptors = items?.map((item, index) => {
    const { children: itemChildren, child, content, element, ...descriptor } = item;
    for (const [name, value] of Object.entries({
      children: itemChildren,
      child,
      content,
      element,
    })) {
      if (value === undefined) continue;
      slots.push(
        React.createElement(
          CATALOGUE_SLOT,
          {
            key: `${String(item.id ?? index)}:${name}`,
            slotName: name,
            itemIndex: index,
          },
          value,
        ),
      );
    }
    return descriptor;
  });
  return React.createElement(CATALOGUE_HOST, {
    componentName: "Grid",
    componentProps: { ...rest, items: descriptors },
    onAction,
    children: [...React.Children.toArray(children), ...slots],
  });
};
