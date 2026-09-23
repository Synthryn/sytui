import { projectUi, renderNative, requireRender } from "./helpers.ts";
import { describe, expect, it } from "vitest";

import {
  DataGrid,
  RichText,
  Stack,
  Text,
  SelectionController,
  createActionRegistry,
  createDataGridColumnModel,
  dataGridColumnIdForAction,
  selectionIndexForAction,
  type DataGridColumnDefinition,
  type DataGridColumnModel,
  type DataGridProps,
  type DataGridRow,
} from "../src/index.ts";
import { type UIActionContext, type UIElement } from "@sytui/jsx";

const VIEWPORTS = [20, 40, 80, 120] as const;
const EXPECTED_LIVE_LAYOUT: Readonly<
  Record<
    (typeof VIEWPORTS)[number],
    {
      readonly header: string;
      readonly direction: "column" | "row";
      readonly sample: string;
    }
  >
> = {
  20: { header: "jobs records", direction: "column", sample: "name: build" },
  40: { header: "jobs columns", direction: "row", sample: "build" },
  80: { header: "jobs columns", direction: "row", sample: "build" },
  120: { header: "jobs columns", direction: "row", sample: "build" },
};

type EagerDataGridOverrides = Partial<
  Omit<DataGridProps, "rows" | "source" | "dataSource" | "queryResource">
> & {
  readonly rows?: readonly DataGridRow[];
};

function grid(overrides: EagerDataGridOverrides = {}): UIElement {
  return DataGrid({
    id: "jobs-grid",
    label: "jobs",
    viewportColumns: 80,
    columns: [
      { id: "name", label: "name" },
      { id: "state", label: "state" },
    ],
    rows: [
      { id: "build", cells: ["build", "ready"] },
      { id: "test", cells: ["tests", "running"], selected: true },
    ],
    ...overrides,
  });
}

function childAt(element: UIElement, index: number): UIElement {
  const child = element.children[index];
  if (child === undefined) throw new Error(`missing grid child ${index}`);
  return child;
}

function resizeHandle(scene: ReturnType<typeof projectUi>) {
  const handle = scene.nodes.find((node) => node.semantics?.role === "separator");
  if (handle === undefined) throw new Error("missing data-grid resize handle");
  return handle;
}

function dataGridColumnIdentities(scene: ReturnType<typeof projectUi>, label: string) {
  const headers = scene.nodes.filter(
    (node) => node.semantics?.role === "columnheader" && node.semantics.name === label,
  );
  const handles = scene.nodes.filter(
    (node) =>
      node.semantics?.role === "separator" &&
      node.semantics.name === `${label} column resize handle`,
  );
  if (headers.length !== handles.length) throw new Error(`mismatched ${label} columns`);
  return headers.map((header, index) => {
    const handle = handles[index];
    const sort = header.bindings.find((binding) => binding.commandId === "data-grid.sort");
    const resize = handle?.bindings.find(
      (binding) => binding.commandId === "data-grid.column.resize",
    );
    if (handle === undefined || sort === undefined || resize === undefined)
      throw new Error(`missing ${label} action`);
    return { headerId: header.id, handleId: handle.id, sortId: sort.actionId, resize };
  });
}

function resizeDataGridAction(
  model: DataGridColumnModel,
  columns: readonly DataGridColumnDefinition[],
  context: UIActionContext,
): string | undefined {
  const columnId = dataGridColumnIdForAction(context, columns);
  model.resize(columnId ?? "", context);
  return columnId;
}

function selectDataGridAction(
  controller: SelectionController,
  context: UIActionContext,
): number | undefined {
  const index = selectionIndexForAction(controller.snapshot, context.actionId, context.nodeId);
  const selectedId = index === undefined ? null : (controller.snapshot.items[index]?.id ?? null);
  controller.setState({ selectedId });
  return index;
}

function requiredIdentity(identities: ReturnType<typeof dataGridColumnIdentities>, index: number) {
  const identity = identities[index];
  if (identity === undefined) throw new Error(`missing grid identity ${String(index)}`);
  return identity;
}

function requiredRowNode(scene: ReturnType<typeof projectUi>, index: number) {
  const rows = scene.nodes.filter(
    (node) => node.semantics?.role === "row" && node.semantics.name === "row one",
  );
  const row = rows[index];
  if (row === undefined) throw new Error(`missing grid row ${String(index)}`);
  return row;
}

describe("@sytui/ui DataGrid", () => {
  it("routes public column state and keyboard/pointer resize through one model", async () => {
    const columns: readonly DataGridColumnDefinition[] = [
      { id: "name", label: "name", width: 8, resizable: true },
      { id: "state", label: "state", width: "content" },
    ];
    const rows: readonly DataGridRow[] = [{ id: "build", cells: ["build", "ready"] }];
    const model = createDataGridColumnModel({
      columns,
      rows,
      viewportColumns: 80,
      initialState: { order: ["state", "name"] },
    });
    const render = () =>
      DataGrid({
        id: "stateful-grid",
        label: "stateful",
        columns,
        rows,
        columnModel: model,
        viewportColumns: 80,
      });

    const initial = render();
    expect(initial.children[1]?.children.map((cell) => cell.props.text)).toEqual([
      "ready",
      "build",
    ]);
    const scene = projectUi(initial);
    const handle = resizeHandle(scene);
    expect(handle?.bindings).toContainEqual(
      expect.objectContaining({
        commandId: "data-grid.column.resize",
        keyboardRoutes: [
          { keys: ["ArrowLeft"] },
          { keys: ["ArrowRight"] },
          { keys: ["Home"] },
          { keys: ["Escape"] },
          { keys: ["Enter"] },
        ],
        pointerRoutes: [{ gesture: "drag", button: "primary" }],
      }),
    );
    const registry = createActionRegistry();
    let resolvedColumnId: string | undefined;
    expect(
      registry.register("data-grid.column.resize", (context) => {
        resolvedColumnId = resizeDataGridAction(model, columns, context);
      }).ok,
    ).toBe(true);
    await expect(
      registry.dispatch(scene, handle.id, { kind: "keyboard", key: "ArrowRight" }),
    ).resolves.toMatchObject({
      ok: true,
      value: { commandId: "data-grid.column.resize", inputRoute: "keyboard" },
    });
    expect(resolvedColumnId).toBe("name");
    expect(model.state.widths).toEqual({ name: 9 });

    const movedScene = projectUi(render());
    const movedHandle = resizeHandle(movedScene);
    await expect(
      registry.dispatch(movedScene, movedHandle.id, {
        kind: "pointer",
        gesture: "drag",
        button: "primary",
        pointer: { phase: "press", x: 10, y: 0, dx: 0, dy: 0, modifiers: [] },
      }),
    ).resolves.toMatchObject({
      ok: true,
      value: { commandId: "data-grid.column.resize", inputRoute: "pointer" },
    });
    await registry.dispatch(movedScene, movedHandle.id, {
      kind: "pointer",
      gesture: "drag",
      button: "primary",
      pointer: { phase: "move", x: 13, y: 0, dx: 3, dy: 0, modifiers: [] },
    });
    await registry.dispatch(movedScene, movedHandle.id, {
      kind: "pointer",
      gesture: "drag",
      button: "primary",
      pointer: { phase: "release", x: 13, y: 0, dx: 0, dy: 0, modifiers: [] },
    });
    expect(model.state.widths).toEqual({ name: 12 });
    expect(render().children[0]?.children[1]?.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 12 } },
    });
  });

  it("keeps id-less actions resolvable after fresh-props reorder and hiding", async () => {
    const columns: readonly DataGridColumnDefinition[] = [
      { id: "name", label: "Name", width: 5, resizable: true },
      { id: "state", label: "State", width: 5, resizable: true },
      { id: "owner", label: "Owner", width: 5, resizable: true },
    ];
    const rows: readonly DataGridRow[] = [{ id: "one", cells: ["build", "ready", "ops"] }];
    const firstModel = createDataGridColumnModel({ columns, rows });
    const secondModel = createDataGridColumnModel({ columns, rows });
    const render = () =>
      Stack({
        children: [
          DataGrid({ columns, rows, columnModel: firstModel }),
          DataGrid({ columns, rows, columnModel: secondModel }),
        ],
      });
    const initial = projectUi(render());
    const initialNames = dataGridColumnIdentities(initial, "Name");
    const initialOwners = dataGridColumnIdentities(initial, "Owner");
    firstModel.setOrder(["owner", "state", "name"]);
    firstModel.setVisibility("state", false);
    secondModel.setOrder(["name", "owner", "state"]);
    secondModel.setVisibility("state", false);
    const updated = projectUi(render());
    const updatedNames = dataGridColumnIdentities(updated, "Name");
    const updatedOwners = dataGridColumnIdentities(updated, "Owner");

    expect(updatedNames[0]).toMatchObject({
      headerId: initialNames[0]?.headerId,
      handleId: initialNames[0]?.handleId,
      sortId: initialNames[0]?.sortId,
      resize: { actionId: initialNames[0]?.resize.actionId },
    });
    expect(updatedNames[1]).toMatchObject({
      headerId: initialNames[1]?.headerId,
      handleId: initialNames[1]?.handleId,
      sortId: initialNames[1]?.sortId,
      resize: { actionId: initialNames[1]?.resize.actionId },
    });
    expect(updatedOwners[0]).toMatchObject({
      headerId: initialOwners[0]?.headerId,
      handleId: initialOwners[0]?.handleId,
      sortId: initialOwners[0]?.sortId,
      resize: { actionId: initialOwners[0]?.resize.actionId },
    });
    expect(updatedOwners[1]).toMatchObject({
      headerId: initialOwners[1]?.headerId,
      handleId: initialOwners[1]?.handleId,
      sortId: initialOwners[1]?.sortId,
      resize: { actionId: initialOwners[1]?.resize.actionId },
    });
    expect(initialNames[0]?.headerId).not.toBe(initialNames[1]?.headerId);
    expect(initialNames[0]?.resize.actionId).not.toBe(initialNames[1]?.resize.actionId);
    expect(updated.nodes.some((node) => node.semantics?.name === "State")).toBe(false);

    const firstOwner = requiredIdentity(updatedOwners, 0);
    const secondOwner = requiredIdentity(updatedOwners, 1);
    const firstRow = requiredRowNode(updated, 0);
    const secondRow = requiredRowNode(updated, 1);
    const firstSelection = new SelectionController({ items: [{ id: "one", label: "one" }] });
    const secondSelection = new SelectionController({ items: [{ id: "one", label: "one" }] });
    let firstSort: string | undefined;
    let secondSort: string | undefined;
    let firstResize: string | undefined;
    let secondResize: string | undefined;
    let firstRowIndex: number | undefined;
    let secondRowIndex: number | undefined;
    const firstActions = createActionRegistry();
    const secondActions = createActionRegistry();
    firstActions.register("data-grid.sort", (context) => {
      firstSort = dataGridColumnIdForAction(context, columns);
    });
    secondActions.register("data-grid.sort", (context) => {
      secondSort = dataGridColumnIdForAction(context, columns);
    });
    firstActions.register("data-grid.column.resize", (context) => {
      firstResize = resizeDataGridAction(firstModel, columns, context);
    });
    secondActions.register("data-grid.column.resize", (context) => {
      secondResize = resizeDataGridAction(secondModel, columns, context);
    });
    firstActions.register("data-grid.select", (context) => {
      firstRowIndex = selectDataGridAction(firstSelection, context);
    });
    secondActions.register("data-grid.select", (context) => {
      secondRowIndex = selectDataGridAction(secondSelection, context);
    });

    await firstActions.dispatch(updated, firstOwner.headerId, { kind: "keyboard", key: "Enter" });
    await secondActions.dispatch(updated, secondOwner.headerId, {
      kind: "keyboard",
      key: "Enter",
    });
    await firstActions.dispatch(updated, firstOwner.handleId, {
      kind: "keyboard",
      key: "ArrowRight",
    });
    await secondActions.dispatch(updated, secondOwner.handleId, {
      kind: "keyboard",
      key: "ArrowRight",
    });
    await firstActions.dispatch(updated, firstRow.id, { kind: "keyboard", key: "Enter" });
    await secondActions.dispatch(updated, secondRow.id, { kind: "keyboard", key: "Enter" });

    expect({ firstSort, secondSort, firstResize, secondResize }).toEqual({
      firstSort: "owner",
      secondSort: "owner",
      firstResize: "owner",
      secondResize: "owner",
    });
    expect({ firstRowIndex, secondRowIndex }).toEqual({ firstRowIndex: 0, secondRowIndex: 0 });
    expect(firstSelection.snapshot.selectedId).toBe("one");
    expect(secondSelection.snapshot.selectedId).toBe("one");
  });

  it("scopes two id-less grids with matching columns to separate renderer instances", () => {
    const columns: readonly DataGridColumnDefinition[] = [
      { id: "name", label: "Name", width: 5, resizable: true },
      { id: "state", label: "State", width: 5, resizable: true },
      { id: "owner", label: "Owner", width: 5, resizable: true },
    ];
    const rows: readonly DataGridRow[] = [{ id: "one", cells: ["build", "ready", "ops"] }];
    const scene = projectUi(
      Stack({
        children: [
          DataGrid({ columns, rows }),
          DataGrid({ columns, rows }),
          DataGrid({ id: "sytui-data-grid-instance-1", columns, rows }),
        ],
      }),
    );
    const nodeIds = scene.nodes.map((node) => node.id);
    const actionIds = scene.nodes.flatMap((node) =>
      node.bindings.map((binding) => binding.actionId),
    );

    expect(new Set(nodeIds).size).toBe(nodeIds.length);
    expect(new Set(actionIds).size).toBe(actionIds.length);
    expect(scene.nodes.filter((node) => node.semantics?.role === "columnheader")).toHaveLength(9);
    expect(scene.nodes.filter((node) => node.semantics?.role === "separator")).toHaveLength(9);
  });

  it("keeps a one-cell resize handle available to grow, reset, and drag", async () => {
    const columns: readonly DataGridColumnDefinition[] = [
      { id: "name", label: "Name", width: 1, resizable: true },
    ];
    const rows: readonly DataGridRow[] = [{ id: "one", cells: ["build"] }];
    const model = createDataGridColumnModel({ columns, rows });
    const render = () =>
      DataGrid({
        id: "one-cell-grid",
        columns,
        rows,
        columnModel: model,
        viewportColumns: 80,
      });
    const registry = createActionRegistry();
    registry.register("data-grid.column.resize", (context) => {
      resizeDataGridAction(model, columns, context);
    });
    const handle = resizeHandle(projectUi(render()));

    await registry.dispatch(projectUi(render()), handle.id, {
      kind: "keyboard",
      key: "ArrowRight",
    });
    expect(model.state.widths).toEqual({ name: 2 });
    const grownHandle = resizeHandle(projectUi(render()));
    await registry.dispatch(projectUi(render()), grownHandle.id, { kind: "keyboard", key: "Home" });
    expect(model.state.widths).toEqual({ name: 1 });
    const resetScene = projectUi(render());
    const resetHandle = resizeHandle(resetScene);
    await registry.dispatch(resetScene, resetHandle.id, {
      kind: "pointer",
      gesture: "drag",
      button: "primary",
      pointer: { phase: "press", x: 1, y: 0, dx: 0, dy: 0, modifiers: [] },
    });
    await registry.dispatch(resetScene, resetHandle.id, {
      kind: "pointer",
      gesture: "drag",
      button: "primary",
      pointer: { phase: "move", x: 4, y: 0, dx: 3, dy: 0, modifiers: [] },
    });
    await registry.dispatch(resetScene, resetHandle.id, {
      kind: "pointer",
      gesture: "drag",
      button: "primary",
      pointer: { phase: "release", x: 4, y: 0, dx: 0, dy: 0, modifiers: [] },
    });
    expect(model.state.widths).toEqual({ name: 4 });
  });

  it("composes column state and resizing with compound sort and filter state", () => {
    const columns: readonly DataGridColumnDefinition[] = [
      { id: "name", label: "Name", width: 6, resizable: true, resizeStep: 2 },
      { id: "state", label: "State", width: 6 },
      { id: "score", label: "Score", width: 6, resizable: true },
    ];
    const rows: readonly DataGridRow[] = [
      { id: "alpha-low", cells: ["alpha", "ready", 1] },
      { id: "beta-high", cells: ["beta", "ready", 2] },
      { id: "alpha-high", cells: ["alpha", "ready", 2] },
      { id: "alpha-busy", cells: ["alpha", "busy", 3] },
    ];
    const model = createDataGridColumnModel({
      columns,
      rows,
      initialState: {
        order: ["score", "state", "name"],
        visibility: { state: false },
        widths: { name: 9 },
        pinning: { name: "left", score: "right" },
      },
    });
    const element = DataGrid({
      id: "combined-grid",
      label: "combined",
      columns,
      rows,
      columnModel: model,
      columnResizeStep: 3,
      state: {
        filters: [
          { query: "ready", columnIds: ["state"] },
          { query: "a", columnIds: ["name"] },
        ],
        sorts: [
          { columnId: "score", direction: "descending" },
          { columnId: "name", direction: "ascending" },
        ],
      },
      maxMaterializedRows: 8,
      viewportColumns: 80,
    });

    expect(model.state).toMatchObject({
      order: ["score", "state", "name"],
      visibility: { state: false },
      widths: { name: 9 },
      pinning: { name: "left", score: "right" },
    });
    expect(element.children.slice(1).map((row) => row.props.label)).toEqual([
      "row alpha-high",
      "row beta-high",
      "row alpha-low",
    ]);

    const header = childAt(element, 0);
    const nameHeader = childAt(childAt(header, 0), 0);
    expect(nameHeader.props.style).toMatchObject({
      layout: { width: { kind: "cells", value: 9 } },
    });
    expect(childAt(childAt(nameHeader, 0), 0).props.text).toBe("Name [ascending]");
    const scoreHeader = childAt(childAt(header, 1), 0);
    expect(scoreHeader.props.semantics).toMatchObject({ value: "sorted descending" });
    expect(childAt(childAt(scoreHeader, 0), 0).props.text).toBe("Score [descending]");
    expect(childAt(childAt(childAt(element, 1), 0), 0).props.text).toBe("alpha");
    expect(childAt(childAt(childAt(element, 1), 1), 0).props.text).toBe("2");
    expect(projectUi(element).nodes.some((node) => node.semantics?.role === "separator")).toBe(
      true,
    );

    model.resize("score", { inputRoute: "keyboard", key: "ArrowRight" });
    model.resize("name", { inputRoute: "keyboard", key: "ArrowRight" });
    expect(model.state.widths).toEqual({ name: 11, score: 9 });
    model.resize("name", { inputRoute: "pointer", phase: "press" });
    model.resize("name", { inputRoute: "pointer", phase: "move", delta: 4 });
    model.resize("name", { inputRoute: "keyboard", key: "Escape" });
    expect(model.state.widths).toEqual({ name: 11, score: 9 });
  });

  it("consumes controlled row state without affecting row props", () => {
    const grids = [
      grid({ state: { activeId: "build", selectedId: "build" } }),
      grid({ activeId: "build", selectedId: "build" }),
    ];

    for (const element of grids) {
      expect(() => renderNative(element)).not.toThrow();
      expect(childAt(element, 1).props).toMatchObject({
        style: { interaction: { focusable: true } },
        semantics: { state: { selected: true } },
      });
      expect(childAt(element, 2).props).toMatchObject({
        style: { interaction: { focusable: false } },
        semantics: { state: { selected: false } },
      });
    }
  });

  it("keeps resizable columns usable in the forced-cell projection", () => {
    const element = grid({
      viewportColumns: 20,
      columns: [{ id: "name", label: "name", width: 8, resizable: true }],
      rows: [{ id: "build", cells: ["build"] }],
    });
    const header = childAt(element, 0);

    expect(header.props).toMatchObject({
      label: "jobs records",
      style: { layout: { direction: "column" } },
    });
    expect(header.children[0]?.props).toMatchObject({
      text: "name",
      style: { layout: { width: { kind: "fraction" } } },
    });
    expect(projectUi(element).nodes.some((node) => node.semantics?.role === "separator")).toBe(
      false,
    );
  });

  it("exposes grid relationships and keeps active and selected rows distinct", () => {
    const element = grid({ activeId: "build" });
    const header = childAt(element, 0);
    const active = childAt(element, 1);
    const selected = childAt(element, 2);

    expect(element.props).toMatchObject({
      semantics: {
        role: "grid",
        name: "jobs",
        relationships: [
          "jobs-grid:header",
          "jobs-grid:data-grid-row:key-build",
          "jobs-grid:data-grid-row:key-test",
        ],
      },
    });
    expect(header.props).toMatchObject({
      semantics: { role: "row", name: "jobs columns" },
    });
    expect(header.children[0]?.props).toMatchObject({
      semantics: { role: "columnheader", name: "name" },
    });
    expect(active.props).toMatchObject({
      style: { interaction: { focusable: true, disabled: false } },
      semantics: { role: "row", state: { selected: false } },
    });
    const activation = active.props.bindings;
    expect(activation).toBeDefined();
    expect(activation).toContainEqual(
      expect.objectContaining({
        commandId: "data-grid.select",
        keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      }),
    );
    expect(active.children[0]?.props).toMatchObject({
      semantics: { role: "cell", name: "name" },
    });
    expect(selected.props).toMatchObject({
      style: { interaction: { focusable: false, disabled: false } },
      semantics: { role: "row", state: { selected: true } },
    });
  });

  it("uses labeled records at the 20-column boundary", () => {
    const element = grid({ viewportColumns: 20 });
    const header = childAt(element, 0);
    const firstRow = childAt(element, 1);

    expect(header.props).toMatchObject({
      label: "jobs records",
      style: { layout: { direction: "column", overflow: "clip" } },
    });
    expect(header.children).toHaveLength(2);
    expect(header.children[0]?.props).toMatchObject({
      text: "name",
      semantics: { role: "columnheader", name: "name" },
    });
    expect(header.children[1]?.props).toMatchObject({
      text: "state",
      semantics: { role: "columnheader", name: "state" },
    });
    expect(header.props).toMatchObject({
      semantics: {
        role: "row",
        relationships: [
          "jobs-grid:header:data-grid-column:key-name",
          "jobs-grid:header:data-grid-column:key-state",
        ],
      },
    });
    expect(firstRow.props).toMatchObject({
      style: { layout: { direction: "column", overflow: "clip" } },
    });
    expect(firstRow.children[0]?.props).toMatchObject({ text: "name: build" });
    expect(firstRow.children[1]?.props).toMatchObject({ text: "state: ready" });
    expect(firstRow.children[0]?.props).toMatchObject({
      semantics: { role: "cell", name: "name" },
    });
  });

  it.each(VIEWPORTS)(
    "uses the renderer viewport when the width is omitted at %i columns",
    (columns) => {
      const element = grid({ viewportColumns: undefined });
      const rendered = requireRender(
        renderNative(element, {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        }),
      );
      const expected = EXPECTED_LIVE_LAYOUT[columns];
      const header = rendered.scene.nodes.find((node) => node.semantics?.name === expected.header);
      const row = rendered.scene.nodes.find((node) => node.semantics?.name === "row build");

      expect(header?.style.layout.direction).toBe(expected.direction);
      expect(row?.style.layout.direction).toBe(expected.direction);
      expect(rendered.cellFrame.spans.map((span) => span.text).join("")).toContain(expected.sample);

      const explicit = requireRender(
        renderNative(grid({ viewportColumns: 80 }), {
          sessionGeneration: 1n,
          revision: 1n,
          baseRevision: null,
          viewport: { columns, rows: 8 },
        }),
      );
      expect(
        explicit.scene.nodes.find((node) => node.semantics?.name === "jobs columns")?.style.layout
          .direction,
      ).toBe("row");
    },
  );

  it("materializes only a bounded window while retaining the active row", () => {
    const rows = Array.from({ length: 100 }, (_, index) => ({
      id: `row-${String(index)}`,
      cells: [String(index)],
    }));
    const element = grid({
      columns: [{ id: "value", label: "value" }],
      rows,
      activeId: "row-75",
      maxMaterializedRows: 3,
    });

    expect(element.children).toHaveLength(4);
    expect(element.children.slice(1).map((row) => row.props.id)).toEqual([
      "jobs-grid:data-grid-row:key-row-74",
      "jobs-grid:data-grid-row:key-row-75",
      "jobs-grid:data-grid-row:key-row-76",
    ]);
    expect(childAt(element, 2).props).toMatchObject({
      style: { interaction: { focusable: true } },
    });
  });

  it("stacks dense records before values become unreadable at a wide boundary", () => {
    const element = grid({
      viewportColumns: 40,
      columns: ["name", "state", "owner", "age", "action"].map((id) => ({
        id,
        label: id,
      })),
      rows: [
        {
          id: "release",
          cells: ["sytui", "ready", "platform", "2m", "promote"],
        },
      ],
    });
    const row = childAt(element, 1);

    expect(row.props).toMatchObject({
      style: { layout: { direction: "column", height: { kind: "cells", value: 5 } } },
    });
    expect(row.children.map((child) => child.props.text)).toEqual([
      "name: sytui",
      "state: ready",
      "owner: platform",
      "age: 2m",
      "action: promote",
    ]);
  });

  it("reveals an active record when the caller opts into a bounded window", () => {
    const rows = Array.from({ length: 3 }, (_, index) => ({
      id: `row-${String(index)}`,
      cells: [String(index), "ready"],
    }));
    const element = grid({
      viewportColumns: 20,
      columns: [
        { id: "value", label: "value" },
        { id: "state", label: "state" },
      ],
      rows,
      activeId: "row-2",
      maxVisibleItems: 8,
    });
    const rendered = requireRender(
      renderNative(element, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns: 20, rows: 2 },
      }),
    );

    expect(rendered.scene.nodes.find((node) => node.kind === "ScrollArea")?.props).toMatchObject({
      offsetRow: 6,
    });
    expect(rendered.scene.nodes.some((node) => node.semantics?.name === "row row-2")).toBe(true);
  });

  it("filters rows by a bounded query while retaining row selection semantics", () => {
    const element = grid({
      filterQuery: "\nRUN",
      filterColumnIds: ["state"],
      activeId: "test",
    });
    const row = childAt(element, 1);

    expect(element.props).toMatchObject({
      semantics: {
        role: "grid",
        value: "1 matching row for RUN",
        relationships: ["jobs-grid:header", "jobs-grid:data-grid-row:key-test"],
      },
    });
    expect(element.children).toHaveLength(2);
    expect(row.props).toMatchObject({
      id: "jobs-grid:data-grid-row:key-test",
      style: { interaction: { focusable: true, disabled: false } },
    });
    expect(row.props.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          commandId: "data-grid.select",
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        }),
      ]),
    );
  });

  it("keeps filter column selection deterministic and exposes a useful empty result", () => {
    const empty = grid({ filterQuery: "ready", filterColumnIds: ["name"] });
    const match = grid({ filterQuery: "ready", filterColumnIds: ["state"] });

    expect(empty.props).toMatchObject({
      semantics: { value: "0 matching rows for ready", relationships: ["jobs-grid:header"] },
    });
    expect(empty.children).toHaveLength(2);
    expect(childAt(empty, 1).props).toMatchObject({ text: "no rows" });
    expect(match.props).toMatchObject({
      semantics: {
        value: "1 matching row for ready",
        relationships: ["jobs-grid:header", "jobs-grid:data-grid-row:key-build"],
      },
    });
    expect(childAt(match, 1).props).toMatchObject({ id: "jobs-grid:data-grid-row:key-build" });
  });

  it("sorts controlled rows stably with numeric values and keeps empty cells last", () => {
    const element = grid({
      columns: [
        { id: "name", label: "name" },
        { id: "score", label: "score" },
      ],
      rows: [
        { id: "ten", cells: ["ten", "10"] },
        { id: "two", cells: ["two", "2"] },
        { id: "same", cells: ["same", "2"] },
        { id: "empty", cells: ["empty", undefined] },
      ],
      activeId: "same",
      sortColumnId: "score",
      sortDirection: "asc",
    });

    expect(element.children.slice(1).map((row) => row.props.id)).toEqual([
      "jobs-grid:data-grid-row:key-two",
      "jobs-grid:data-grid-row:key-same",
      "jobs-grid:data-grid-row:key-ten",
      "jobs-grid:data-grid-row:key-empty",
    ]);
    expect(childAt(element, 0).children[1]?.props).toMatchObject({
      text: "score [ascending]",
      semantics: { value: "sorted ascending" },
      style: { interaction: { focusable: true, disabled: false } },
    });
    expect(childAt(element, 0).children[1]?.props.bindings).toContainEqual(
      expect.objectContaining({
        commandId: "data-grid.sort",
        keyboardRoutes: [{ keys: ["Enter"] }, { keys: [" "] }],
      }),
    );
    expect(childAt(element, 2).props).toMatchObject({
      style: { interaction: { focusable: true } },
      semantics: { state: { selected: false } },
    });
  });

  it("renders rich cell content and column-keyed records without widening the scene", () => {
    const element = grid({
      columns: [
        { id: "name", label: "name" },
        { id: "state", label: "state" },
      ],
      rows: [
        {
          id: "release",
          cells: {
            name: {
              content: RichText({ runs: [{ text: "release", tone: "accent" }] }),
              label: "release name",
            },
            state: { text: "ready", tone: "success", sortValue: 1 },
          },
        },
      ],
      selectedId: "release",
    });
    const row = childAt(element, 1);
    const nameCell = row.children[0];
    const stateCell = row.children[1];

    expect(nameCell?.kind).toBe("view");
    expect(nameCell?.children[0]?.props.text).toBe("▸");
    expect(nameCell?.children[1]?.kind).toBe("view");
    expect(nameCell?.props).toMatchObject({
      semantics: { role: "cell", name: "release name" },
    });
    expect(stateCell?.props).toMatchObject({
      text: "ready",
      style: { paint: { foreground: "success" } },
      semantics: { role: "cell", name: "state" },
    });
  });

  it("invokes a cell renderer only for the bounded visible window", () => {
    const rows = Array.from({ length: 100_000 }, (_, index) => ({
      id: `row-${String(index)}`,
      cells: [String(index)],
    }));
    const renderedIndices: number[] = [];
    const element = grid({
      columns: [
        {
          id: "value",
          label: "value",
          renderCell: (_value, context) => {
            renderedIndices.push(context.rowIndex);
            return Text({ text: String(context.rowIndex), tone: "accent" });
          },
        },
      ],
      rows,
      maxMaterializedRows: 8,
    });

    expect(element.children).toHaveLength(9);
    expect(renderedIndices).toEqual(Array.from({ length: 8 }, (_, index) => index));
  });

  it("keeps descending sort deterministic and does not reorder equal values", () => {
    const element = grid({
      columns: [{ id: "score", label: "score" }],
      rows: [
        { id: "first", cells: [2] },
        { id: "second", cells: [2] },
        { id: "largest", cells: [10] },
        { id: "blank", cells: [""] },
      ],
      sortColumnId: "score",
      sortDirection: "descending",
    });

    expect(element.children.slice(1).map((row) => row.props.id)).toEqual([
      "jobs-grid:data-grid-row:key-largest",
      "jobs-grid:data-grid-row:key-first",
      "jobs-grid:data-grid-row:key-second",
      "jobs-grid:data-grid-row:key-blank",
    ]);
    expect(childAt(element, 0).children[0]?.props).toMatchObject({
      text: "score [descending]",
    });
  });

  it("uses bounded fixed widths in wide mode and preserves a horizontal scroll offset", () => {
    const element = grid({
      viewportColumns: 120,
      offsetColumn: 37,
      columns: [
        { id: "id", label: "id", width: 12 },
        { id: "state", label: "state", width: 0 },
        { id: "owner", label: "owner", width: 10_000 },
      ],
      rows: [{ id: "job", cells: ["a", "ready", "platform"] }],
    });
    const header = childAt(element, 0);
    const row = childAt(element, 1);

    expect(element.props).toMatchObject({ offsetColumn: 37 });
    expect(header.children.map((cell) => cell.props.style)).toEqual([
      {
        layout: { width: { kind: "cells", value: 12 }, overflow: "clip" },
        interaction: { disabled: false, focusable: true },
      },
      {
        layout: { width: { kind: "cells", value: 1 }, overflow: "clip" },
        interaction: { disabled: false, focusable: true },
      },
      {
        layout: { width: { kind: "cells", value: 512 }, overflow: "clip" },
        interaction: { disabled: false, focusable: true },
      },
    ]);
    expect(row.children.map((cell) => cell.props.style)).toEqual([
      {
        layout: {
          width: { kind: "cells", value: 12 },
          overflow: "clip",
          height: { kind: "cells", value: 1 },
        },
      },
      {
        layout: {
          width: { kind: "cells", value: 1 },
          overflow: "clip",
          height: { kind: "cells", value: 1 },
        },
      },
      {
        layout: {
          width: { kind: "cells", value: 512 },
          overflow: "clip",
          height: { kind: "cells", value: 1 },
        },
      },
    ]);
  });

  it("keeps non-sortable headers out of the keyboard focus order", () => {
    const element = grid({
      columns: [
        { id: "name", label: "name", sortable: false },
        { id: "state", label: "state" },
      ],
    });
    const header = childAt(element, 0);

    expect(header.children[0]?.props).toMatchObject({
      style: { interaction: { disabled: false, focusable: false } },
    });
    expect(header.children[0]?.props.bindings).toBeUndefined();
    expect(header.children[1]?.props).toMatchObject({
      style: { interaction: { disabled: false, focusable: true } },
    });
    expect(header.children[1]?.props.bindings).toBeDefined();
  });

  it.each([20, 40, 80, 120])("keeps filtered records bounded at %i columns", (columns) => {
    const element = grid({ filterQuery: "running", viewportColumns: columns });
    const rendered = requireRender(
      renderNative(element, {
        sessionGeneration: 1n,
        revision: 1n,
        baseRevision: null,
        viewport: { columns, rows: 8 },
      }),
    );

    expect(rendered.cellFrame.cells).toHaveLength(columns * 8);
  });

  it("renders an explicit empty state and disables caller bindings with no enabled rows", () => {
    const element = grid({
      rows: [{ id: "blocked", cells: ["blocked"], disabled: true }],
      bindings: [
        {
          commandId: "jobs.refresh",
          keyboardRoutes: [{ keys: ["r"] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ],
    });

    expect(element.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
    });
    expect(childAt(element, 0).children[0]?.props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      semantics: { state: { disabled: true } },
    });
    expect(childAt(element, 1).props).toMatchObject({
      style: { interaction: { disabled: true, focusable: false } },
      bindings: [expect.objectContaining({ commandId: "data-grid.select", disabled: true })],
    });

    const empty = grid({ rows: [] });
    expect(childAt(empty, 1).props).toMatchObject({
      text: "no rows",
      style: { paint: { foreground: "muted" } },
    });
  });
});
