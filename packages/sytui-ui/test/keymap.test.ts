import { CommandRegistry } from "@sytui/core";
import { describe, expect, it } from "vitest";

import {
  createKeymapKeyHints,
  filterKeymapItems,
  formatKeyHint,
  Keymap,
  keymapItemsFromInspection,
  MAX_KEYMAP_CONFLICTS,
  MAX_KEYMAP_KEYWORDS,
  MAX_KEYMAP_TEXT_LENGTH,
  type KeymapItem,
  type KeymapInspection,
} from "../src/keymap.ts";
import { childAt, projectUi, semanticRole } from "./helpers.ts";

const context = {
  focusedNodeId: null,
  modalScopeId: null,
  selectedNodeIds: [],
  inputRoute: "keyboard" as const,
  focusScopeId: "editor",
};

function inspectionForContext(focusScopeId = context.focusScopeId): KeymapInspection {
  const registry = new CommandRegistry();
  expect(
    registry.register({
      id: "editor.palette",
      title: "Open editor palette",
      source: "focused-component",
      layer: "Editor",
      focusScopeId: "editor",
      keyboardRoutes: [{ keys: [{ key: "k", modifiers: ["control"] }, { key: "p" }] }],
    }),
  ).toMatchObject({ ok: true });
  expect(
    registry.register({
      id: "app.help",
      title: "Show help",
      source: "application",
      layer: "Application",
      keyboardRoutes: [{ keys: [{ key: "?" }] }],
    }),
  ).toMatchObject({ ok: true });
  expect(
    registry.register({
      id: "app.help-shadow",
      title: "Shadow help",
      source: "library",
      layer: "Application",
      keyboardRoutes: [{ keys: [{ key: "?" }] }],
    }),
  ).toMatchObject({ ok: true });
  return registry.inspect({ ...context, focusScopeId });
}

describe("@sytui/ui Keymap", () => {
  it("keeps canonical command identity while formatting classic and enhanced hints", () => {
    const route = {
      display: "Ctrl+K P",
      sequence: [
        { key: "k", modifiers: ["control"] as const },
        { key: "p", modifiers: [] as const },
      ],
      multiStroke: true,
    };

    expect(formatKeyHint(route, "enhanced")).toBe("Ctrl+K P");
    expect(formatKeyHint(route, "classic")).toBe("^K P");
    expect(createKeymapKeyHints([route], "classic")).toEqual([
      { display: "^K P", protocol: "classic", multiStroke: true, available: true },
    ]);
  });

  it("searches labels, command IDs, groups, keys, and conflict metadata", () => {
    const items = [
      {
        id: "save",
        commandId: "document.save",
        label: "Save document",
        group: "File",
        keys: ["Ctrl+S"],
        conflicts: ["Ctrl+S is shadowed"],
      },
      { id: "quit", label: "Quit", group: "Application", keys: ["Ctrl+Q"] },
    ] as const;

    expect(filterKeymapItems(items, "document.save").map((item) => item.id)).toEqual(["save"]);
    expect(filterKeymapItems(items, "file ctrl+s").map((item) => item.id)).toEqual(["save"]);
    expect(filterKeymapItems(items, "shadowed").map((item) => item.id)).toEqual(["save"]);
  });

  it("projects active routes, chords, categories, and conflict summaries as passive rows", () => {
    const keymap = Keymap({
      id: "help",
      columns: 80,
      inspection: inspectionForContext(),
    });
    const scene = projectUi(keymap);
    const rows = scene.nodes.filter((node) => node.semantics?.role === "listitem");

    expect(rows.map((node) => node.semantics?.name)).toEqual([
      "Show help",
      "Shadow help",
      "Open editor palette",
    ]);
    expect(
      rows.find((node) => node.semantics?.name === "Open editor palette")?.semantics,
    ).toMatchObject({
      value: "Ctrl+K P · active in current context",
      state: { selected: true, disabled: false },
    });
    expect(
      rows.find((node) => node.semantics?.name === "Shadow help")?.semantics?.description,
    ).toContain("claimed by app.help");
    expect(rows.every((node) => node.bindings.length === 0)).toBe(true);
  });

  it("keeps the help region and its grouped rows in a dedicated list hierarchy", () => {
    const keymap = Keymap({ columns: 80, inspection: inspectionForContext() });
    const list = keymap.children[1];

    expect(keymap.props.semantics).toMatchObject({ role: "region", name: "keymap help" });
    expect(list?.props.semantics).toMatchObject({ role: "list", name: "keymap help shortcuts" });
    expect(list?.children.every((child) => child.props.semantics?.role === "region")).toBe(true);
    expect(
      projectUi(keymap).nodes.filter((node) => node.semantics?.role === "listitem"),
    ).toHaveLength(3);
  });

  it("searches all semantic metadata and marks context-unavailable rows explicitly", () => {
    const keymap = Keymap({
      columns: 80,
      query: "palette",
      inspection: inspectionForContext("other"),
    });
    const scene = projectUi(keymap);
    const rows = scene.nodes.filter((node) => node.semantics?.role === "listitem");

    expect(rows).toHaveLength(1);
    expect(rows[0]?.semantics).toMatchObject({
      name: "Open editor palette",
      value: "Ctrl+K P · unavailable in current context",
      state: { disabled: true, selected: false },
    });

    const activeOnly = Keymap({
      columns: 80,
      activeOnly: true,
      inspection: inspectionForContext("other"),
    });
    expect(
      projectUi(activeOnly).nodes.filter((node) => node.semantics?.role === "listitem"),
    ).toHaveLength(2);
  });

  it("marks per-command conflict overflow without dropping the command row", () => {
    const route = {
      signature: "x",
      display: "X",
      sequence: [{ key: "x", modifiers: [] as const }],
      multiStroke: false,
    };
    const inspection: KeymapInspection = {
      revision: 1,
      truncated: false,
      legend: [
        {
          commandId: "save",
          label: "Save",
          source: "application",
          layer: "File",
          targetId: undefined,
          disabled: false,
          active: true,
          routes: [route],
        },
      ],
      diagnostics: Array.from({ length: MAX_KEYMAP_CONFLICTS + 3 }, (_, index) => ({
        input: "keyboard" as const,
        signature: `x-${String(index)}`,
        winner: "save",
        loser: `other-${String(index)}`,
        winnerSource: "application" as const,
        loserSource: "library" as const,
        kind: "exact" as const,
      })),
    };

    const items = keymapItemsFromInspection(inspection, "enhanced");
    expect(items).toHaveLength(1);
    expect(items[0]?.conflicts).toHaveLength(MAX_KEYMAP_CONFLICTS + 1);
    const conflicts = items[0]?.conflicts;
    expect(conflicts?.[conflicts.length - 1]).toBe("conflicts omitted");
    expect(
      projectUi(Keymap({ columns: 80, inspection })).nodes.some(
        (node) => node.semantics?.name === "Save",
      ),
    ).toBe(true);
  });

  it("bounds hostile caller metadata before filtering, joining, and semantics", () => {
    const hostile: KeymapItem = {
      id: "hostile",
      label: "Hostile",
      keys: ["Ctrl+H"],
      context: "context ".repeat(2_000),
      keywords: Array.from({ length: MAX_KEYMAP_KEYWORDS + 20 }, (_, index) => `keyword-${index}`),
      conflicts: Array.from(
        { length: MAX_KEYMAP_CONFLICTS + 20 },
        (_, index) => `conflict-${index}`,
      ),
    };
    const keymap = Keymap({ columns: 20, items: [hostile], query: "conflict" });
    const row = projectUi(keymap).nodes.find((node) => node.semantics?.name === "Hostile");

    expect(row?.semantics?.description?.length).toBeLessThanOrEqual(MAX_KEYMAP_TEXT_LENGTH);
    expect(filterKeymapItems([hostile], "conflict")).toHaveLength(1);
    expect(keymap.children.every((child) => child.props.semantics?.role !== "listitem")).toBe(true);
  });

  it("exposes semantic empty and truncation statuses", () => {
    const keymap = Keymap({
      columns: 80,
      inspection: { legend: [], truncated: true },
    });
    const list = childAt(keymap, 1);
    expect(list.children.map(semanticRole)).toEqual(["status", "status"]);
    expect(list.children[0]?.props.semantics).toMatchObject({
      name: "keymap help status",
      value: "no shortcuts",
    });
    expect(list.children[1]?.props.semantics).toMatchObject({
      value: "some shortcuts omitted",
    });
  });

  it("reports globally bounded conflict input without hiding displayed commands", () => {
    const keymap = Keymap({
      columns: 80,
      inspection: {
        legend: [
          {
            commandId: "save",
            label: "Save",
            source: "application",
            layer: "File",
            targetId: undefined,
            disabled: false,
            routes: [
              {
                signature: "s",
                display: "S",
                sequence: [{ key: "s", modifiers: [] }],
                multiStroke: false,
              },
            ],
          },
        ],
        truncated: false,
        diagnostics: Array.from({ length: 513 }, (_, index) => ({
          input: "keyboard" as const,
          signature: `s-${String(index)}`,
          winner: "save",
          loser: `other-${String(index)}`,
          winnerSource: "application" as const,
          loserSource: "library" as const,
        })),
      },
    });
    const list = childAt(keymap, 1);

    expect(projectUi(keymap).nodes.some((node) => node.semantics?.name === "Save")).toBe(true);
    expect(list.children.at(-1)?.props.semantics).toMatchObject({
      role: "status",
      value: "some shortcuts omitted",
    });
  });

  it.each([1, 20, 40, 80])("stays cell-safe at %i columns", (columns) => {
    const keymap = Keymap({
      columns,
      inspection: inspectionForContext(),
      showGroups: false,
      items: [{ id: "extra", label: "A very long static row", keys: ["Ctrl+X"] }],
    });
    const scene = projectUi(keymap);

    expect(keymap.props.style).toMatchObject({
      layout: { direction: "column", overflow: "clip" },
    });
    expect(scene.nodes.some((node) => node.semantics?.name === "Open editor palette")).toBe(true);
  });
});
