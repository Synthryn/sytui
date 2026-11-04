import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import type { UIElement } from "@sytui/jsx";
import { CATALOGUE, GridCell, GridItem, getCatalogueContract } from "../src/index.ts";
import { LIVE_PROPS } from "./component-fixtures.ts";

const ROOT = resolve(import.meta.dirname, "../../..");
const SPEC = resolve(ROOT, "spec/sytui/component-catalogue.json");
const INVENTORY = resolve(import.meta.dirname, "fixtures/component-part-inventory.json");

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
    const element = entry.component({ ...props, partStyles: { [part]: MARKER } });
    const carriers = [...new Set(markerCarriers(element))];
    // A part that no probe styled is metadata-only when the component does not
    // declare `partStyles`, and an honest unknown when it does.
    const unstyled = acceptsPartStyles ? "unproven-in-example-state" : "metadata-only";
    row[part] = carriers.length === 0 ? unstyled : carriers.join(",");
  }
  return row;
}

function undeclaredPartStyles(): readonly string[] {
  return CATALOGUE.filter(
    (entry) =>
      !entry.props.includes("partStyles") &&
      Object.values(inventoryRow(entry)).some((disposition) => disposition !== "metadata-only"),
  ).map((entry) => entry.name);
}

/** `SYTUI_INVENTORY_WRITE=1` rewrites the frozen inventory after an intended change. */
function refreshInventory(rows: unknown): void {
  if (process.env.SYTUI_INVENTORY_WRITE === "1") {
    writeFileSync(INVENTORY, `${JSON.stringify(rows, null, 2)}\n`);
  }
}

const UNDECLARED_PART_STYLES: readonly string[] = [
  "Alert",
  "AppShell",
  "CenteredStage",
  "ResponsiveShell",
];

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

  it("lists the components that style parts without declaring partStyles in their metadata", () => {
    const undeclared = undeclaredPartStyles();
    // Residual metadata drift, to be removed with the next catalogue revision.
    expect(undeclared).toEqual(UNDECLARED_PART_STYLES);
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
