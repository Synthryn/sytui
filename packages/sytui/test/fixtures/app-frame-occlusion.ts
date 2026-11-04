import { createNativeStateSource, type NativeStateSource } from "../pty-native-source.ts";
import { Text as NativeText, View, type UIElement } from "@sytui/jsx";
import {
  AppShell,
  Button,
  Panel,
  Popover,
  Stack,
  StatusBar,
  Table,
  Text,
  UI_THEME_PRESETS,
} from "@sytui/ui";

export const APP_FRAME_OCCLUSION_VIEWPORT = Object.freeze({ columns: 20, rows: 16 });
export const APP_FRAME_OCCLUSION_INITIAL_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
export const APP_FRAME_OCCLUSION_SENTINEL = "SYTUI_SENTINEL";
export const APP_FRAME_OCCLUSION_THEME = UI_THEME_PRESETS.dark;

export interface AppFrameOcclusionState {
  readonly drawerOpen: boolean;
}

export function createAppFrameOcclusionSource(): NativeStateSource<AppFrameOcclusionState> {
  return createNativeStateSource({
    initialState: { drawerOpen: false },
    render: (state) => {
      const table = Table({
        label: "service inventory",
        columns: [{ id: "service", label: APP_FRAME_OCCLUSION_SENTINEL }],
        rows: [],
        emptyLabel: "no services",
        viewportColumns: APP_FRAME_OCCLUSION_VIEWPORT.columns,
        viewportRows: 10,
        maxVisibleItems: 6,
        navigation: false,
      });
      return AppShell({
        columns: "auto",
        rows: "auto",
        label: "operations dashboard",
        className: "bg-canvas fg-text",
        navbar: Stack({
          direction: "row",
          gap: 1,
          children: [
            Text({ text: "Ops" }),
            Button({ commandId: "refresh", label: "refresh dashboard", children: "Refresh" }),
          ],
        }),
        sidebarLabel: "sections",
        sidebarWidth: 16,
        sidebarOpen: state.drawerOpen,
        sidebarToggleCommandId: "navigation.toggle",
        sidebarCloseCommandId: "navigation.close",
        sidebar: Stack({
          direction: "column",
          gap: 1,
          children: [
            Button({ commandId: "overview", label: "overview", children: "Overview" }),
            Button({ commandId: "services", label: "services", children: "Services" }),
          ],
        }),
        statusBar: StatusBar({
          items: [{ id: "health", label: "health", value: "monitoring", tone: "success" }],
        }),
        children: Stack({
          direction: "column",
          gap: 1,
          children: [
            Panel({
              className: "col gap-1 p-1 bg-surface fg-text border-border",
              label: "service overview",
              children: [
                Text({ text: "Service health" }),
                Text({ text: "1 services shown" }),
                table,
              ],
            }),
          ],
        }),
      });
    },
  });
}

export function createConditionalBackgroundSource(
  utility: string,
): NativeStateSource<{ readonly open: boolean }> {
  return createNativeStateSource({
    initialState: { open: false },
    render: (state) => createConditionalBackgroundRoot(state.open, utility),
  });
}

export function createConditionalBackgroundRoot(open: boolean, utility: string): UIElement {
  return View({
    style: {
      layout: {
        height: { kind: "cells", value: APP_FRAME_OCCLUSION_VIEWPORT.rows },
        width: { kind: "cells", value: APP_FRAME_OCCLUSION_VIEWPORT.columns },
      },
      paint: { background: "surface" },
    },
    children: [
      NativeText({
        text: APP_FRAME_OCCLUSION_SENTINEL,
        style: {
          layout: {
            height: { kind: "cells", value: 1 },
            width: { kind: "cells", value: APP_FRAME_OCCLUSION_VIEWPORT.columns },
          },
        },
      }),
      Popover({
        columns: APP_FRAME_OCCLUSION_VIEWPORT.columns,
        open,
        transparent: true,
        placementColumn: 0,
        placementRow: 0,
        ...(open ? { className: `bold mono:${utility}` } : {}),
        style: {
          layout: {
            height: { kind: "cells", value: 1 },
            width: { kind: "cells", value: APP_FRAME_OCCLUSION_SENTINEL.length },
          },
        },
        children: NativeText({ text: "OPEN" }),
      }),
    ],
  });
}
