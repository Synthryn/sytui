import { projectUi, renderNative } from "./helpers.ts";
import { describe, expect, it } from "vitest";

import { type UIElement } from "@sytui/jsx";
import { List, Table } from "../src/index.ts";

const VIEWPORTS = [20, 40] as const;
const EXPECTED_LIVE_LAYOUT: Readonly<
  Record<
    (typeof VIEWPORTS)[number],
    { readonly header: string; readonly direction: "column" | "row"; readonly sample: string }
  >
> = {
  20: { header: "jobs records", direction: "column", sample: "name: build" },
  40: { header: "jobs columns", direction: "row", sample: "build" },
};

function tableAt(columns: number): UIElement {
  return Table({
    id: "jobs",
    label: "jobs",
    viewportColumns: columns,
    columns: [
      { id: "name", label: "name" },
      { id: "state", label: "state" },
    ],
    rows: [
      { id: "build", cells: ["build", "ready"] },
      { id: "test", cells: ["tests", "running"], selected: true },
    ],
  });
}

function renderAt(element: UIElement, columns: number, rows = 12) {
  const rendered = renderNative(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport: { columns, rows },
  });
  return rendered.value;
}

function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing table child ${index}`);
  return child;
}

function tableBodyAt(element: UIElement): UIElement {
  return childAt(element, 1);
}

function tableRowAt(element: UIElement, index: number): UIElement {
  return childAt(tableBodyAt(element), index * 2 + 1);
}

function isBodyRow(node: ReturnType<typeof projectUi>["nodes"][number]): boolean {
  return node.semantics?.role === "row" && (node.semantics.name?.startsWith("row ") ?? false);
}

function assertBounded(rendered: ReturnType<typeof renderAt>, columns: number): void {
  for (const placement of rendered.result.layout.placements) {
    const clipped = placement.clippedRect;
    expect(placement.visible).toBe(clipped !== null);
    if (clipped === null) continue;
    expect(clipped.x).toBeGreaterThanOrEqual(0);
    expect(clipped.y).toBeGreaterThanOrEqual(0);
    expect(clipped.x + clipped.width).toBeLessThanOrEqual(columns);
    expect(clipped.y + clipped.height).toBeLessThanOrEqual(12);
  }
}

function tableSemanticIdentity(scene: ReturnType<typeof projectUi>) {
  return scene.nodes
    .filter((node) =>
      ["grid", "row", "columnheader", "cell", "separator"].includes(node.semantics?.role ?? ""),
    )
    .map((node) => [node.semantics?.role, node.semantics?.name, node.id]);
}

function tableCellForRow(scene: ReturnType<typeof projectUi>, name: string, rowName: string) {
  const row = scene.nodes.find((node) => node.semantics?.name === rowName);
  if (row === undefined) throw new Error(`missing ${rowName}`);
  return scene.nodes.find(
    (node) =>
      node.semantics?.role === "cell" &&
      node.semantics.name === name &&
      node.semantics.relationships.includes(row.id),
  );
}

describe("@sytui/ui responsive table", () => {
  it("projects grid rows, cells, and column headers with accurate roles", () => {
    const table = tableAt(40);
    const header = childAt(table, 0);
    const body = tableBodyAt(table);
    const row = tableRowAt(table, 0);

    expect(table.props).toMatchObject({ semantics: { role: "grid", name: "jobs" } });
    expect(body.props).toMatchObject({
      id: "jobs:body",
      semantics: { role: "region", name: "jobs body" },
    });
    expect(header.props).toMatchObject({ semantics: { role: "row" } });
    expect(header.children[0]?.props).toMatchObject({
      semantics: { role: "columnheader", name: "name" },
    });
    expect(row.props).toMatchObject({ semantics: { role: "row", name: "row build" } });
    expect(row.children[0]?.props).toMatchObject({ semantics: { role: "cell", name: "name" } });
  });

  it("bounds descendants when the owner ID is already at the relationship limit", () => {
    const ownerId = "o".repeat(128);
    const rendered = renderAt(
      Table({
        id: ownerId,
        label: "bounded",
        columns: [{ id: "name", label: "name" }],
        rows: [{ id: "row", cells: ["value"] }],
      }),
      40,
    );
    expect(rendered.result.layout.placements.length).toBeGreaterThan(0);
    expect(rendered.scene.nodes.every((node) => node.id.length <= 128)).toBe(true);
  });

  it.each(VIEWPORTS)("keeps every table surface bounded at %i columns", (columns) => {
    const element = tableAt(columns);
    const rendered = renderAt(element, columns);

    expect(rendered.cellFrame.columns).toBe(columns);
    expect(rendered.cellFrame.rows).toBe(12);
    expect(rendered.cellFrame.cells).toHaveLength(columns * 12);
    assertBounded(rendered, columns);
  });

  it("uses labeled records at narrow widths without dropping fields", () => {
    const table = tableAt(20);
    const header = childAt(table, 0);
    const firstRow = tableRowAt(table, 0);

    expect(header.props).toMatchObject({
      label: "jobs records",
      style: { layout: { direction: "column" } },
    });
    expect(header.children).toHaveLength(2);
    expect(header.children[0]?.props).toMatchObject({
      text: "name",
      semantics: { role: "columnheader", name: "name" },
      style: { layout: { width: { kind: "fraction", weight: 1 } } },
    });
    expect(header.children[1]?.props).toMatchObject({
      text: "state",
      semantics: { role: "columnheader", name: "state" },
    });
    expect(firstRow.props).toMatchObject({
      style: { layout: { direction: "column", overflow: "clip" } },
    });
    expect(firstRow.children[0]?.props).toMatchObject({ text: "name: build" });
    expect(firstRow.children[1]?.props).toMatchObject({ text: "state: ready" });

    const rendered = renderAt(table, 20);
    const frameText = rendered.cellFrame.spans.map((span) => span.text).join("");
    expect(frameText).toContain("name: build");
    expect(frameText).toContain("state: ready");
    expect(frameText).toContain("name: tests");
    expect(frameText).toContain("state: running");
  });

  it.each(VIEWPORTS)(
    "uses the renderer viewport when the width is omitted at %i columns",
    (columns) => {
      const table = Table({
        label: "jobs",
        columns: [
          { id: "name", label: "name" },
          { id: "state", label: "state" },
        ],
        rows: [{ id: "build", cells: ["build", "ready"] }],
      });
      const rendered = renderAt(table, columns);
      const expected = EXPECTED_LIVE_LAYOUT[columns];
      const header = rendered.scene.nodes.find((node) => node.semantics?.name === expected.header);
      const row = rendered.scene.nodes.find((node) => node.semantics?.name === "row build");

      expect(header?.style.layout.direction).toBe(expected.direction);
      expect(row?.style.layout.direction).toBe(expected.direction);
      expect(rendered.cellFrame.spans.map((span) => span.text).join("")).toContain(expected.sample);

      const explicit = renderAt(
        Table({
          label: "jobs",
          viewportColumns: 80,
          columns: [
            { id: "name", label: "name" },
            { id: "state", label: "state" },
          ],
          rows: [{ id: "build", cells: ["build", "ready"] }],
        }),
        columns,
      );
      expect(
        explicit.scene.nodes.find((node) => node.semantics?.name === "jobs columns")?.style.layout
          .direction,
      ).toBe("row");
    },
  );

  it("keeps the equal-track table at the wide boundary and above", () => {
    const table = tableAt(40);
    const header = childAt(table, 0);
    const firstRow = tableRowAt(table, 0);

    expect(header.props).toMatchObject({
      label: "jobs columns",
      style: { layout: { direction: "row" } },
    });
    expect(firstRow.props).toMatchObject({
      style: { layout: { direction: "row", overflow: "clip" } },
    });
    expect(firstRow.children[0]?.props).toMatchObject({ text: "build" });
    expect(firstRow.children[1]?.props).toMatchObject({ text: "ready" });
  });

  it.each(VIEWPORTS)("keeps five-column records and actions reachable at %i columns", (columns) => {
    const table = Table({
      id: "release-table",
      label: "releases",
      viewportColumns: columns,
      columns: [
        { id: "name", label: "name" },
        { id: "status", label: "status" },
        { id: "owner", label: "owner" },
        { id: "age", label: "age" },
        { id: "action", label: "action" },
      ],
      rows: [
        {
          id: "release-1",
          cells: ["sytui", "ready", "platform", "2m", "promote"],
          selected: true,
        },
      ],
    });
    const header = childAt(table, 0);
    const row = tableRowAt(table, 0);
    const frameText = renderAt(table, columns, 20)
      .cellFrame.spans.map((span) => span.text)
      .join("");

    for (const value of [
      "name",
      "status",
      "owner",
      "age",
      "action",
      "sytui",
      "ready",
      "platform",
      "2m",
      "promote",
    ]) {
      expect(frameText, `missing ${value} at ${String(columns)} columns`).toContain(value);
    }
    expect(header.children).toHaveLength(5);
    expect(row.children).toHaveLength(5);
    expect(row.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "table.select",
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]),
    );

    const scene = projectUi(table);
    const headerNode = scene.nodes.find((node) => node.semantics?.role === "row");
    expect(headerNode).toBeDefined();
    expect(headerNode?.semantics?.relationships).toHaveLength(5);
    expect(scene.nodes.filter((node) => node.semantics?.role === "columnheader")).toHaveLength(5);
  });

  it("bounds hostile column declarations before scene admission", () => {
    const columns = Array.from({ length: 1_000 }, (_, index) => ({
      id: `field-${String(index)}`,
      label: `field ${String(index)}`,
    }));
    const table = Table({
      columns,
      rows: [{ id: "row", cells: columns.map((column) => column.id), selected: true }],
      viewportColumns: 4_096,
      maxVisibleItems: 1,
    });

    expect(table.children[0]?.children).toHaveLength(128);
    expect(tableRowAt(table, 0).children).toHaveLength(128);
    const rendered = renderAt(table, 120, 8);
    expect(rendered.scene.nodes.length).toBeLessThan(600);
    expect(
      rendered.scene.nodes.filter((node) => node.semantics?.role === "columnheader"),
    ).toHaveLength(128);
  });

  it("keeps duplicate list and row keys from creating focus collisions", () => {
    const columns = 20;
    const list = renderAt(
      List({
        selectedId: "duplicate",
        maxVisibleItems: 4,
        items: [
          { id: "duplicate", label: "first" },
          { id: "duplicate", label: "second" },
          { id: "other", label: "other" },
        ],
      }),
      columns,
    );
    const listItems = list.scene.nodes.filter((node) => node.semantics?.role === "listitem");
    expect(listItems.map((node) => node.semantics?.name)).toEqual(["first", "other"]);
    expect(listItems.filter((node) => node.style.interaction.focusable)).toHaveLength(1);

    const table = renderAt(
      Table({
        selectedId: "duplicate",
        maxVisibleItems: 4,
        viewportColumns: columns,
        columns: [{ id: "name", label: "name" }],
        rows: [
          { id: "duplicate", cells: ["first"] },
          { id: "duplicate", cells: ["second"] },
          { id: "other", cells: ["other"] },
        ],
      }),
      columns,
    );
    const tableRows = table.scene.nodes.filter(isBodyRow);
    expect(tableRows.map((node) => node.semantics?.name)).toEqual(["row duplicate", "row other"]);
    expect(tableRows.filter((node) => node.style.interaction.focusable)).toHaveLength(1);
  });

  it("keeps keyed columns, rows, cells, and separators stable across renders", () => {
    const source = {
      id: "stable-table",
      label: "stable",
      viewportColumns: 80,
      columns: [
        { id: "name", label: "name" },
        { id: "state", label: "state" },
      ],
      rows: [
        { id: "build", cells: ["build", "ready"] },
        { id: "test", cells: ["tests", "running"] },
      ],
    } as const;
    const first = projectUi(Table(source));
    const second = projectUi(Table(source));
    expect(tableSemanticIdentity(second)).toEqual(tableSemanticIdentity(first));

    const reordered = projectUi(
      Table({
        ...source,
        columns: [source.columns[1], source.columns[0]],
      }),
    );
    const firstNameCell = tableCellForRow(first, "name", "row build");
    const reorderedNameCell = tableCellForRow(reordered, "name", "row build");
    expect(firstNameCell?.id).toBe(reorderedNameCell?.id);
  });

  it("nests rows under one owned body without style-dependent separators", () => {
    const source = {
      id: "nested-table",
      label: "nested",
      viewportColumns: 80,
      columns: [{ id: "name", label: "name" }],
      rows: [
        { id: "one", cells: ["build"] },
        { id: "two", cells: ["test"] },
      ],
    } as const;
    const plain = Table(source);
    const styled = Table({ ...source, style: { paint: { foreground: "accent" } } });
    const body = tableBodyAt(plain);
    const rows = body.children.filter((_child, index) => index % 2 === 1);

    expect(plain.children.map((child) => child.props.id)).toEqual([
      "nested-table:header",
      "nested-table:body",
    ]);
    expect(body.props).toMatchObject({
      id: "nested-table:body",
      label: "nested body",
      semantics: { role: "region", name: "nested body" },
    });
    expect(rows.map((row) => row.props.id)).toEqual([
      "nested-table:table-row:key-one",
      "nested-table:table-row:key-two",
    ]);
    expect(body.children.filter((child) => child.props.glyph === "border")).toHaveLength(2);

    const plainScene = projectUi(plain);
    const plainSeparators = plainScene.nodes
      .filter((node) => node.semantics?.role === "separator")
      .map((node) => node.id);
    const styledSeparators = projectUi(styled)
      .nodes.filter((node) => node.semantics?.role === "separator")
      .map((node) => node.id);
    expect(styledSeparators).toEqual(plainSeparators);
    const header = plainScene.nodes.find((node) => node.semantics?.name === "nested columns");
    const firstRow = plainScene.nodes.find((node) => node.semantics?.name === "row one");
    const secondRow = plainScene.nodes.find((node) => node.semantics?.name === "row two");
    expect(plainScene.nodes.find((node) => node.semantics?.name === "nested body")).toBeDefined();
    expect(
      plainScene.nodes.find((node) => node.id === plainSeparators[0])?.semantics?.relationships,
    ).toEqual(expect.arrayContaining([header?.id, firstRow?.id]));
    expect(
      plainScene.nodes.find((node) => node.id === plainSeparators[1])?.semantics?.relationships,
    ).toEqual(expect.arrayContaining([firstRow?.id, secondRow?.id]));
  });

  it("keeps the first duplicate column and preserves its source cell", () => {
    const table = Table({
      id: "duplicate-columns",
      viewportColumns: 80,
      columns: [
        { id: "name", label: "Name" },
        { id: "name", label: "Duplicate name" },
        { id: "state", label: "State" },
      ],
      rows: [{ id: "build", cells: ["build", "ignored", "ready"] }],
    });

    expect(childAt(table, 0).children.map((cell) => cell.props.text)).toEqual(["Name", "State"]);
    expect(tableRowAt(table, 0).children.map((cell) => cell.props.text)).toEqual([
      "build",
      "ready",
    ]);
  });
});
