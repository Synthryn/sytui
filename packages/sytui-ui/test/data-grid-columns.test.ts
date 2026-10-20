import { describe, expect, it } from "vitest";

import {
  getElementByRole,
  projectUi,
  queryElements,
  renderNative,
  semanticRole,
} from "./helpers.ts";
import {
  DataGridColumnHeader,
  createDataGridColumnModel,
  dataGridColumnRegions,
  normalizeDataGridColumnState,
  reconcileDataGridColumnState,
  resolveDataGridColumns,
  type DataGridColumnDefinition,
  type DataGridColumnState,
} from "../src/data-grid-columns.ts";

const columns: readonly DataGridColumnDefinition[] = [
  { id: "name", label: "Name", width: 10, resizable: true, resizeStep: 2, pin: "left" },
  { id: "state", label: "State", flex: 1 },
  { id: "owner", label: "Owner", width: 8, pin: "right" },
];

function controlledDragWidths(snapshotBetweenMoves: boolean, useCoordinates = false) {
  const changes: DataGridColumnState[] = [];
  const controlled = createDataGridColumnModel({
    columns: [{ id: "name", label: "Name", width: 5, resizable: true }],
    state: { widths: { name: 5 } },
    onChange: (state) => changes.push(state),
  });
  controlled.resize(
    "name",
    useCoordinates
      ? { inputRoute: "pointer", pointer: { phase: "press", x: 100 } }
      : { inputRoute: "pointer", phase: "press" },
  );
  const first = controlled.resize(
    "name",
    useCoordinates
      ? { inputRoute: "pointer", pointer: { phase: "move", x: 102 } }
      : { inputRoute: "pointer", phase: "move", delta: 2 },
  );
  if (snapshotBetweenMoves) controlled.setState(first);
  controlled.update([{ id: "name", label: "Name", width: 5, resizable: true }]);
  const second = controlled.resize(
    "name",
    useCoordinates
      ? { inputRoute: "pointer", pointer: { phase: "move", x: 105 } }
      : { inputRoute: "pointer", phase: "move", delta: 3 },
  );
  if (snapshotBetweenMoves) controlled.setState(second);
  const restored = controlled.resize("name", { inputRoute: "keyboard", key: "Escape" });
  return {
    changes: changes.map((state) => state.widths),
    first: first.widths,
    restored: restored.widths,
    second: second.widths,
  };
}

describe("DataGrid column state", () => {
  it("normalizes controlled choices by stable IDs and leaves input untouched", () => {
    const source = {
      order: ["owner", "missing", "owner"],
      visibility: { state: false, missing: false },
      widths: { name: 0, missing: 99 },
      pinning: { owner: "left" as const, missing: "right" as const },
    };
    const state = normalizeDataGridColumnState(source, columns);

    expect(state).toEqual({
      kind: "data-grid-column-state",
      order: ["owner", "name", "state"],
      visibility: { state: false },
      widths: { name: 1 },
      pinning: { owner: "left" },
    });
    expect(Object.isFrozen(state)).toBe(true);
    expect(source).toEqual({
      order: ["owner", "missing", "owner"],
      visibility: { state: false, missing: false },
      widths: { name: 0, missing: 99 },
      pinning: { owner: "left", missing: "right" },
    });
  });

  it("resolves visible ordered columns, bounded widths, and sticky regions", () => {
    const resolved = resolveDataGridColumns(columns, {
      viewportColumns: 20,
      state: {
        order: ["owner", "name", "state"],
        visibility: { state: false },
        widths: { name: 12 },
        pinning: { owner: "left" },
      },
    });

    expect(resolved.map((column) => [column.id, column.visible, column.resolvedWidth])).toEqual([
      ["owner", true, 8],
      ["name", true, 12],
      ["state", false, 0],
    ]);
    const model = createDataGridColumnModel({
      columns,
      viewportColumns: 20,
      state: { order: ["owner", "name", "state"], visibility: { state: false } },
    });
    expect(model.regions.left.map((column) => column.id)).toEqual(["name"]);
    expect(model.regions.scroll).toHaveLength(0);
    expect(model.regions.right.map((column) => column.id)).toEqual(["owner"]);
    expect(model.regions.totalWidth).toBe(18);
  });

  it("measures content columns against source cells after reordering", () => {
    const resolved = resolveDataGridColumns(
      [
        { id: "name", label: "Name", width: "flex" },
        { id: "owner", label: "Owner", width: "content" },
      ],
      {
        rows: [{ id: "one", cells: ["a", "long-owner"] }],
        state: { order: ["owner", "name"] },
        viewportColumns: 20,
      },
    );

    expect(
      resolved.map(({ id, sourceIndex, resolvedWidth }) => [id, sourceIndex, resolvedWidth]),
    ).toEqual([
      ["owner", 1, 10],
      ["name", 0, 10],
    ]);
  });

  it("allocates equal flex remainders by locale-independent column IDs", () => {
    const ascii = resolveDataGridColumns(
      ["a", "b", "c", "d"].map((id) => ({ id, label: id, width: "flex" as const })),
      { viewportColumns: 10 },
    );
    expect(ascii.map((column) => column.resolvedWidth)).toEqual([3, 3, 2, 2]);

    const unsortedAscii = resolveDataGridColumns(
      ["b", "a"].map((id) => ({ id, label: id, width: "flex" as const })),
      { viewportColumns: 5 },
    );
    expect(unsortedAscii.map((column) => column.resolvedWidth)).toEqual([2, 3]);

    const unicodeColumns: readonly DataGridColumnDefinition[] = [
      { id: "ä", label: "Unicode", width: "flex" },
      { id: "A", label: "Uppercase", width: "flex" },
      { id: "z", label: "Last ASCII", width: "flex" },
      { id: "a", label: "Lowercase", width: "flex" },
    ];
    const resolved = resolveDataGridColumns(unicodeColumns, { viewportColumns: 10 });

    expect(resolved.map((column) => column.resolvedWidth)).toEqual([2, 3, 2, 3]);
    expect(resolveDataGridColumns(unicodeColumns, { viewportColumns: 10 })).toEqual(resolved);
  });

  it("retains uncontrolled resize state through pointer, keyboard, and data refresh", () => {
    const model = createDataGridColumnModel({
      columns,
      rows: [{ id: "one", cells: ["one", "ready", "ops"] }],
      viewportColumns: 40,
      initialState: { order: ["state", "name", "owner"] },
    });

    expect(model.controlled).toBe(false);
    expect(model.state.order).toEqual(["state", "name", "owner"]);
    expect(model.resize("name", { inputRoute: "keyboard", key: "ArrowRight" }).widths).toEqual({
      name: 12,
    });
    model.resize("name", { inputRoute: "pointer", phase: "press" });
    model.resize("name", { inputRoute: "pointer", phase: "move", delta: 3 });
    model.resize("name", { inputRoute: "pointer", phase: "release" });
    expect(model.state.widths).toEqual({ name: 15 });

    model.update(
      [columns[2], columns[0], { id: "new", label: "New", width: 6 }],
      [{ id: "two", cells: ["two", "queued", "ops", "new"] }],
    );
    expect(model.state.order).toEqual(["name", "owner", "new"]);
    expect(model.state.widths).toEqual({ name: 15 });
    expect(model.columns.map((column) => column.id)).toEqual(["name", "owner", "new"]);
  });

  it("does not mutate controlled state until the caller supplies the next snapshot", () => {
    const changes: DataGridColumnState[] = [];
    const model = createDataGridColumnModel({
      columns,
      state: { widths: { name: 14 } },
      onChange: (state) => {
        changes.push(state);
      },
    });

    const next = model.resize("name", { inputRoute: "keyboard", key: "ArrowLeft" });
    expect(next.widths).toEqual({ name: 12 });
    expect(model.state.widths).toEqual({ name: 14 });
    expect(changes[0]?.widths).toEqual({ name: 12 });

    model.setState(next);
    expect(model.state.widths).toEqual({ name: 12 });
  });

  it("uses the effective resize step and restores an active pointer resize on Escape", () => {
    const model = createDataGridColumnModel({
      columns: [{ id: "name", label: "Name", width: 8, resizable: true }],
      resizeStep: 3,
    });

    model.resize("name", { inputRoute: "keyboard", key: "ArrowRight" });
    expect(model.state.widths).toEqual({ name: 11 });

    model.resize("name", { inputRoute: "pointer", phase: "press" });
    model.resize("name", { inputRoute: "pointer", phase: "move", delta: 4 });
    expect(model.state.widths).toEqual({ name: 15 });

    model.resize("name", { inputRoute: "keyboard", key: "Escape" });
    expect(model.state.widths).toEqual({ name: 11 });

    const expected = {
      changes: [{ name: 7 }, { name: 10 }, { name: 5 }],
      first: { name: 7 },
      restored: { name: 5 },
      second: { name: 10 },
    };
    expect(controlledDragWidths(false)).toEqual(expected);
    expect(controlledDragWidths(true)).toEqual(expected);
    expect(controlledDragWidths(true, true)).toEqual(expected);
  });

  it("bounds extreme flex weights and aggregate widths", () => {
    const resolved = resolveDataGridColumns(
      [
        { id: "max-a", label: "max-a", width: "flex", flex: Number.MAX_VALUE },
        { id: "max-b", label: "max-b", width: "flex", flex: Number.MAX_VALUE },
        { id: "nan", label: "nan", width: "flex", flex: Number.NaN },
      ],
      { viewportColumns: 32_768 },
    );
    const widths = resolved.map((column) => column.resolvedWidth);

    expect(widths.every((width) => Number.isFinite(width))).toBe(true);
    expect(Math.min(...widths)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...widths)).toBeLessThanOrEqual(512);
    expect(resolved.reduce((total, column) => total + column.resolvedWidth, 0)).toBeLessThanOrEqual(
      3 * 512,
    );
    expect(dataGridColumnRegions(resolved, 32_768).totalWidth).toBeLessThanOrEqual(3 * 512);
  });

  it("keeps a compact header accessible at twenty columns", () => {
    const column = resolveDataGridColumns(
      [{ id: "name", label: "Name", width: 8, resizable: true }],
      { viewportColumns: 40 },
    )[0];
    expect(column).toBeDefined();
    const header = DataGridColumnHeader({ column, viewportColumns: 20 });

    expect(header.children).toHaveLength(1);
    expect(header.props.semantics).toMatchObject({ role: "columnheader", name: "Name" });
    expect(projectUi(header).nodes.some((node) => node.semantics?.role === "columnheader")).toBe(
      true,
    );
    expect(projectUi(header).nodes.some((node) => node.semantics?.role === "separator")).toBe(
      false,
    );
  });

  it("keeps resize handles actionable while stacking a forced-cell header", () => {
    const layout = resolveDataGridColumns(
      [{ id: "name", label: "Name", width: 8, resizable: true }],
      { viewportColumns: 40 },
    )[0];
    expect(layout).toBeDefined();
    const column = layout;
    const wide = DataGridColumnHeader({
      id: "grid:name",
      column,
      resizeCommandId: "grid.columns.resize",
      resizeStep: 2,
      compact: false,
    });
    const handle = getElementByRole(wide, "separator", "Name column resize handle");
    expect(wide.props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 8 } } },
      semantics: { role: "columnheader", name: "Name" },
    });
    expect(handle?.props).toMatchObject({
      style: { layout: { width: { kind: "cells", value: 1 } }, interaction: { focusable: true } },
      semantics: { role: "separator", name: "Name column resize handle" },
      bindings: [
        {
          commandId: "grid.columns.resize",
          keyboardRoutes: [
            { keys: ["ArrowLeft"] },
            { keys: ["ArrowRight"] },
            { keys: ["Home"] },
            { keys: ["Escape"] },
            { keys: ["Enter"] },
          ],
          pointerRoutes: [{ gesture: "drag", button: "primary" }],
        },
      ],
    });

    const narrow = DataGridColumnHeader({
      column,
      viewportColumns: 1,
    });
    expect(narrow.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 1 } },
    });
    expect(narrow.children).toHaveLength(1);
    expect(queryElements(narrow, (element) => semanticRole(element) === "separator")).toEqual([]);
    const rendered = renderNative(narrow, {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: { columns: 1, rows: 1 },
    });
    expect(rendered.value.cellFrame.cells).toHaveLength(1);
    expect(projectUi(wide).nodes.some((node) => node.semantics?.role === "separator")).toBe(true);
  });

  it("drops stale column choices during a refresh without resetting survivors", () => {
    const previous = normalizeDataGridColumnState(
      {
        order: ["owner", "name", "state"],
        visibility: { state: false },
        widths: { name: 18, state: 7 },
        pinning: { owner: "right" },
      },
      columns,
    );
    const refreshed = reconcileDataGridColumnState(previous, [columns[0], columns[2]]);
    expect(refreshed).toEqual({
      kind: "data-grid-column-state",
      order: ["owner", "name"],
      visibility: {},
      widths: { name: 18 },
      pinning: { owner: "right" },
    });
  });
});
