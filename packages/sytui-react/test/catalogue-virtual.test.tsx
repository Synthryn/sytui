import { StrictMode, Suspense, use, useLayoutEffect, useState, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { SelectionController, VirtualizationController } from "@sytui/controllers";
import { createElement, lowerSemanticTreeWithMetadata, type UIElement } from "@sytui/jsx";
import * as Native from "@sytui/ui";
import * as UI from "@sytui/react";

function scene(element: UIElement, columns = 80) {
  const result = lowerSemanticTreeWithMetadata(element, {
    baseRevision: null,
    focusedNodeId: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns, rows: 24 },
  });
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value.scene;
}
function normalized(element: UIElement, columns = 80): unknown {
  const projected = scene(element, columns);
  const ids = new Map(projected.nodes.map((node, index) => [node.id, index]));
  return projected.nodes.map(({ id: _id, children, bindings, semantics, ...node }, index) => ({
    ...node,
    children: children.map((id) => ids.get(id)),
    bindings: bindings.map(({ actionId: _actionId, ...binding }, bindingIndex) => ({
      ...binding,
      actionId: `${index}:${bindingIndex}`,
    })),
    semantics:
      semantics === null
        ? null
        : {
            ...semantics,
            relationships: semantics.relationships.map((id) => ids.get(id) ?? id),
          },
  }));
}
const columns = [{ id: "name", label: "Name", width: "content" as const }];
const source = (count: number) => ({
  count,
  getKey: (index: number) => `row-${index}`,
  getItem: (index: number) => `Item ${index}`,
  findIndex: (key: string) => Number(key.slice(4)),
});
const makeSource = (requests: Omit<Native.DataGridQuery, "signal">[]): Native.DataGridSource =>
  Native.createDataGridSource({
    count: 100_000,
    query: ({ signal: _signal, ...query }) => {
      requests.push(query);
      return {
        totalCount: 100_000,
        start: 50,
        activeIndex: 51,
        rows: [
          { id: "a", cells: ["Alpha"] },
          { id: "b", cells: ["Beta"] },
        ],
      };
    },
  });

describe("committed virtual collections", () => {
  it("keeps separator-containing row keys distinct from array child paths", async () => {
    const root = UI.createRoot();
    const first = vi.fn<UI.UIActionHandler>();
    const second = vi.fn<UI.UIActionHandler>();
    const options = {
      source: {
        count: 2,
        getKey: (index: number) => (index === 0 ? "a" : "a/0"),
        getItem: (index: number) => (index === 0 ? "First" : "Second"),
      },
      viewport: { rows: 2, columns: 80 },
      overscan: 0,
    };
    const render = (callbacks: boolean) =>
      root.render(
        <UI.VirtualizedList
          {...options}
          renderItem={(item) =>
            item === "First" ? (
              [
                <UI.Button
                  key="first"
                  id={701n}
                  label={item}
                  onAction={callbacks ? first : undefined}
                />,
              ]
            ) : (
              <UI.Button id={702n} label={item} onAction={callbacks ? second : undefined} />
            )
          }
        />,
      );
    try {
      render(false);
      const native = Native.VirtualizedList({
        ...options,
        renderItem: (item) =>
          item === "First"
            ? [Native.Button({ id: 701n, label: item })]
            : Native.Button({ id: 702n, label: item }),
      });
      const actual = root.source.element.children[0];
      if (actual === undefined) throw new Error("missing virtual list");
      expect(normalized(actual)).toEqual(normalized(native));
      render(true);
      const projected = scene(root.source.element);
      for (const id of ["701", "702"]) {
        await expect(
          root.actionRegistry.dispatch(projected, id, { kind: "keyboard", key: "Enter" }),
        ).resolves.toMatchObject({ ok: true });
      }
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);
    } finally {
      root.unmount();
    }
  });

  it.each([
    { rich: false, actionIds: [], calls: 0 },
    { rich: true, actionIds: ["711", "712"], calls: 1 },
  ])(
    "matches native duplicate row fallback with distinct cells and actions (rich=$rich)",
    async ({ rich, actionIds, calls }) => {
      const root = UI.createRoot();
      const first = vi.fn<UI.UIActionHandler>();
      const second = vi.fn<UI.UIActionHandler>();
      const props = {
        id: "duplicates",
        columns,
        rows: [
          { id: "same", cells: ["First"] },
          { id: "same", cells: ["Second"] },
        ],
        viewportColumns: 80,
      };
      const render = (callbacks: boolean) =>
        root.render(
          <UI.DataGrid
            {...props}
            renderCell={(value, context) =>
              rich ? (
                <UI.Button
                  id={context.rowIndex === 0 ? 711n : 712n}
                  label={typeof value === "string" ? value : ""}
                  onAction={callbacks ? (context.rowIndex === 0 ? first : second) : undefined}
                />
              ) : typeof value === "string" ? (
                value
              ) : (
                ""
              )
            }
          />,
        );
      try {
        render(false);
        const native = Native.DataGrid({
          ...props,
          renderCell: (value, context) =>
            rich
              ? Native.Button({
                  id: context.rowIndex === 0 ? 711n : 712n,
                  label: typeof value === "string" ? value : "",
                })
              : typeof value === "string"
                ? value
                : "",
        });
        const actual = root.source.element.children[0];
        if (actual === undefined) throw new Error("missing grid");
        expect(normalized(actual)).toEqual(normalized(native));
        render(true);
        const projected = scene(root.source.element);
        for (const id of actionIds) {
          await expect(
            root.actionRegistry.dispatch(projected, id, { kind: "keyboard", key: "Enter" }),
          ).resolves.toMatchObject({ ok: true });
        }
        expect(first).toHaveBeenCalledTimes(calls);
        expect(second).toHaveBeenCalledTimes(calls);
      } finally {
        root.unmount();
      }
    },
  );

  it("matches native windowing, selection reveal, primitive and rich cells at narrow and wide widths", () => {
    const root = UI.createRoot();
    try {
      for (const rich of [false, true]) {
        const controller = new VirtualizationController({
          itemCount: 100,
          viewportSize: 3,
          overscan: 1,
        });
        const nativeController = new VirtualizationController({
          itemCount: 100,
          viewportSize: 3,
          overscan: 1,
        });
        const options = {
          source: source(100),
          viewport: { rows: 3, columns: 80 },
          overscan: 1,
          activeId: "row-70",
          selectedId: "row-70",
          selectionAnchorId: "row-69",
        };
        root.render(
          <StrictMode>
            <UI.VirtualizedList
              {...options}
              controller={controller}
              renderItem={(item) => (rich ? <text>{item}</text> : item)}
            />
          </StrictMode>,
        );
        const native = Native.VirtualizedList({
          ...options,
          controller: nativeController,
          renderItem: (item) => (rich ? createElement("text", { text: item }) : item),
        });
        expect(controller.snapshot).toEqual(nativeController.snapshot);
        expect(
          scene(native).nodes.filter((node) => node.semantics?.role === "listitem").length,
        ).toBeGreaterThan(0);
        const actual = root.source.element.children[0];
        if (actual === undefined) throw new Error("missing virtual list");
        for (const width of [20, 80])
          expect(normalized(actual, width)).toEqual(normalized(native, width));
      }
      for (const rich of [false, true]) {
        const rows = Array.from({ length: 60 }, (_, index) => ({
          id: `row-${index}`,
          cells: [`Item ${index}`],
        }));
        const props = { columns, rows, selectedId: "row-40", maxMaterializedRows: 4 };
        const model = Native.createDataGridColumnModel({ columns });
        const nativeModel = Native.createDataGridColumnModel({ columns });
        const update = vi.spyOn(model, "update");
        root.render(
          <UI.DataGrid
            {...props}
            columnModel={model}
            renderCell={(_value, context) =>
              rich ? <text>{String(context.row.id)}</text> : String(context.row.id)
            }
          />,
        );
        const native = Native.DataGrid({
          ...props,
          columnModel: nativeModel,
          renderCell: (_value, context) =>
            rich ? createElement("text", { text: String(context.row.id) }) : String(context.row.id),
        });
        expect(update).toHaveBeenCalledTimes(1);
        expect(model.state).toEqual(nativeModel.state);
        const actual = root.source.element.children[0];
        if (actual === undefined) throw new Error("missing grid");
        for (const width of [20, 80])
          expect(normalized(actual, width)).toEqual(normalized(native, width));
      }
    } finally {
      root.unmount();
    }
  });

  it("matches native lazy requests, column-local renderers and filter content without an eager substitute", () => {
    const root = UI.createRoot();
    const reactRequests: Omit<Native.DataGridQuery, "signal">[] = [];
    const nativeRequests: Omit<Native.DataGridQuery, "signal">[] = [];
    const props = {
      maxMaterializedRows: 2,
      queryOffset: 50,
      activeId: "b",
      selectedId: "b",
      filterQuery: "a",
      sortColumnId: "name",
      sortDirection: "descending" as const,
    };
    const global = vi.fn<UI.DataGridCellRenderer>(() => "unused");
    try {
      root.render(
        <UI.DataGrid
          {...props}
          source={makeSource(reactRequests)}
          columns={[
            {
              ...columns[0],
              renderCell: (_value, context) => [
                "cell ",
                <text key="value">{String(context.row.id)}</text>,
              ],
            },
          ]}
          renderCell={global}
          renderFilter={(context) => <text>{String(context.totalRowCount)}</text>}
        />,
      );
      const native = Native.DataGrid({
        ...props,
        source: makeSource(nativeRequests),
        columns: [
          {
            ...columns[0],
            renderCell: (_value, context) => [
              "cell ",
              createElement("text", { text: String(context.row.id) }),
            ],
          },
        ],
        renderCell: () => "unused",
        renderFilter: (context) => createElement("text", { text: String(context.totalRowCount) }),
      });
      const actual = root.source.element.children[0];
      if (actual === undefined) throw new Error("missing lazy grid");
      for (const width of [20, 80, 140])
        expect(normalized(actual, width)).toEqual(normalized(native, width));
      expect(reactRequests).toEqual(nativeRequests);
      expect(reactRequests.length).toBeGreaterThan(0);
      expect(reactRequests[0]).toMatchObject({
        limit: 2,
        offset: 50,
        activeId: "b",
        selectedId: "b",
      });
      expect(global).not.toHaveBeenCalled();
    } finally {
      root.unmount();
    }
  });

  it("queries only committed work and withholds publication until authored content commits", () => {
    const root = UI.createRoot();
    const queries = vi.fn<(request: Native.DataGridQuery) => Native.DataGridQueryResult>(
      (request) => ({
        totalCount: 100,
        start: request.offset ?? 0,
        rows: [{ id: "a", cells: ["Alpha"] }],
      }),
    );
    const lazy = Native.createDataGridSource({ count: 100, query: queries });
    const model = Native.createDataGridColumnModel({ columns });
    const update = vi.spyOn(model, "update");
    const controller = new VirtualizationController({ itemCount: 100, viewportSize: 3 });
    const before = controller.snapshot;
    const { promise } = Promise.withResolvers<never>();
    function Pending(): never {
      return use(promise);
    }
    let contentCommitted = false;
    function Cell(): ReactElement {
      useLayoutEffect(() => {
        contentCommitted = true;
      }, []);
      return <text>Committed</text>;
    }
    const observations: boolean[] = [];
    const unsubscribe = root.subscribe((snapshot) => {
      observations.push(JSON.stringify(scene(snapshot.element)).includes("Committed"));
    });
    try {
      root.render(
        <Suspense fallback={<text>Waiting</text>}>
          <UI.DataGrid
            columns={columns}
            source={lazy}
            columnModel={model}
            renderCell={() => <Cell />}
          />
          <UI.VirtualizedList
            source={source(100)}
            viewport={{ rows: 3, columns: 80 }}
            controller={controller}
            activeId="row-80"
            renderItem={(item) => <text>{item}</text>}
          />
          <Pending />
        </Suspense>,
      );
      expect(queries).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
      expect(controller.snapshot).toEqual(before);
      observations.length = 0;
      root.render(
        <UI.DataGrid
          columns={columns}
          source={lazy}
          columnModel={model}
          viewportColumns={80}
          renderCell={() => <Cell />}
        />,
      );
      expect(queries).toHaveBeenCalledTimes(1);
      expect(update).toHaveBeenCalledTimes(1);
      expect(observations).toEqual([true]);
      expect(contentCommitted).toBe(true);
      expect(JSON.stringify(scene(root.source.element))).toContain("Committed");
    } finally {
      unsubscribe();
      root.unmount();
    }
  });

  it("keeps keyed hook state, host anchors and selection anchors during continuous appends", () => {
    const root = UI.createRoot();
    const mounts = vi.fn<(label: string) => void>();
    const unmounts = vi.fn<(label: string) => void>();
    function Item({ label }: { readonly label: string }): ReactElement {
      const [initial] = useState(label);
      useLayoutEffect(() => {
        mounts(initial);
        return () => {
          unmounts(initial);
        };
      }, [initial]);
      return <text>{initial}</text>;
    }
    const controller = new SelectionController({
      items: Array.from({ length: 20 }, (_, index) => ({
        id: `row-${index}`,
        label: `Item ${index}`,
      })),
      selectedId: "row-5",
    });
    const render = (count: number): void =>
      root.render(
        <>
          <UI.VirtualizedList
            source={source(count)}
            viewport={{ rows: 3, columns: 80 }}
            overscan={0}
            selectionController={controller}
            selectionAnchorId="row-5"
            renderItem={(item) => <Item label={item} />}
          />
          <UI.DataGrid
            columns={columns}
            rows={Array.from({ length: count }, (_, index) => ({
              id: `row-${index}`,
              cells: [`Item ${index}`],
            }))}
            maxMaterializedRows={3}
            activeId="row-5"
            renderCell={(_value, context) => <Item label={String(context.row.id)} />}
          />
        </>,
      );
    try {
      render(20);
      const first = scene(root.source.element);
      const anchor = first.nodes.find(
        (node) => node.semantics?.role === "listitem" && node.semantics.name === "row row-5",
      )?.id;
      expect(anchor).toBeDefined();
      const mounted = mounts.mock.calls.length;
      for (let count = 21; count <= 35; count += 1) {
        render(count);
        expect(controller.snapshot.selectedId).toBe("row-5");
        const projected = scene(root.source.element);
        expect(
          projected.nodes.find(
            (node) => node.semantics?.role === "listitem" && node.semantics.name === "row row-5",
          )?.id,
        ).toBe(anchor);
        expect(mounts).toHaveBeenCalledTimes(mounted);
        expect(unmounts).not.toHaveBeenCalled();
      }
    } finally {
      root.unmount();
    }
  });

  it("dispatches row activation exactly once alongside rich cell actions", async () => {
    const root = UI.createRoot();
    const action = vi.fn<() => void>();
    const rowAction = vi.fn<() => void>();
    const selection = new SelectionController({
      items: [
        { id: "row-0", label: "First" },
        { id: "row-1", label: "Second" },
      ],
    });
    const dispatch = vi.spyOn(selection, "dispatch");
    try {
      root.render(
        <UI.VirtualizedList
          source={source(2)}
          viewport={{ rows: 2, columns: 80 }}
          selectionController={selection}
          onAction={rowAction}
          renderItem={(item) => (
            <UI.Button id={item === "Item 0" ? 101n : 102n} label={item} onAction={action} />
          )}
        />,
      );
      const projected = scene(root.source.element);
      const row = projected.nodes.find((node) => node.semantics?.role === "listitem");
      if (row === undefined) throw new Error("missing row");
      await expect(
        root.actionRegistry.dispatch(projected, row.id, { kind: "keyboard", key: "Enter" }),
      ).resolves.toMatchObject({ ok: true });
      expect(rowAction).toHaveBeenCalledTimes(1);
      expect(dispatch).not.toHaveBeenCalled();
      expect(action).not.toHaveBeenCalled();
      await root.actionRegistry.dispatch(projected, "101", { kind: "keyboard", key: "Enter" });
      expect(action).toHaveBeenCalledTimes(1);
      expect(rowAction).toHaveBeenCalledTimes(1);
      expect(dispatch).not.toHaveBeenCalled();
    } finally {
      root.unmount();
    }
  });

  it("dispatches grid row and nested cell keyboard and pointer activation once", async () => {
    const root = UI.createRoot();
    const rowAction = vi.fn<UI.UIActionHandler>();
    const cellAction = vi.fn<UI.UIActionHandler>();
    try {
      root.render(
        <UI.DataGrid
          columns={columns}
          rows={[{ id: "a", cells: ["Alpha"] }]}
          onAction={rowAction}
          renderCell={() => <UI.Button id={201n} label="Cell" onAction={cellAction} />}
        />,
      );
      const projected = scene(root.source.element);
      const row = projected.nodes.find(
        (node) => node.semantics?.role === "row" && node.bindings.length > 0,
      );
      if (row === undefined) throw new Error("missing actionable grid row");
      for (const input of [
        { kind: "keyboard", key: "Enter" },
        { kind: "pointer", gesture: "activate", button: "primary" },
      ] as const) {
        await expect(root.actionRegistry.dispatch(projected, row.id, input)).resolves.toMatchObject(
          { ok: true },
        );
        await expect(root.actionRegistry.dispatch(projected, "201", input)).resolves.toMatchObject({
          ok: true,
        });
      }
      expect(rowAction).toHaveBeenCalledTimes(2);
      expect(cellAction).toHaveBeenCalledTimes(2);
    } finally {
      root.unmount();
    }
  });
});
