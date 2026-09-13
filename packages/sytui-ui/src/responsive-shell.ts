import type { DialogController } from "@sytui/controllers";
import type { UIActionBinding, UIChild, UICommonProps, UIElement } from "@sytui/jsx";

import { Button, Text } from "./controls.ts";
import { Drawer } from "./drawer.ts";
import { Panel, Sidebar, Stack } from "./layout.ts";
import {
  responsiveMode,
  boundedColumns,
  boundedSidebarWidth,
  narrowDrawerWidth,
  shellSemantics,
  suffixedId,
} from "./catalogue/shell-policy.ts";
import { shellStyle } from "./shell-render-helpers.ts";
import type { CatalogueComponent } from "./component-types.ts";

export type { ResponsiveColumns, ResponsiveMode } from "./catalogue/shell-policy.ts";
export type ResponsiveNarrowMode = "drawer" | "stack";

export interface ResponsiveShellProps extends UICommonProps {
  /** Current terminal width in cells, supplied by the host render context. */
  readonly columns: number;
  readonly label?: string;
  /** The navigation surface shown beside content or inside the narrow drawer. */
  readonly sidebar?: UIChild;
  readonly sidebarLabel?: string;
  readonly sidebarWidth?: number;
  /** Controlled expansion state; focus managers can re-render this value. */
  readonly sidebarExpanded?: boolean;
  /** Compact rail width used while `sidebarExpanded` is false. */
  readonly sidebarCollapsedWidth?: number;
  readonly contentLabel?: string;
  /** Narrow mode keeps navigation visible or turns it into a controlled drawer. */
  readonly narrowMode?: ResponsiveNarrowMode;
  readonly drawerOpen?: boolean;
  readonly drawerLabel?: string;
  readonly drawerCommandId?: string;
  readonly drawerCloseCommandId?: string;
  readonly drawerBindings?: readonly UIActionBinding[];
  readonly drawerController?: DialogController;
}

/**
 * Composes a browser-familiar application shell without coupling it to an app
 * state shape. At narrow widths the caller controls whether the sidebar stays
 * stacked or is exposed through a keyboard/mouse-accessible drawer.
 */
export const ResponsiveShell: CatalogueComponent<ResponsiveShellProps> = (
  props: ResponsiveShellProps,
): UIElement => {
  const {
    children,
    columns,
    sidebar,
    sidebarLabel = "sidebar",
    sidebarWidth = 24,
    sidebarExpanded,
    sidebarCollapsedWidth,
    contentLabel,
    label = "application",
    narrowMode = "drawer",
    drawerOpen = false,
    drawerLabel = `open ${sidebarLabel}`,
    drawerCommandId = "shell.drawer.toggle",
    drawerCloseCommandId = "shell.drawer.close",
    drawerBindings,
    drawerController,
    id,
    semantics: sourceSemantics,
    ...rest
  } = props;
  const mode = responsiveMode(columns);
  const safeColumns = boundedColumns(columns);
  const safeSidebarWidth = Math.min(safeColumns, boundedSidebarWidth(sidebarWidth));
  const drawerWidth = narrowDrawerWidth(safeColumns, safeSidebarWidth);
  const content = Panel({
    id: suffixedId(id, "content"),
    label: contentLabel ?? `${label} content`,
    children,
    style: { layout: { width: { kind: "fraction", weight: 1 } } },
  });
  const navigation = Sidebar({
    id: suffixedId(id, "sidebar"),
    label: sidebarLabel,
    width: safeSidebarWidth,
    ...(sidebarExpanded === undefined ? {} : { expanded: sidebarExpanded }),
    ...(sidebarCollapsedWidth === undefined ? {} : { collapsedWidth: sidebarCollapsedWidth }),
    children: sidebar,
  });
  const semantics = shellSemantics(sourceSemantics, label);

  if (mode === "wide" || narrowMode === "stack") {
    return Stack({
      ...rest,
      style: shellStyle(rest.style, mode === "wide" ? "row" : "column"),
      children: [navigation, content],
      direction: mode === "wide" ? "row" : "column",
      id,
      label,
      semantics,
    });
  }

  const drawerIsOpen = drawerController?.snapshot.open ?? drawerOpen;
  const drawer = Drawer({
    id: suffixedId(id, "drawer"),
    label: sidebarLabel,
    description: `${sidebarLabel} navigation`,
    open: drawerIsOpen,
    closeCommandId: drawerCloseCommandId,
    panelWidth: drawerWidth,
    controller: drawerController,
    children: Sidebar({
      label: sidebarLabel,
      width: drawerWidth,
      children: sidebar,
    }),
    ...(drawerBindings === undefined ? {} : { bindings: drawerBindings }),
  });
  const toggle = Button({
    id: suffixedId(id, "drawer-toggle"),
    label: drawerLabel,
    commandId: drawerCommandId,
    semantics: { role: "button", state: { expanded: drawerIsOpen } },
    children: Text({ text: drawerLabel }),
  });
  return Stack({
    ...rest,
    style: shellStyle(rest.style, "column"),
    children: [toggle, content, drawer],
    direction: "column",
    id,
    label,
    semantics,
  });
};
