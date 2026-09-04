import { CommandRegistry } from "@sytui/core";
import { describe, expect, it } from "vitest";

import {
  createKeymapKeyHints,
  filterKeymapItems,
  formatKeyHint,
  Keymap,
  type KeymapInspection,
} from "../src/keymap.ts";
import { projectUi } from "./helpers.ts";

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
