// Page 12: AppShell with Navbar, Sidebar, StatusBar, KeyboardLegend.
import { AppShell, Navbar, Sidebar, StatusBar, Text, List } from "sytui/ui";

export const shellPage = {
  title: "12 AppShell, Navbar, Sidebar, StatusBar",
  render: () => [
    AppShell({
      columns: 100,
      rows: 30,
      style: {
        layout: { width: { kind: "cells", value: 100 }, height: { kind: "cells", value: 30 } },
      },
      navbar: Navbar({
        label: "Top bar",
        columns: 100,
        children: [
          Text({ text: "SyTUI Console", weight: "bold" }),
          Text({ text: "  v0.1", tone: "muted" }),
        ],
      }),
      sidebar: Sidebar({
        label: "Navigation",
        width: 22,
        children: [
          List({
            items: [
              { id: "home", label: "Home" },
              { id: "builds", label: "Builds" },
              { id: "deploys", label: "Deploys" },
              { id: "settings", label: "Settings" },
            ],
            selectedId: "builds",
          }),
        ],
      }),
      sidebarWidth: 22,
      children: [
        Text({ text: "Builds", weight: "bold" }),
        Text({ text: "Main content area", tone: "muted" }),
      ],
      statusBar: StatusBar({
        label: "Status",
        children: [Text({ text: "ready · 3 jobs · main" })],
      }),
    }),
  ],
};
