import { childAt, renderNative, requireRender } from "./helpers.ts";
import { describe, expect, it } from "vitest";

import {
  Editor,
  List,
  Navbar,
  Panel,
  ScrollArea,
  Sidebar,
  Table,
  Tabs,
  TabsController,
  Stack,
  Text,
  UI_THEME_GLYPHS,
} from "../src/index.ts";
import { DEFAULT_THEME, FocusManager, type StyleTheme } from "@sytui/core";
import { type UIElement } from "@sytui/jsx";
import type { SceneSnapshot } from "@sytui/spec";

function tableRowAt(element: UIElement, index: number): UIElement {
  return childAt(childAt(element, 1), index * 2 + 1);
}

describe("@sytui/ui data widgets", () => {
  it("composes typed tabs with focus, hit, and narrow-safe tracks", () => {
    const tabs = Tabs({
      id: "workspace-tabs",
      activeId: "logs",
      items: [
        { id: "overview", label: "Overview", panel: Text({ text: "Summary" }) },
        { id: "logs", label: "Logs", panel: Text({ text: "Recent output" }) },
        { id: "disabled", label: "Disabled", disabled: true },
      ],
    });
    const tabList = childAt(tabs, 0);
    const panel = childAt(tabs, 1);
    const activeTab = childAt(tabList, 1);

    expect(tabs.props).toMatchObject({ semantics: { role: "region" } });
    expect(tabList.props).toMatchObject({
      semantics: { role: "tablist", value: "Logs" },
      style: { layout: { direction: "row", overflow: "scroll" } },
    });
    expect(activeTab.props).toMatchObject({
      semantics: { role: "tab", state: { selected: true, disabled: false } },
      style: {
        layout: {
          direction: "row",
          width: { kind: "fraction", weight: 1 },
          overflow: "clip",
        },
        interaction: { focusable: true, disabled: false },
      },
      bindings: [
        {
          commandId: "tabs.select",
          keyboardRoutes: [
            { keys: ["Enter"] },
            { keys: [" "] },
            { keys: ["ArrowLeft"] },
            { keys: ["ArrowRight"] },
            { keys: ["Home"] },
            { keys: ["End"] },
          ],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });
    expect(panel.props).toMatchObject({ semantics: { role: "tabpanel", name: "Logs" } });
  });

  it("keeps unlabelled tab relationships scoped and collision-free", () => {
    const firstProps = {
      activeId: "logs",
      items: [
        { id: "overview", label: "Overview" },
        { id: "logs", label: "Logs" },
      ],
    };
    const first = Tabs(firstProps);
    const stable = Tabs(firstProps);
    const second = Tabs({ ...firstProps, items: [...firstProps.items] });

    const firstTabList = childAt(first, 0);
    const secondTabList = childAt(second, 0);
    const firstRelationships = semanticRelationships(first);
    const stableRelationships = semanticRelationships(stable);
    const secondRelationships = semanticRelationships(second);

    expect(firstRelationships.every((relationship) => relationship.length > 0)).toBe(true);
    expect(firstRelationships).toEqual(stableRelationships);
    expect(firstRelationships).not.toEqual(secondRelationships);
    expect(
      semanticRelationships(firstTabList).every((relationship) => relationship.length > 0),
    ).toBe(true);
    expect(semanticRelationships(firstTabList)).not.toEqual(semanticRelationships(secondTabList));
    expect(requireString(firstTabList.props.id)).not.toBe(requireString(secondTabList.props.id));

    const rendered = requireRender(
      renderNative(Stack({ children: [first, second] }), {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 12 },
      }),
    );
    const nodeIds = rendered.scene.nodes.map((node) => node.id);
    expect(new Set(nodeIds).size).toBe(nodeIds.length);
    expect(rendered.cellFrame.columns).toBe(20);
    expect(relationshipsResolve(rendered.scene)).toBe(true);
  });

  it("makes the active panel keyboard reachable while preserving disabled focus behavior", () => {
    const rendered = requireRender(
      renderNative(
        Tabs({
          activeId: "logs",
          items: [
            { id: "overview", label: "Overview" },
            { id: "logs", label: "Logs" },
          ],
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 8 },
        },
      ),
    );
    const panel = requireRoleNode(rendered.scene, "tabpanel");
    expect(panel.style.interaction).toMatchObject({ disabled: false, focusable: true });
    expect(panel.semantics?.state.disabled).toBe(false);
    expect(rendered.interaction.focusOrder).toContain(BigInt(panel.id));

    const focus = new FocusManager();
    expect(focus.replaceScopes(rendered.interaction.focusScopes)).toMatchObject({ ok: true });
    const activeTab = requireFocusableRoleNode(rendered.scene, "tab");
    expect(focus.focus(BigInt(activeTab.id))).toMatchObject({ ok: true });
    expect(focus.move("next")).toMatchObject({ ok: true, value: BigInt(panel.id) });

    const disabled = requireRender(
      renderNative(
        Tabs({
          style: { interaction: { disabled: true } },
          activeId: "logs",
          items: [
            { id: "overview", label: "Overview" },
            { id: "logs", label: "Logs" },
          ],
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 8 },
        },
      ),
    );
    const disabledPanel = requireRoleNode(disabled.scene, "tabpanel");
    expect(disabledPanel.style.interaction).toMatchObject({ disabled: true, focusable: false });
    expect(disabledPanel.semantics?.state.disabled).toBe(true);
    expect(disabled.interaction.focusOrder).toEqual([]);
  });

  it("uses compact tab text without changing semantic labels", () => {
    const tabs = Tabs({
      activeId: "overview",
      items: [
        {
          id: "overview",
          label: "Overview",
          displayLabel: "Ovw",
          panel: Text({ text: "Summary" }),
        },
      ],
    });
    const tab = childAt(childAt(tabs, 0), 0);
    const tabText = childAt(tab, 1);

    expect(tab.props).toMatchObject({
      label: "Overview",
      semantics: { role: "tab", name: "Overview" },
    });
    expect(tabText.props).toMatchObject({
      text: "Ovw",
    });

    const renderAt = (columns: number): string => {
      const rendered = requireRender(
        renderNative(tabs, {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        }),
      );
      return rendered.cellFrame.spans.map((span) => span.text).join("");
    };
    expect(renderAt(80)).toContain("Ovw");
    expect(renderAt(20)).toContain("Ovw");
    const narrow = requireRender(
      renderNative(tabs, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 8 },
      }),
    );
    expect(narrow.cellFrame.columns).toBe(20);
    expect(narrow.scene.nodes.some((node) => node.semantics?.role === "tablist")).toBe(true);
  });

  it.each([1, 2, 8, 20])("keeps the active tab visible at %i columns", (columns) => {
    const rendered = requireRender(
      renderNative(
        Tabs({
          activeId: "logs",
          items: [
            { id: "overview", label: "Overview" },
            { id: "logs", label: "Logs" },
          ],
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        },
      ),
    );
    const activeTab = rendered.scene.nodes.find(isSelectedTab);
    expect(activeTab).toBeDefined();
    expect(
      rendered.result.layout.placements.find((placement) => placement.id === activeTab?.id)
        ?.visible,
    ).toBe(true);
  });

  it("keeps a late tab visible inside a narrower clipped container", () => {
    const tabs = Tabs({
      columns: 10,
      activeId: "late",
      items: [
        { id: "first", label: "first" },
        { id: "middle", label: "middle" },
        { id: "late", label: "late" },
      ],
    });
    const rendered = requireRender(
      renderNative(
        Stack({
          style: {
            layout: {
              width: { kind: "cells", value: 10 },
              height: { kind: "cells", value: 4 },
              overflow: "clip",
            },
          },
          children: tabs,
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 80, rows: 20 },
        },
      ),
    );
    const activeTab = rendered.scene.nodes.find(isSelectedTab);
    expect(activeTab).toBeDefined();
    expect(
      rendered.result.layout.placements.find((placement) => placement.id === activeTab?.id)
        ?.visible,
    ).toBe(true);
  });

  it("reconciles an invalid or disabled active tab to the first enabled tab", () => {
    const controller = new TabsController({
      items: [
        { id: "disabled", label: "Disabled" },
        { id: "enabled", label: "Enabled" },
      ],
    });
    const controllerTabs = Tabs({
      controller,
      activeId: "missing",
      items: [
        { id: "disabled", label: "Disabled", disabled: true, panel: Text({ text: "bad" }) },
        { id: "enabled", label: "Enabled", panel: Text({ text: "good" }) },
      ],
    });
    const tabList = childAt(controllerTabs, 0);
    const enabledTab = childAt(tabList, 1);

    expect(childAt(tabList, 0).props).toMatchObject({
      semantics: { state: { selected: false, disabled: true } },
    });
    expect(enabledTab.props).toMatchObject({
      semantics: { state: { selected: true, disabled: false } },
    });
    expect(childAt(controllerTabs, 1).props).toMatchObject({
      semantics: { role: "tabpanel", name: "Enabled", value: "Enabled" },
    });
  });

  it("links the active tab and panel with bounded identities", () => {
    const tabs = Tabs({
      id: "workspace-tabs-".repeat(8),
      activeId: "logs",
      items: [
        { id: "overview", label: "Overview", panel: Text({ text: "Summary" }) },
        { id: "logs", label: "Logs", panel: Text({ text: "Recent output" }) },
      ],
    });
    const tabList = childAt(tabs, 0);
    const activeTab = childAt(tabList, 1);
    const panel = childAt(tabs, 1);
    const tabListId = requireString(tabList.props.id);
    const panelId = requireString(panel.props.id);
    const activeTabId = requireString(activeTab.props.id);

    expect(tabListId.length).toBeLessThanOrEqual(128);
    expect(panelId.length).toBeLessThanOrEqual(128);
    expect(activeTabId.length).toBeLessThanOrEqual(128);
    expect(semanticRelationships(tabs)).toEqual([tabListId, panelId]);
    expect(semanticRelationships(tabList)).toContain(activeTabId);
    expect(semanticRelationships(activeTab)).toEqual([panelId]);
    expect(semanticRelationships(panel)).toEqual([activeTabId]);

    expect(
      renderNative(tabs, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 8 },
      }).ok,
    ).toBe(true);
  });

  it("makes list items and table rows selectable action surfaces", () => {
    const list = List({
      label: "files",
      selectedId: "b",
      items: [
        { id: "a", label: "README", description: "project notes" },
        { id: "b", label: "PLAN", disabled: false },
      ],
    });
    const selectedItem = childAt(list, 1);

    const table = Table({
      label: "jobs",
      columns: [
        { id: "name", label: "Name" },
        { id: "state", label: "State" },
      ],
      selectedId: "job-2",
      rows: [
        { id: "job-1", cells: ["build", "queued"] },
        { id: "job-2", cells: ["test", "running"] },
      ],
    });
    const header = childAt(table, 0);
    const selectedRow = tableRowAt(table, 1);

    expect(selectedItem.props).toMatchObject({
      semantics: { role: "listitem", state: { selected: true, disabled: false } },
      style: {
        layout: { direction: "column", overflow: "clip" },
        interaction: { focusable: true },
      },
    });
    expect(selectedItem.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "list.select",
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]),
    );
    expect(table.props).toMatchObject({ semantics: { role: "grid" } });
    expect(header.children[0]?.props).toMatchObject({
      style: { layout: { width: { kind: "fraction", weight: 1 }, overflow: "clip" } },
    });
    expect(selectedRow.props).toMatchObject({
      semantics: { role: "row", state: { selected: true } },
      style: { layout: { direction: "row", overflow: "clip" }, interaction: { focusable: true } },
    });
    expect(selectedRow.props.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ commandId: "table.select" })]),
    );
  });

  it("carries semantic glyph names instead of terminal characters", () => {
    const tabs = Tabs({
      activeId: "active",
      items: [
        { id: "inactive", label: "Inactive" },
        { id: "active", label: "Active" },
      ],
    });
    const list = List({
      selectedId: "selected",
      items: [
        { id: "unselected", label: "Unselected" },
        { id: "selected", label: "Selected" },
      ],
    });
    const table = Table({
      selectedId: "selected-row",
      columns: [{ id: "name", label: "Name" }],
      rows: [
        { id: "unselected-row", cells: ["first"] },
        { id: "selected-row", cells: ["second"] },
      ],
    });
    const surfaces = [
      Navbar({ children: Text({ text: "navigation" }) }),
      Sidebar({ children: Text({ text: "sidebar" }) }),
      Panel({ children: Text({ text: "panel" }) }),
      ScrollArea({ children: Text({ text: "content" }) }),
      tabs,
      list,
      table,
    ];
    const borderRun = Text({ text: UI_THEME_GLYPHS.border.unicode, glyph: "border" });

    expect(borderRun.props).toMatchObject({
      text: UI_THEME_GLYPHS.border.unicode,
      glyph: "border",
    });
    expect(childAt(childAt(tabs, 0), 1).children[0]?.props.glyph).toBe("selection");
    expect(childAt(list, 1).children[0]?.children[0]?.props.glyph).toBe("selection");
    expect(tableRowAt(table, 1).children[0]?.children[0]?.props.glyph).toBe("selection");
    expect(childAt(childAt(tabs, 0), 0).children[0]?.props).not.toHaveProperty("glyph");
    expect(childAt(list, 0).children[0]?.props).not.toHaveProperty("glyph");
    expect(tableRowAt(table, 0).children[0]?.props).not.toHaveProperty("glyph");

    const serialized = JSON.stringify([...surfaces, borderRun]);
    expect(serialized).toContain('"glyph":"border"');
    expect(serialized).toContain('"glyph":"selection"');
  });

  it("renders selected markers while preserving labels in both terminal profiles", () => {
    const list = List({
      selectedId: "selected",
      items: [
        { id: "unselected", label: "Unselected" },
        { id: "selected", label: "Selected" },
      ],
    });
    const table = Table({
      selectedId: "selected-row",
      columns: [{ id: "name", label: "Name" }],
      rows: [
        { id: "unselected-row", cells: ["first"] },
        { id: "selected-row", cells: ["second"] },
      ],
    });
    const tabs = Tabs({
      activeId: "selected-tab",
      items: [
        { id: "unselected-tab", label: "Unselected" },
        { id: "selected-tab", label: "Selected" },
      ],
    });

    const unicode = renderWidgets([tabs, list, table], false);
    const ascii = renderWidgets([tabs, list, table], true);

    expect(unicode).toContain("▸");
    expect(ascii).toContain(">");
    expect(ascii).not.toContain("▸");
    expect(unicode).toContain("Unselected");
    expect(ascii).toContain("Unselected");
    expect(unicode).toContain("second");
    expect(ascii).toContain("second");
  });

  it("resolves selected markers from a custom theme in both terminal profiles", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      glyphs: {
        ...DEFAULT_THEME.glyphs,
        selection: { ascii: "=", unicode: "◆" },
      },
      id: "custom-ui-selection-theme",
    };
    const list = List({
      selectedId: "selected",
      items: [
        { id: "unselected", label: "Unselected" },
        { id: "selected", label: "Selected" },
      ],
    });
    const table = Table({
      selectedId: "selected-row",
      columns: [{ id: "name", label: "Name" }],
      rows: [
        { id: "unselected-row", cells: ["first"] },
        { id: "selected-row", cells: ["second"] },
      ],
    });
    const tabs = Tabs({
      activeId: "selected-tab",
      items: [
        { id: "unselected-tab", label: "Unselected" },
        { id: "selected-tab", label: "Selected" },
      ],
    });

    const widgets = [tabs, list, table];
    const unicode = renderWidgets(widgets, false, theme);
    const ascii = renderWidgets(widgets, true, theme);

    expect(unicode).toContain("◆");
    expect(unicode).not.toContain("▸");
    expect(ascii).toContain("=");
    expect(ascii).not.toContain("▸");
  });

  it("renders table and editor surfaces at a narrow viewport without overflow failure", () => {
    const rendered = requireRender(
      renderNative(
        Stack({
          children: [
            Table({
              columns: [
                { id: "name", label: "Name" },
                { id: "state", label: "State" },
              ],
              rows: [{ id: "job", cells: ["long-name", "running"] }],
            }),
            Editor({ value: "draft", height: 3 }),
          ],
        }),
        {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns: 20, rows: 8 },
        },
      ),
    );
    expect(rendered.cellFrame).toMatchObject({ columns: 20, rows: 8 });
    expect(rendered.cellFrame.cells).toHaveLength(160);
  });
});

function requireString(value: unknown): string {
  if (typeof value !== "string") throw new Error("expected a string identity");
  return value;
}

function semanticRelationships(element: UIElement): readonly string[] {
  const source = element.props.semantics;
  if (!isRecord(source)) throw new Error("expected semantic metadata");
  const relationships = source.relationships;
  if (!Array.isArray(relationships)) throw new Error("expected semantic relationships");
  return relationships.filter((value): value is string => typeof value === "string");
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSelectedTab(node: SceneSnapshot["nodes"][number]): boolean {
  return node.semantics?.role === "tab" && node.semantics.state.selected;
}

function requireRoleNode(scene: SceneSnapshot, role: string): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.semantics?.role === role);
  if (node === undefined) throw new Error(`missing semantic ${role}`);
  return node;
}

function requireFocusableRoleNode(
  scene: SceneSnapshot,
  role: string,
): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find(
    (candidate) => candidate.semantics?.role === role && candidate.style.interaction.focusable,
  );
  if (node === undefined) throw new Error(`missing focusable semantic ${role}`);
  return node;
}

function relationshipsResolve(scene: SceneSnapshot): boolean {
  const nodeIds = new Set(scene.nodes.map((node) => node.id));
  return scene.nodes.every((node) =>
    (node.semantics?.relationships ?? []).every((relationship) => nodeIds.has(relationship)),
  );
}

function renderWidgets(
  widgets: readonly ReturnType<typeof List>[],
  ascii: boolean,
  theme?: StyleTheme,
): string {
  const rendered = renderNative(Stack({ children: widgets }), {
    styleEnvironment: { ascii, noColor: true },
    ...(theme === undefined ? {} : { theme }),
    viewport: { columns: 80, rows: 24 },
  });
  return rendered.value.result.frame.spans.map((span) => span.text).join("");
}
