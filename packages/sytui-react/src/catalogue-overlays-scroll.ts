import type { ReactNode } from "react";
import type * as Native from "@sytui/ui";
import type { UICommonProps } from "@sytui/jsx";
import { bind, type ReactCatalogueComponent, type ReactCatalogueProps } from "./catalogue.ts";

type ReactSlots<Props, Names extends keyof Props> = Omit<Props, Names> & {
  readonly [Name in Names]?: ReactNode;
};

type DialogSlots = "title" | "descriptionContent" | "close";
export type DialogProps = ReactSlots<Native.DialogProps, DialogSlots>;
export type DrawerProps = ReactSlots<Native.DrawerProps, DialogSlots>;
export type SheetProps = ReactSlots<Native.SheetProps, DialogSlots>;
export type ResizableRegionProps = ReactSlots<Native.ResizableRegionProps, "content">;
export type SplitPaneProps = ReactSlots<
  Omit<Native.SplitPaneProps, "panes">,
  "primary" | "secondary" | "first" | "second"
> & { readonly panes?: readonly [ReactNode, ReactNode] };

export const Dialog = bind<DialogProps>("Dialog", ["title", "descriptionContent", "close"]);
export const ConfirmDialog = bind<Native.ConfirmDialogProps>("ConfirmDialog");
export const Drawer = bind<DrawerProps>("Drawer", ["title", "descriptionContent", "close"]);
export const Sheet = bind<SheetProps>("Sheet", ["title", "descriptionContent", "close"]);
export const Overlay = bind<Native.OverlayProps>("Overlay");
export const Popover = bind<Native.PopoverProps>("Popover");
export const Tooltip = bind<Native.TooltipProps>("Tooltip");
export const Toast = bind<Native.ToastProps>("Toast");
export const ToastStack = bind<Native.ToastStackProps>("ToastStack");
export const ScrollArea = bind<Native.ScrollAreaProps>(
  "ScrollArea",
  [],
  ["measuredScroll", "scrollbar"],
);
export const ScrollBar = bind<Native.ScrollBarProps>("ScrollBar", [], ["model", "scrollbar"]);
export const ScrollBarCorner = bind<UICommonProps>("ScrollBarCorner");
export const ResizableRegion = bind<ResizableRegionProps>("ResizableRegion", ["content"]);

const BoundSplitPane = bind<SplitPaneProps>("SplitPane", [
  "primary",
  "secondary",
  "first",
  "second",
]);
export const SplitPane: ReactCatalogueComponent<SplitPaneProps> = (
  props: ReactCatalogueProps<SplitPaneProps>,
) => {
  const { panes, ...rest } = props;
  // Native explicit panes take precedence over every alias, including null panes.
  return BoundSplitPane(
    panes === undefined
      ? rest
      : { ...rest, primary: panes[0], secondary: panes[1], first: undefined, second: undefined },
  );
};
