import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import type { UIElement } from "@sytui/jsx";
import {
  CATALOGUE,
  DocumentEditorController,
  GridCell,
  GridItem,
  TextInputController,
  Text,
  getCatalogueContract,
} from "../src/index.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const SPEC = resolve(ROOT, "spec/sytui/component-catalogue.json");
const INVENTORY = resolve(import.meta.dirname, "fixtures/component-part-inventory.json");

/**
 * Live props for the components whose catalogue example props are descriptive
 * strings (controllers, sources, callbacks) rather than renderable values.
 */
const LIVE_PROPS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = Object.freeze({
  Input: { id: "q", value: "draft" },
  Dialog: {
    open: true,
    title: "Title",
    description: "Description",
    children: Text({ text: "body" }),
    closeLabel: "close",
  },
  Composer: {
    controller: new TextInputController({ value: "hi" }),
    label: "message",
    submitCommandId: "message.send",
  },
  DocumentEditor: { controller: new DocumentEditorController("document") },
  Tabs: {
    items: [
      { id: "a", label: "A", panel: Text({ text: "pa" }) },
      { id: "b", label: "B" },
    ],
    activeId: "a",
  },
  Menu: { items: [{ id: "a", label: "alpha" }], selectedId: "a" },
  RadioGroup: { items: [{ id: "a", label: "alpha" }], selectedId: "a", label: "choices" },
  Drawer: { open: true, children: Text({ text: "body" }) },
  Sheet: { open: true, children: Text({ text: "body" }) },
  Popover: { open: true, children: Text({ text: "body" }) },
  Toast: { message: "saved", open: true },
  ToastStack: { items: [{ id: "a", message: "saved" }] },
  StatusBar: { items: [{ id: "a", label: "mode", value: "ok" }] },
  Tree: { items: [{ id: "a", label: "src", children: [{ id: "b", label: "main" }] }] },
  Table: {
    columns: [{ id: "n", label: "Name" }],
    rows: [{ id: "r", cells: { n: "alpha" } }],
  },
  Select: { label: "pick", open: true, items: [{ id: "a", label: "alpha" }], clearable: true },
  Combobox: { open: true, items: [{ id: "a", label: "alpha" }], query: "a" },
  CommandPalette: { open: true, items: [{ id: "a", label: "Run" }], query: "" },
  Markdown: { source: "# Title\n\n> quote\n\n- item\n\n`code` and **bold**\n\n```\nx\n```\n---" },
  VirtualizedList: {
    source: { count: 1, getKey: () => "one", getItem: () => "one" },
    viewport: { columns: 20, rows: 4 },
    renderItem: (value: string) => Text({ text: value }),
  },
});

const MARKER = Object.freeze({ className: "overline", style: { paint: { emphasis: ["italic"] } } });

/** Nodes of `element` that carry the probe marker, as `kind[:role]` labels. */
function markerCarriers(element: UIElement, found: string[] = []): readonly string[] {
  const { className, style, semantics } = element.props;
  const classes = typeof className === "string" ? className.split(" ") : [];
  if (classes.includes("overline") || JSON.stringify(style ?? null).includes('"italic"')) {
    const role = /"role":"([^"]+)"/u.exec(JSON.stringify(semantics ?? null))?.[1];
    found.push(role === undefined ? element.kind : `${element.kind}:${role}`);
  }
  for (const child of element.children) markerCarriers(child, found);
  return found;
}

type PartDisposition = string;

/** One component's parts: the node a probe styled, or why none was observed. */
function inventoryRow(
  entry: (typeof CATALOGUE)[number],
): Readonly<Record<string, PartDisposition>> {
  const acceptsPartStyles = entry.props.includes("partStyles");
  const props = LIVE_PROPS[entry.name] ?? entry.examples[0]?.props ?? {};
  const row: Record<string, PartDisposition> = {};
  for (const part of entry.contract.parts) {
    if (!acceptsPartStyles) {
      row[part] = "metadata-only";
      continue;
    }
    const element = entry.component({ ...props, partStyles: { [part]: MARKER } });
    const carriers = [...new Set(markerCarriers(element))];
    row[part] = carriers.length === 0 ? "unproven-in-example-state" : carriers.join(",");
  }
  return row;
}

/** `SYTUI_INVENTORY_WRITE=1` rewrites the frozen inventory after an intended change. */
function refreshInventory(rows: unknown): void {
  if (process.env.SYTUI_INVENTORY_WRITE === "1") {
    writeFileSync(INVENTORY, `${JSON.stringify(rows, null, 2)}\n`);
  }
}

describe("component contract inventory", () => {
  const manifest: unknown = JSON.parse(readFileSync(SPEC, "utf8"));

  it("reconciles every canonical row with the exported catalogue and its render aliases", () => {
    expect(manifest).toMatchObject({
      components: CATALOGUE.map((entry) => ({
        name: entry.name,
        aliases: entry.aliases,
        parts: entry.contract.parts,
      })),
    });
    expect(CATALOGUE).toHaveLength(102);
    expect(
      Object.fromEntries(
        CATALOGUE.filter((entry) => entry.aliases.length > 0).map((entry) => [
          entry.name,
          entry.aliases,
        ]),
      ),
    ).toEqual({ DocumentEditor: ["DocumentEditorView"], LogViewer: ["LogView"] });
  });

  it("keeps the grid descriptor names outside the catalogue rows", () => {
    const names = new Set(CATALOGUE.flatMap((entry) => [entry.name, ...entry.aliases]));
    expect(names.has("GridItem")).toBe(false);
    expect(names.has("GridCell")).toBe(false);
    expect(GridCell).toBe(GridItem);
    expect(GridItem({ row: 1, column: 1 })).toMatchObject({ row: 1, column: 1 });
  });

  it("names the first-party default recipe of exactly the components that declare one", () => {
    const named = Object.fromEntries(
      CATALOGUE.filter((entry) => entry.contract.defaultRecipe !== null).map(
        (entry) => [entry.name, entry.contract.defaultRecipe] as const,
      ),
    );
    expect(named).toEqual({
      Button: "ui-button",
      Checkbox: "ui-checkbox",
      EmptyState: "ui-status-empty",
      FailureState: "ui-status-failure",
      Input: "ui-input",
      List: "ui-menu",
      LoadingState: "ui-status-loading",
      Menu: "ui-menu",
      Progress: "ui-status",
      Radio: "ui-radio",
      SecretInput: "ui-input",
      Slider: "ui-status",
      Switch: "ui-switch",
      Table: "ui-table",
      Tabs: "ui-surface",
    });
    for (const entry of CATALOGUE) {
      expect(getCatalogueContract(entry.name)?.recipePrecedence, entry.name).toEqual([
        "defaultRecipe",
        "className",
        "style",
        "partStyles",
      ]);
    }
  });

  it("maps every declared part to a styled node or an explicit non-node disposition", () => {
    const rows = Object.fromEntries(CATALOGUE.map((entry) => [entry.name, inventoryRow(entry)]));
    refreshInventory(rows);
    const frozen: unknown = JSON.parse(readFileSync(INVENTORY, "utf8"));
    expect(rows).toEqual(frozen);
    const dispositions = Object.values(rows).flatMap((row) => Object.values(row));
    expect(dispositions).toHaveLength(322);
  });
});
