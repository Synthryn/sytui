import { createAppSource, type SytuiAppSource } from "sytui";
import {
  AppShell,
  Button,
  Panel,
  Stack,
  StatusBar,
  Table,
  Text,
  UI_THEME_PRESETS,
} from "@sytui/ui";

export const APP_FRAME_OCCLUSION_VIEWPORT = Object.freeze({ columns: 20, rows: 16 });
export const APP_FRAME_OCCLUSION_SENTINEL = "SYTUI_SENTINEL";
export const APP_FRAME_OCCLUSION_THEME = UI_THEME_PRESETS.dark;

export interface AppFrameOcclusionState {
  readonly drawerOpen: boolean;
}

export function createAppFrameOcclusionSource(): SytuiAppSource<AppFrameOcclusionState> {
  return createAppSource({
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
        columns: APP_FRAME_OCCLUSION_VIEWPORT.columns,
        rows: APP_FRAME_OCCLUSION_VIEWPORT.rows,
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
              children: [Text({ text: "Service health" }), Text({ text: "1 services shown" }), table],
            }),
          ],
        }),
      });
    },
  });
}
