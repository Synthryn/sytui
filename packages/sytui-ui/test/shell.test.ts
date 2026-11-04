import {
  childAt,
  dispatchPair,
  nodeForRole,
  projectUi,
  renderNative,
  requireRender,
  type NativeRendered,
} from "./helpers.ts";
import { describe, expect, it } from "vitest";
import { createComponentTestRenderer, type ComponentTestSource } from "@sytui/testing";
import { defineTheme } from "@sytui/core";
import type { UIElement } from "@sytui/jsx";

import {
  List,
  Button,
  AppShell,
  Drawer,
  Navbar,
  Panel,
  ResponsiveShell,
  Sidebar,
  Stack,
  StatusBar,
  Table,
  Text,
  UI_THEME_PRESETS,
  responsiveMode,
  boundedColumns,
  createActionRegistry,
} from "../src/index.ts";
import {
  boundedRows,
  boundedShellViewport,
  coalesceShellViewport,
  compactShell,
  resolveShellRowBudget,
} from "../src/catalogue/shell-policy.ts";

const DRAWER_ACTIVITY = [
  { id: "event-1", label: "12:04  gateway checks passed" },
  { id: "event-2", label: "11:52  queue depth normalized" },
  { id: "event-3", label: "11:37  database backup complete" },
  { id: "event-4", label: "11:10  worker latency elevated" },
  { id: "event-5", label: "10:48  deployment completed" },
  { id: "event-6", label: "10:22  cache warmed" },
] as const;

const DRAWER_THEME = defineTheme({
  ...UI_THEME_PRESETS.dark,
  id: "appshell-drawer-budget",
  tokens: {
    ...UI_THEME_PRESETS.dark.tokens,
    "dashboard-light-surface": UI_THEME_PRESETS.light.tokens.surface,
    "dashboard-light-text": UI_THEME_PRESETS.light.tokens.text,
    "dashboard-light-border": UI_THEME_PRESETS.light.tokens.border,
  },
});

function drawerDashboard(open: boolean): UIElement {
  const surface =
    "col gap-1 p-1 bg-dashboard-light-surface fg-dashboard-light-text border-dashboard-light-border";
  const table = Table({
    label: "service inventory",
    columns: [
      { id: "service", label: "Service" },
      { id: "health", label: "Health" },
      { id: "latency", label: "Latency" },
    ],
    rows: [{ id: "workers", cells: ["Workers", "attention", "860 ms"] }],
    viewportColumns: 20,
    viewportRows: 10,
    maxVisibleItems: 6,
    navigation: false,
  });
  return AppShell({
    columns: "auto",
    rows: "auto",
    className: "bg-canvas fg-dashboard-light-text",
    navbar: Text({ text: "Ops synced #2" }),
    sidebarLabel: "sections",
    sidebarWidth: 16,
    sidebarOpen: open,
    sidebarToggleCommandId: "navigation.toggle",
    sidebarCloseCommandId: "navigation.close",
    sidebar: Stack({
      children: [
        Button({ commandId: "section.overview", label: "overview", children: "Overview" }),
        Button({ commandId: "section.services", label: "services", children: "Services" }),
      ],
    }),
    statusBar: StatusBar({
      items: [{ id: "health", label: "health", value: "monitoring" }],
    }),
    children: Stack({
      direction: "column",
      gap: 1,
      children: [
        Stack({
          direction: "column",
          gap: 1,
          children: [
            Panel({
              className: surface,
              label: "overview",
              children: [
                Text({ text: "Service health" }),
                Text({ text: "1 services shown" }),
                Button({
                  commandId: "underlay.activate",
                  label: "background action",
                  children: "Run",
                  style: { layout: { width: { kind: "percent", basisPoints: 10_000 } } },
                }),
                table,
              ],
            }),
            Panel({
              className: surface,
              label: "activity",
              children: [
                Text({ text: "Selected: 10:48  deployment completed" }),
                List({
                  label: "activity feed",
                  items: DRAWER_ACTIVITY,
                  selectedId: "event-5",
                  maxVisibleItems: 3,
                  navigation: false,
                }),
                Stack({
                  direction: "row",
                  gap: 1,
                  children: [
                    Button({
                      commandId: "activity.newer",
                      label: "newer event",
                      children: "Newer",
                    }),
                    Button({
                      commandId: "activity.older",
                      label: "older event",
                      children: "Older",
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      ],
    }),
  });
}

function drawerDashboardSource(): Readonly<{
  readonly activations: string[];
  readonly getOpen: () => boolean;
  readonly setOpen: (open: boolean) => void;
  readonly source: ComponentTestSource<boolean>;
}> {
  let open = false;
  const activations: string[] = [];
  const listeners = new Set<() => void>();
  const source: ComponentTestSource<boolean> = {
    dispose: () => undefined,
    getSnapshot: () => open,
    render: drawerDashboard,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    activations,
    getOpen: () => open,
    setOpen: (nextOpen) => {
      open = nextOpen;
      for (const listener of listeners) listener();
    },
    source,
  };
}

function required<Value>(value: Value | undefined, message: string): Value {
  if (value === undefined) throw new Error(message);
  return value;
}

function placementFor(rendered: NativeRendered, name: string) {
  const node = required(
    rendered.scene.nodes.find((candidate) => candidate.semantics?.name === name),
    `missing ${name} landmark`,
  );
  return required(
    rendered.result.layout.placements.find((candidate) => candidate.id === node.id),
    `missing ${name} placement`,
  );
}

function isContentNode(node: {
  readonly semantics: { readonly role: string; readonly name?: string } | null;
}): boolean {
  return (
    node.semantics?.role === "region" &&
    (node.semantics.name === "application content" || node.semantics.name === "main content")
  );
}

function isDrawerNavigation(node: {
  readonly semantics: { readonly role: string; readonly name?: string } | null;
}): boolean {
  return node.semantics?.role === "list" && node.semantics.name === "sidebar";
}

function nodeWithKeyboardRoute(
  scene: ReturnType<typeof projectUi>,
  commandId: string,
  key: string,
) {
  return scene.nodes.find((node) =>
    node.bindings.some(
      (binding) =>
        binding.commandId === commandId &&
        binding.keyboardRoutes.some((route) => route.keys.includes(key)),
    ),
  );
}

function nodeWithPointerRoute(
  scene: ReturnType<typeof projectUi>,
  commandId: string,
  gesture: "activate" | "context",
  button: "primary" | "secondary",
) {
  return scene.nodes.find((node) =>
    node.bindings.some(
      (binding) =>
        binding.commandId === commandId &&
        binding.pointerRoutes.some((route) => route.gesture === gesture && route.button === button),
    ),
  );
}

const EXPECTED_SHELL_RELATIONSHIP_COUNT: Readonly<Record<20 | 40 | 80 | 120, number>> = {
  20: 2,
  40: 6,
  80: 6,
  120: 6,
};

function expectedShellRelationshipCount(columns: number): number {
  if (columns !== 20 && columns !== 40 && columns !== 80 && columns !== 120) {
    throw new Error(`unexpected shell width ${String(columns)}`);
  }
  return EXPECTED_SHELL_RELATIONSHIP_COUNT[columns];
}

describe("@sytui/ui responsive shell", () => {
  it("keeps auto width bounded until the renderer supplies its viewport", () => {
    expect(boundedColumns("auto")).toBe(80);
    expect(boundedColumns(undefined)).toBe(80);
  });

  it("bounds row-aware compact policy and coalesces repeated resize dimensions", () => {
    expect(boundedRows(0)).toBe(1);
    expect(boundedRows(Number.POSITIVE_INFINITY)).toBe(1);
    expect(boundedRows(40_000)).toBe(32_768);
    expect(boundedShellViewport(20, 2)).toEqual({ columns: 20, rows: 2 });
    expect(compactShell(20, 2)).toBe(true);
    expect(compactShell(40, 2)).toBe(false);
    expect(compactShell(20, 7)).toBe(false);

    const first = coalesceShellViewport(undefined, { columns: 20, rows: 2 });
    expect(coalesceShellViewport(first, { columns: 20, rows: 2 })).toBe(first);
    expect(coalesceShellViewport(first, { columns: 120, rows: 40 })).toEqual({
      columns: 120,
      rows: 40,
    });
    expect(resolveShellRowBudget(2, { commandBar: true, navbar: true, status: true })).toEqual({
      viewport: 2,
      commandBar: 1,
      navbar: 0,
      body: 1,
      legend: 0,
      status: 0,
    });
  });

  it("exports composable shell primitives with semantic roles", () => {
    const shell = Stack({
      children: [
        Navbar({ children: Text({ text: "SyTUI" }) }),
        Sidebar({ children: Text({ text: "Files" }) }),
        Panel({ label: "content", children: Text({ text: "Ready" }) }),
      ],
    });

    expect(shell.kind).toBe("view");
    expect(shell.children).toHaveLength(3);
    expect(shell.children[0]?.props).toMatchObject({ semantics: { role: "application" } });
    expect(shell.children[1]?.props).toMatchObject({ semantics: { role: "list" } });
    expect(shell.children[2]?.props).toMatchObject({ semantics: { role: "region" } });
  });

  it("keeps a soft command bar reachable before the body at a short narrow height", () => {
    const shell = AppShell({
      id: "compact-app",
      columns: 20,
      rows: 2,
      softCommandBar: [
        Button({ label: "run", commandId: "task.run", children: Text({ text: "run" }) }),
        Button({ label: "stop", commandId: "task.stop", children: Text({ text: "stop" }) }),
      ],
      sidebar: Text({ text: "files" }),
      children: Button({
        label: "open",
        commandId: "content.open",
        children: Text({ text: "open" }),
      }),
    });
    const rendered = requireRender(
      renderNative(shell, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
      }),
    );
    const toolbar = required(
      rendered.scene.nodes.find((node) => node.semantics?.role === "toolbar"),
      "missing soft command bar",
    );
    const run = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "run"),
      "missing run command",
    );
    expect(
      rendered.result.layout.placements.find((candidate) => candidate.id === toolbar.id)?.visible,
    ).toBe(true);
    expect(
      rendered.result.layout.placements.find((candidate) => candidate.id === run.id)?.visible,
    ).toBe(true);
    const content = required(rendered.scene.nodes.find(isContentNode), "missing main content");
    expect(
      rendered.result.layout.placements.find((candidate) => candidate.id === content.id)?.visible,
    ).toBe(true);
    const runBinding = required(
      run.bindings.find((binding) => binding.commandId === "task.run"),
      "missing run binding",
    );
    expect(runBinding.keyboardRoutes).toEqual([{ keys: ["Enter"] }, { keys: [" "] }]);
    expect(runBinding.pointerRoutes).toEqual([{ gesture: "activate", button: "primary" }]);
  });

  it.each([80, 120])(
    "fills the live %i-column viewport with visible shell landmarks",
    (columns) => {
      const rendered = requireRender(
        renderNative(
          AppShell({
            id: `wide-app-${columns}`,
            columns: "auto",
            rows: "auto",
            softCommandBar: Text({ text: "run" }),
            navbar: Text({ text: "workspace" }),
            sidebar: Text({ text: "files" }),
            children: Text({ text: "content" }),
          }),
          {
            sessionGeneration: 1n,
            revision: 1n,
            baseRevision: null,
            viewport: { columns, rows: 12 },
          },
        ),
      );
      const root = required(
        rendered.scene.nodes.find((node) => node.semantics?.name === "application"),
        "missing application landmark",
      );
      expect(root.semantics?.role).toBe("application");
      const rootPlacement = required(
        rendered.result.layout.placements.find((placement) => placement.id === root.id),
        "missing application placement",
      );

      expect(rootPlacement.rect.width).toBe(columns);
      for (const [role, name] of [
        ["application", "navigation"],
        ["list", "sidebar"],
        ["toolbar", "commands"],
        ["region", "main content"],
      ] as const) {
        const landmark = required(
          rendered.scene.nodes.find((node) => node.semantics?.name === name),
          `missing ${name} landmark`,
        );
        expect(landmark.semantics?.role).toBe(role);
        expect(
          rendered.result.layout.placements.find((placement) => placement.id === landmark.id)
            ?.visible,
        ).toBe(true);
      }
    },
  );

  it.each([20, 80, 120])(
    "fills the live %i-column viewport with the shell body and bottom chrome",
    (columns) => {
      const rows = 72;
      const rendered = requireRender(
        renderNative(
          AppShell({
            id: `filled-shell-${columns}`,
            className: "h-full",
            columns: "auto",
            rows: "auto",
            navbar: Text({ text: "workspace" }),
            sidebar: Text({ text: "files" }),
            legend: Text({ text: "shortcuts" }),
            statusBar: Text({ text: "ready" }),
            children: Text({ text: "content" }),
          }),
          {
            sessionGeneration: 1n,
            revision: 1n,
            baseRevision: null,
            viewport: { columns, rows },
          },
        ),
      );
      const root = placementFor(rendered, "application");
      const navbar = placementFor(rendered, "navigation");
      const content = placementFor(rendered, "main content");
      const legend = placementFor(rendered, "shortcuts");
      const status = placementFor(rendered, "status");

      expect(root.rect.height).toBe(rows);
      expect(navbar.rect.y).toBe(0);
      expect(content.rect.y).toBeGreaterThanOrEqual(navbar.rect.y + navbar.rect.height);
      expect(content.rect.height).toBeGreaterThan(1);
      expect(content.rect.y + content.rect.height).toBe(legend.rect.y);
      expect(legend.rect.y + legend.rect.height).toBe(status.rect.y);
      expect(status.rect.y + status.rect.height).toBe(rows);
    },
  );

  it("fills a shell without a sidebar while preserving an explicit height", () => {
    const rows = 12;
    const rendered = requireRender(
      renderNative(
        AppShell({
          id: "explicit-height-shell",
          columns: "auto",
          rows,
          style: { layout: { height: { kind: "cells", value: rows } } },
          navbar: Text({ text: "workspace" }),
          legend: Text({ text: "shortcuts" }),
          statusBar: Text({ text: "ready" }),
          children: Text({ text: "content" }),
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 80, rows: 72 },
        },
      ),
    );
    const root = placementFor(rendered, "application");
    const navbar = placementFor(rendered, "navigation");
    const content = placementFor(rendered, "main content");
    const legend = placementFor(rendered, "shortcuts");
    const status = placementFor(rendered, "status");

    expect(root.rect.height).toBe(rows);
    expect(navbar.rect.y).toBe(0);
    expect(content.rect.y).toBeGreaterThanOrEqual(navbar.rect.y + navbar.rect.height);
    expect(content.rect.height).toBeGreaterThan(1);
    expect(content.rect.y + content.rect.height).toBe(legend.rect.y);
    expect(legend.rect.y + legend.rect.height).toBe(status.rect.y);
    expect(status.rect.y + status.rect.height).toBe(rows);
  });

  it("preserves an explicit AppShell root width", () => {
    const rendered = requireRender(
      renderNative(
        AppShell({
          id: "fixed-width-app",
          columns: "auto",
          rows: "auto",
          style: { layout: { width: { kind: "cells", value: 48 } } },
          children: Text({ text: "content" }),
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 80, rows: 12 },
        },
      ),
    );
    const root = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "application"),
      "missing application landmark",
    );
    const placement = required(
      rendered.result.layout.placements.find((candidate) => candidate.id === root.id),
      "missing application placement",
    );

    expect(root.style.layout.width).toEqual({ kind: "cells", value: 48 });
    expect(placement.rect.width).toBe(48);
  });

  it("keeps the open narrow sidebar inside a 20-column viewport", () => {
    const rendered = requireRender(
      renderNative(
        AppShell({
          id: "narrow-app",
          columns: "auto",
          rows: "auto",
          sidebarOpen: true,
          sidebar: Text({ text: "files" }),
          children: Text({ text: "content" }),
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 8 },
        },
      ),
    );
    const sidebar = required(
      rendered.scene.nodes.find((node) => node.semantics?.role === "list"),
      "missing narrow sidebar",
    );
    expect(sidebar.semantics?.name).toBe("sidebar");
    const placement = required(
      rendered.result.layout.placements.find((candidate) => candidate.id === sidebar.id),
      "missing narrow sidebar placement",
    );

    expect(placement).toMatchObject({ visible: true, rect: { x: 0, width: 15 } });
  });

  it("opens a 20-column drawer after resize without exceeding compositor budget", async () => {
    const dashboard = drawerDashboardSource();
    let underlayActivations = 0;
    const renderer = createComponentTestRenderer(dashboard.source, {
      theme: DRAWER_THEME,
      viewport: { columns: 80, rows: 24 },
      actions: {
        "navigation.toggle": () => dashboard.setOpen(true),
        "navigation.close": () => dashboard.setOpen(false),
        "section.overview": () => {
          dashboard.activations.push("overview");
        },
        "section.services": () => {
          dashboard.activations.push("services");
        },
        "underlay.activate": () => {
          underlayActivations += 1;
        },
      },
    });

    try {
      expect(renderer.frame).toMatchObject({ columns: 80, rows: 24 });
      expect(renderer.screen.getByRole("list", { name: "sections" })).toBeDefined();
      expect(renderer.screen.queryByRole("menu", { name: "sections" })).toBeNull();
      await expect(renderer.user.resize({ columns: 20, rows: 16 })).resolves.toMatchObject({
        ok: true,
      });
      expect(renderer.frame).toMatchObject({ columns: 20, rows: 16 });
      const backgroundAction = renderer.screen.getByRole("button", { name: "background action" });
      const actionPlacement = required(
        renderer.output.rendered.layout.placements.find(
          (placement) => placement.id === backgroundAction.nodeId,
        ),
        "missing underlying action placement",
      );
      const backdropTarget = {
        column: actionPlacement.rect.x + actionPlacement.rect.width - 1,
        row: actionPlacement.rect.y + Math.floor(actionPlacement.rect.height / 2),
      };
      expect(backdropTarget.column).toBeGreaterThanOrEqual(15);
      expect(backdropTarget.row).toBeLessThan(16);
      const openSections = renderer.screen.getByRole("button", { name: "open sections" });
      const openSectionsId = openSections.nodeId;
      await expect(renderer.user.clickTarget(openSections)).resolves.toMatchObject({ ok: true });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(dashboard.getOpen()).toBe(true);
      expect(renderer.screen.getByRole("menu", { name: "sections" })).toBeDefined();
      const overview = renderer.screen.getByRole("button", { name: "overview" });
      const services = renderer.screen.getByRole("button", { name: "services" });
      expect(renderer.output.interaction.focusScopes.at(-1)).toMatchObject({ modal: true });
      const sidebar = renderer.screen.getByRole("list", { name: "sections" });
      const sidebarPlacement = required(
        renderer.output.rendered.layout.placements.find(
          (placement) => placement.id === sidebar.nodeId,
        ),
        "missing drawer navigation placement",
      );
      expect(sidebarPlacement).toMatchObject({
        visible: true,
        rect: { x: 0, width: 15 },
      });
      expect(sidebarPlacement.rect.y).toBeGreaterThanOrEqual(0);
      expect(sidebarPlacement.rect.y + sidebarPlacement.rect.height).toBeLessThanOrEqual(
        renderer.frame.rows,
      );
      expect(renderer.output.native.applied).toMatchObject({
        columns: 20,
        rows: 16,
        nativeFrame: { columns: 20, rows: 16 },
      });

      await expect(renderer.user.clickTarget(overview)).resolves.toMatchObject({ ok: true });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(dashboard.activations).toEqual(["overview"]);
      expect(renderer.screen.queryFocused()).toBe(overview.nodeId);
      expect(renderer.accessibility.focusedNodeId).toBe(overview.nodeId);
      await expect(renderer.user.keyboard("Enter")).resolves.toMatchObject({ ok: true });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(dashboard.activations).toEqual(["overview", "overview"]);
      await expect(renderer.user.clickTarget(services)).resolves.toMatchObject({ ok: true });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(renderer.screen.queryFocused()).toBe(services.nodeId);
      expect(renderer.accessibility.focusedNodeId).toBe(services.nodeId);
      await expect(renderer.user.keyboard("Enter")).resolves.toMatchObject({ ok: true });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(dashboard.activations).toEqual(["overview", "overview", "services", "services"]);

      await expect(renderer.user.keyboard("Escape")).resolves.toMatchObject({ ok: true });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(dashboard.getOpen()).toBe(false);
      expect(renderer.screen.queryFocused()).toBe(openSectionsId);
      expect(renderer.accessibility.focusedNodeId).toBe(openSectionsId);
      await expect(
        renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "open sections" })),
      ).resolves.toMatchObject({ ok: true });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      await expect(
        renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "overview" })),
      ).resolves.toMatchObject({ ok: true });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      await expect(
        renderer.user.clickTarget(renderer.screen.getByRole("button", { name: "services" })),
      ).resolves.toMatchObject({ ok: true });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(dashboard.activations).toEqual([
        "overview",
        "overview",
        "services",
        "services",
        "overview",
        "services",
      ]);
      await expect(
        renderer.user.click(backdropTarget.column, backdropTarget.row),
      ).resolves.toMatchObject({ ok: true });
      await expect(renderer.user.idle()).resolves.toMatchObject({ ok: true });
      expect(dashboard.getOpen()).toBe(false);
      expect(underlayActivations).toBe(0);
      expect(renderer.screen.queryByRole("menu", { name: "sections" })).toBeNull();
      expect(renderer.screen.queryFocused()).toBe(openSectionsId);
      expect(renderer.accessibility.focusedNodeId).toBe(openSectionsId);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });

  it("admits only budgeted chrome at compact heights", () => {
    const noActionAtOneRow = AppShell({
      id: "one-row-shell",
      columns: 20,
      rows: 1,
      navbar: Text({ text: "workspace" }),
      legend: Text({ text: "shortcuts" }),
      statusBar: Text({ text: "ready" }),
      children: Text({ text: "content" }),
    });
    expect(noActionAtOneRow.children).toHaveLength(1);
    expect(noActionAtOneRow.props).toMatchObject({
      semantics: {
        relationships: ["one-row-shell:content"],
      },
    });

    const allChromeAtTwoRows = AppShell({
      id: "two-row-shell",
      columns: 20,
      rows: 2,
      softCommandBar: Text({ text: "commands" }),
      navbar: Text({ text: "workspace" }),
      legend: Text({ text: "shortcuts" }),
      statusBar: Text({ text: "ready" }),
      sidebar: Text({ text: "files" }),
      children: Text({ text: "content" }),
    });
    expect(allChromeAtTwoRows.props).toMatchObject({
      semantics: {
        relationships: ["two-row-shell:soft-command-bar", "two-row-shell:content"],
      },
    });
    expect(
      requireRender(
        renderNative(allChromeAtTwoRows, {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 2 },
        }),
      ).scene.nodes.length,
    ).toBeGreaterThan(0);
  });

  it.each([
    { rows: 1, relationships: ["compact-1:content"] },
    { rows: 2, relationships: ["compact-2:soft-command-bar", "compact-2:content"] },
  ])("keeps the body visible with all optional chrome at 20x$rows", ({ rows, relationships }) => {
    const shell = AppShell({
      id: `compact-${rows}`,
      columns: 20,
      rows,
      softCommandBar: Text({ text: "commands" }),
      navbar: Text({ text: "workspace" }),
      legend: Text({ text: "shortcuts" }),
      statusBar: Text({ text: "ready" }),
      sidebar: Text({ text: "files" }),
      children: Text({ text: "content" }),
    });
    const rendered = requireRender(
      renderNative(shell, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows },
      }),
    );
    const content = required(rendered.scene.nodes.find(isContentNode), "missing main content");
    expect(
      rendered.result.layout.placements.find((candidate) => candidate.id === content.id)?.visible,
    ).toBe(true);
    const semantics = shell.props.semantics;
    expect(semantics).toMatchObject({ relationships });
    expect(rendered.scene.nodes.some((node) => node.semantics?.name === "navigation")).toBe(false);
    expect(rendered.scene.nodes.some((node) => node.semantics?.name === "shortcuts")).toBe(false);
    expect(rendered.scene.nodes.some((node) => node.semantics?.name === "status")).toBe(false);
    expect(rendered.scene.nodes.some((node) => node.semantics?.name === "open sidebar")).toBe(
      false,
    );
  });

  it.each([20, 40, 80, 120])(
    "keeps compact shell relationships real and bounded at %i columns",
    (columns) => {
      const id = "o".repeat(128);
      const shell = AppShell({
        id,
        columns,
        rows: 2,
        softCommandBar: Text({ text: "commands" }),
        navbar: Text({ text: "workspace" }),
        legend: Text({ text: "shortcuts" }),
        statusBar: Text({ text: "ready" }),
        sidebar: Text({ text: "files" }),
        children: Text({ text: "content" }),
      });
      const rendered = requireRender(
        renderNative(shell, {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 2 },
        }),
      );
      const application = required(
        rendered.scene.nodes.find((node) => node.semantics?.role === "application"),
        "missing application landmark",
      );
      const nodeIds = new Set(rendered.scene.nodes.map((node) => node.id));
      const relationships = required(application.semantics?.relationships, "missing relationships");

      expect(rendered.scene.nodes.find((node) => node.id.length > 128)).toBeUndefined();
      expect(relationships.find((relationship) => !nodeIds.has(relationship))).toBeUndefined();
      expect(relationships.length).toBe(expectedShellRelationshipCount(columns));
    },
  );

  it("applies one narrow policy to stack and drawer shell layouts", async () => {
    expect(responsiveMode(20)).toBe("narrow");
    expect(responsiveMode(39)).toBe("narrow");
    expect(responsiveMode(40)).toBe("wide");
    expect(responsiveMode(80)).toBe("wide");
    expect(responsiveMode(Number.NaN)).toBe("narrow");

    const sidebar = List({
      id: "navigation-list",
      label: "navigation",
      items: [{ id: "home", label: "home", commandId: "navigation.home" }],
    });
    const stacked = ResponsiveShell({
      id: "stacked-shell",
      columns: 20,
      narrowMode: "stack",
      sidebar,
      children: Text({ text: "main content" }),
    });
    expect(stacked.props).toMatchObject({
      style: { layout: { direction: "column" } },
      semantics: { role: "application", name: "application" },
    });
    expect(childAt(stacked, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 20 } } },
    });

    const open = ResponsiveShell({
      id: "drawer-shell",
      columns: 20,
      sidebar,
      drawerOpen: true,
      children: Text({ text: "main content" }),
    });
    const toggle = childAt(open, 0);
    const drawer = childAt(open, 2);
    expect(
      Drawer({ open: true, label: "quick menu", children: Text({ text: "menu" }) }),
    ).toMatchObject({ kind: "overlay", props: { semantics: { role: "menu" } } });
    expect(
      Drawer({
        open: true,
        dismissible: false,
        label: "persistent menu",
        children: Text({ text: "menu" }),
      }).props,
    ).not.toHaveProperty("bindings");
    expect(toggle.props).toMatchObject({
      semantics: { role: "button", name: "open sidebar" },
      bindings: [
        {
          commandId: "shell.drawer.toggle",
          keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });

    expect(toggle.props).toMatchObject({ semantics: { state: { expanded: true } } });
    expect(drawer).toMatchObject({
      kind: "overlay",
      props: {
        semantics: { role: "menu", name: "sidebar" },
        bindings: [
          {
            commandId: "shell.drawer.close",
            keyboardRoutes: [{ keys: ["Escape"] }],
            pointerRoutes: [],
          },
        ],
      },
    });

    const scene = projectUi(open);
    const registry = createActionRegistry();
    const calls: string[] = [];
    for (const commandId of ["shell.drawer.toggle", "shell.drawer.close"]) {
      expect(
        registry.register(commandId, () => {
          calls.push(commandId);
        }),
      ).toMatchObject({ ok: true });
    }
    await dispatchPair(registry, scene, "shell.drawer.toggle", "Enter", "activate", "primary");
    const closeKeyboard = required(
      nodeWithKeyboardRoute(scene, "shell.drawer.close", "Escape"),
      "missing drawer keyboard close route",
    );
    const closePointer = required(
      nodeWithPointerRoute(scene, "shell.drawer.close", "context", "secondary"),
      "missing drawer pointer close route",
    );
    await expect(
      registry.dispatch(scene, closeKeyboard.id, { kind: "keyboard", key: "Escape" }),
    ).resolves.toMatchObject({ ok: true });
    await expect(
      registry.dispatch(scene, closePointer.id, {
        kind: "pointer",
        gesture: "context",
        button: "secondary",
      }),
    ).resolves.toMatchObject({ ok: true });
    expect(calls).toEqual([
      "shell.drawer.toggle",
      "shell.drawer.toggle",
      "shell.drawer.close",
      "shell.drawer.close",
    ]);

    const rendered = requireRender(
      renderNative(open, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 8 },
      }),
    );
    const toggleNode = nodeForRole(rendered.scene, "button");
    const menuNode = nodeForRole(rendered.scene, "menu");
    expect(rendered.interaction.focusOrder).toContain(BigInt(toggleNode.id));
    expect(rendered.interaction.focusOrder).toContain(BigInt(menuNode.id));
    expect(
      rendered.interaction.hitRegions.some((region) => region.targetId === BigInt(toggleNode.id)),
    ).toBe(true);
    expect(
      rendered.interaction.hitRegions.some((region) => region.targetId === BigInt(menuNode.id)),
    ).toBe(true);
  });

  it("keeps the wide shell as a fixed sidebar and flexible content row", () => {
    const shell = ResponsiveShell({
      id: "wide-shell",
      columns: 80,
      sidebarWidth: 18,
      sidebar: Text({ text: "navigation" }),
      children: Text({ text: "content" }),
    });

    expect(shell.props).toMatchObject({ style: { layout: { direction: "row" } } });
    expect(childAt(shell, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 18 } } },
    });
    expect(childAt(shell, 1).props).toMatchObject({
      style: { layout: { width: { kind: "fraction", weight: 1 } } },
    });
    expect(shell.children).toHaveLength(2);
  });

  it.each([40, 80, 120])("keeps content visible at %i columns", (columns) => {
    const rendered = requireRender(
      renderNative(
        ResponsiveShell({
          id: `wide-${columns}`,
          columns,
          sidebar: Text({ text: "navigation" }),
          children: Text({ text: "content" }),
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        },
      ),
    );
    const content = required(
      rendered.scene.nodes.find(isContentNode),
      `missing content node at ${columns} columns`,
    );
    const placement = required(
      rendered.result.layout.placements.find((candidate) => candidate.id === content.id),
      `missing content placement at ${columns} columns`,
    );
    expect(placement.visible).toBe(true);
    expect(placement.rect).toMatchObject({ x: 24, width: columns - 24 });
  });

  it("keeps a narrow stacked shell usable at twenty columns", () => {
    const rendered = requireRender(
      renderNative(
        ResponsiveShell({
          id: "narrow-stack",
          columns: 20,
          narrowMode: "stack",
          sidebar: Text({ text: "navigation" }),
          children: Text({ text: "content" }),
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 8 },
        },
      ),
    );
    const navigation = required(
      rendered.scene.nodes.find((node) => node.semantics?.name === "sidebar"),
      "missing narrow navigation",
    );
    const content = required(rendered.scene.nodes.find(isContentNode), "missing narrow content");
    const navigationPlacement = required(
      rendered.result.layout.placements.find((candidate) => candidate.id === navigation.id),
      "missing narrow navigation placement",
    );
    const contentPlacement = required(
      rendered.result.layout.placements.find((candidate) => candidate.id === content.id),
      "missing narrow content placement",
    );
    expect(navigationPlacement).toMatchObject({ visible: true, rect: { x: 0, width: 20 } });
    expect(contentPlacement.visible).toBe(true);
  });

  it("fits an open drawer and its navigation panel inside twenty columns", () => {
    const rendered = requireRender(
      renderNative(
        ResponsiveShell({
          id: "narrow-drawer",
          columns: 20,
          drawerOpen: true,
          sidebar: Text({ text: "navigation" }),
          children: Text({ text: "content" }),
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 8 },
        },
      ),
    );
    const drawerNavigation = required(
      rendered.scene.nodes.find(isDrawerNavigation),
      "missing drawer navigation",
    );
    const placement = required(
      rendered.result.layout.placements.find((candidate) => candidate.id === drawerNavigation.id),
      "missing drawer navigation placement",
    );
    expect(placement).toMatchObject({ visible: true, rect: { x: 0, width: 15 } });
    expect(placement.rect.width).toBeLessThanOrEqual(20);
  });

  it("lets a focus model expand the sidebar without changing shell semantics", () => {
    const collapsed = ResponsiveShell({
      columns: 80,
      sidebarExpanded: false,
      sidebar: Text({ text: "navigation" }),
      children: Text({ text: "content" }),
    });
    const expanded = ResponsiveShell({
      columns: 80,
      sidebarExpanded: true,
      sidebar: Text({ text: "navigation" }),
      children: Text({ text: "content" }),
    });
    expect(childAt(collapsed, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 3 } } },
      semantics: { state: { expanded: false } },
    });
    expect(childAt(expanded, 0).props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 24 } } },
      semantics: { state: { expanded: true } },
    });
  });
});
