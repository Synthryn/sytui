import { describe, expect, it } from "vitest";

import {
  createVirtualizedList,
  VirtualizedList,
  type VirtualizedListOptions,
} from "../src/virtualized-list.ts";
import { Text } from "../src/controls.ts";
import { MAX_SCROLL_OFFSET, ScrollArea } from "../src/scroll-area.ts";
import { SelectionController, VirtualizationController } from "@sytui/controllers";
import { type VirtualListDataSource, type VirtualListResult } from "@sytui/core";
import { lowerSemanticTree, type UIElement } from "@sytui/jsx";
import type { SceneSnapshot } from "@sytui/spec";
import { type NativeRendered, renderNative, requireRender } from "./helpers.ts";

interface SourceCalls {
  key: number;
  item: number;
}

function source(count: number, calls: SourceCalls, prefix = "row"): VirtualListDataSource<string> {
  return {
    count,
    getKey: (index) => {
      calls.key += 1;
      return `${prefix}-${index}`;
    },
    getItem: (index) => {
      calls.item += 1;
      return `${prefix} ${index}`;
    },
  };
}

function requireValue<Value>(result: VirtualListResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function projectSurface(element: UIElement): SceneSnapshot {
  return projectSurfaceAt(element, { columns: 80, rows: 24 });
}

function projectSurfaceAt(
  element: UIElement,
  viewport: { columns: number; rows: number },
): SceneSnapshot {
  const scene = lowerSemanticTree(element, {
    sessionGeneration: 1n,
    revision: 1n,
    baseRevision: null,
    viewport,
  });
  if (!scene.ok) throw new Error(scene.error.code);
  return scene.value;
}

interface RenderedSurface {
  readonly scene: SceneSnapshot;
  readonly result: NativeRendered["result"];
}

function renderSurface(
  element: UIElement,
  viewport: { columns: number; rows: number },
): RenderedSurface {
  const rendered = renderNative(element, { viewport });
  return { scene: rendered.value.scene, result: rendered.value.result };
}

function renderShape(surface: RenderedSurface): {
  readonly frameHash: string;
  readonly columns: number;
  readonly rows: number;
  readonly cells: number;
  readonly spans: number;
  readonly sceneNodes: number;
  readonly listItems: number;
} {
  return {
    frameHash: surface.result.frame.frameHash,
    columns: surface.result.frame.columns,
    rows: surface.result.frame.rows,
    cells: surface.result.frame.cells.length,
    spans: surface.result.frame.spans.length,
    sceneNodes: surface.scene.nodes.length,
    listItems: surface.scene.nodes.filter((node) => node.semantics?.role === "listitem").length,
  };
}

function fixedLayoutHeights(scene: SceneSnapshot): number[] {
  const values: number[] = [];
  for (const node of scene.nodes) {
    const height = node.style.layout.height;
    if (height.kind === "cells") values.push(height.value);
  }
  return values;
}

function firstVisiblePlacement(
  surface: RenderedSurface,
  index: number,
): RenderedSurface["result"]["layout"]["placements"][number] | undefined {
  const node = surface.scene.nodes.find(
    (candidate) =>
      candidate.semantics?.role === "listitem" && candidate.semantics.value === String(index),
  );
  return surface.result.layout.placements.find((placement) => placement.id === node?.id);
}

function requireScrollViewport(scene: SceneSnapshot): SceneSnapshot["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.kind === "ScrollArea");
  if (node === undefined) throw new Error("missing scroll viewport");
  return node;
}

function expectBoundedRender(surface: RenderedSurface, rowLimit: number): void {
  const shape = renderShape(surface);
  expect(shape.listItems).toBeLessThanOrEqual(rowLimit);
  expect(shape.sceneNodes).toBeLessThanOrEqual(32 + rowLimit * 3);
  expect(shape.cells).toBe(shape.columns * shape.rows);
}

function options(
  dataSource: VirtualListDataSource<string>,
  renderCount?: { value: number },
): VirtualizedListOptions<string> {
  return {
    id: "virtualized-results",
    source: dataSource,
    viewport: { columns: 80, rows: 8 },
    overscan: 2,
    label: "results",
    renderItem: (item, context) => {
      if (renderCount !== undefined) renderCount.value += 1;
      return Text({ text: `${context.row.index}:${item}` });
    },
  };
}

describe("VirtualizedList", () => {
  it("keeps 10,000 rows bounded through canonical render paths", () => {
    const calls = { key: 0, item: 0 };
    const renderedRows = { value: 0 };
    const model = createVirtualizedList(options(source(10_000, calls), renderedRows));

    const initial = renderSurface(model.render(), model.list.viewport);
    expectBoundedRender(initial, 10);
    expect(renderShape(initial).listItems).toBe(10);
    expect(calls).toEqual({ key: 10, item: 10 });
    expect(renderedRows.value).toBe(10);
    const list = initial.scene.nodes.find((node) => node.semantics?.role === "list");
    expect(list?.semantics?.relationships).toHaveLength(8);

    const initialRepeat = renderSurface(model.render(), model.list.viewport);
    expect(renderShape(initialRepeat)).toEqual(renderShape(initial));
    expect(calls).toEqual({ key: 10, item: 10 });
    expect(renderedRows.value).toBe(20);

    requireValue(model.scrollTo(5_000));
    const far = renderSurface(model.render(), model.list.viewport);
    expectBoundedRender(far, 12);
    expect(renderShape(far).listItems).toBe(12);
    expect(calls).toEqual({ key: 22, item: 22 });

    requireValue(model.resize({ columns: 40, rows: 4 }));
    const resized = renderSurface(model.render(), model.list.viewport);
    expectBoundedRender(resized, 8);
    expect(renderShape(resized)).toMatchObject({ columns: 40, rows: 4, listItems: 8 });
    expect(calls).toEqual({ key: 30, item: 30 });

    const replacementCalls = { key: 0, item: 0 };
    requireValue(model.update(source(10_000, replacementCalls, "next")));
    const updated = renderSurface(model.render(), model.list.viewport);
    expectBoundedRender(updated, 8);
    expect(renderShape(updated).listItems).toBe(8);
    expect(replacementCalls).toEqual({ key: 8, item: 8 });
  });

  it("materializes a bounded window from 10,000 lazy records", () => {
    const calls = { key: 0, item: 0 };
    const renderedRows = { value: 0 };
    const model = createVirtualizedList(options(source(10_000, calls), renderedRows));

    const initial = requireValue(model.materialize());
    expect(initial.totalCount).toBe(10_000);
    expect(initial.rows).toHaveLength(10);
    expect(initial.start).toBe(0);
    expect(initial.end).toBe(10);
    expect(calls).toEqual({ key: 10, item: 10 });

    const surface = model.render();
    expect(surface.kind).toBe("view");
    expect(renderedRows.value).toBe(10);

    const scrolled = requireValue(model.scrollTo(5_000));
    expect(scrolled.visibleStart).toBe(5_000);
    expect(scrolled.rows).toHaveLength(12);
    expect(calls.key).toBeLessThanOrEqual(22);
    expect(calls.item).toBeLessThanOrEqual(22);
  });

  it("keeps selection and focus attached to stable keys after a source reorder", () => {
    let records = Array.from({ length: 100 }, (_, index) => ({
      id: `row-${index}`,
      value: index,
    }));
    const selection = new SelectionController({
      items: records.map((record) => ({ id: record.id, label: record.id })),
      selectedId: "row-40",
    });
    const model = createVirtualizedList({
      id: "stable-virtual-list",
      source: {
        count: records.length,
        getKey: (index) => (records[index] as { readonly id: string }).id,
        getItem: (index) => (records[index] as { readonly value: number }).value,
        findIndex: (key) => records.findIndex((record) => record.id === key),
      },
      viewport: { columns: 80, rows: 4 },
      overscan: 1,
      controller: selection,
      renderItem: (item) => Text({ text: String(item) }),
    });

    const initial = requireValue(model.materialize());
    expect(initial.rows.some((row) => row.key === "row-40")).toBe(true);

    records = [...records.slice(0, 20), ...records.slice(20).toReversed()];
    expect(
      selection.setItems(records.map((record) => ({ id: record.id, label: record.id }))),
    ).toMatchObject({ ok: true });
    const updated = requireValue(
      model.update({
        count: records.length,
        getKey: (index) => (records[index] as { readonly id: string }).id,
        getItem: (index) => (records[index] as { readonly value: number }).value,
        findIndex: (key) => records.findIndex((record) => record.id === key),
      }),
    );

    expect(updated.rows.some((row) => row.key === "row-40")).toBe(true);
    const scene = projectSurface(model.render());
    const row = scene.nodes
      .filter((node) => node.semantics?.role === "listitem")
      .find((node) => node.semantics?.name === "row row-40");
    expect(row?.semantics?.state).toMatchObject({ selected: true });
    expect(row?.style.interaction.focusable).toBe(true);
  });

  it("keeps the core window coherent through scroll, resize, and source replacement", () => {
    const calls = { key: 0, item: 0 };
    const model = createVirtualizedList(options(source(10_000, calls)));

    const scrolled = requireValue(model.scrollTo(500));
    expect(scrolled.start).toBe(498);
    expect(scrolled.end).toBe(510);

    const resized = requireValue(model.resize({ columns: 40, rows: 4 }));
    expect(resized.viewport).toEqual({ columns: 40, rows: 4 });
    expect(resized.visibleStart).toBe(500);
    expect(resized.start).toBe(498);
    expect(resized.end).toBe(506);

    const replacementCalls = { key: 0, item: 0 };
    const replaced = requireValue(model.update(source(10_000, replacementCalls, "next")));
    expect(replaced.invalidationReason).toBe("data");
    expect(replaced.rows[0]?.key).toBe("next-498");
    expect(replacementCalls.key).toBe(8);
    expect(replacementCalls.item).toBe(8);
  });

  it("rejects a resize that would exceed the UI materialization cap", () => {
    const model = createVirtualizedList(options(source(10_000, { key: 0, item: 0 })));
    const before = model.list.viewport;

    expect(model.resize({ columns: 80, rows: 513 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(model.list.viewport).toBe(before);
    expect(model.render().props).toMatchObject({
      semantics: {
        role: "status",
        value: "virtualized list update rejected",
      },
    });
  });

  it("clears a rejected resize after the next synchronized resize", () => {
    const controller = new VirtualizationController({
      itemCount: 10_000,
      viewportSize: 8,
      overscan: 2,
    });
    const updates: bigint[] = [];
    const subscriberRenders: SceneSnapshot[] = [];
    const model = createVirtualizedList({
      ...options(source(10_000, { key: 0, item: 0 })),
      controller,
    });
    const unsubscribe = controller.subscribe((snapshot) => {
      updates.push(snapshot.revision);
      subscriberRenders.push(projectSurfaceAt(model.render(), model.list.viewport));
    });
    const initial = requireValue(model.materialize());
    const controllerRevision = controller.snapshot.revision;

    expect(model.resize({ columns: 80, rows: 513 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(model.render().props).toMatchObject({
      semantics: { role: "status", value: "virtualized list update rejected" },
    });

    const recovered = requireValue(model.resize({ columns: 40, rows: 4 }));
    expect(recovered).toMatchObject({
      viewport: { columns: 40, rows: 4 },
      revision: initial.revision + 1n,
      invalidationEpoch: initial.invalidationEpoch + 1n,
      invalidationReason: "resize",
    });
    expect(controller.snapshot.revision).toBe(controllerRevision + 1n);
    expect(updates).toEqual([controllerRevision + 1n]);

    const resumed = projectSurfaceAt(model.render(), model.list.viewport);
    expect(resumed.nodes.find((node) => node.semantics?.role === "list")?.semantics?.value).toBe(
      "1-4 of 10000",
    );
    expect(resumed.nodes.filter((node) => node.semantics?.role === "listitem")).toHaveLength(6);
    expect(subscriberRenders).toHaveLength(1);
    expect(
      subscriberRenders[0]?.nodes.find((node) => node.semantics?.role === "list")?.semantics?.value,
    ).toBe("1-4 of 10000");
    expect(
      subscriberRenders[0]?.nodes.filter((node) => node.semantics?.role === "listitem"),
    ).toHaveLength(6);

    expect(model.resize({ columns: 40, rows: 513 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(model.list.viewport).toEqual({ columns: 40, rows: 4 });
    expect(model.render().props).toMatchObject({
      semantics: { role: "status", value: "virtualized list update rejected" },
    });
    expect(updates).toEqual([controllerRevision + 1n]);
    unsubscribe();
  });

  it("retains the rejected surface when a controller refuses the recovery resize", () => {
    const controller = new VirtualizationController({
      itemCount: 10_000,
      viewportSize: 8,
      overscan: 2,
    });
    const model = createVirtualizedList({
      ...options(source(10_000, { key: 0, item: 0 })),
      controller,
    });

    expect(model.resize({ columns: 80, rows: 513 })).toMatchObject({ ok: false });
    expect(controller.dispose()).toMatchObject({ ok: true });
    expect(model.resize({ columns: 40, rows: 4 })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(model.render().props).toMatchObject({
      semantics: { role: "status", value: "virtualized list update rejected" },
    });
  });

  it("renders an actionable diagnostic after a controller rejects a source update", () => {
    const controller = new VirtualizationController({
      itemCount: 100,
      viewportSize: 8,
      overscan: 2,
    });
    const model = createVirtualizedList({
      ...options(source(100, { key: 0, item: 0 })),
      controller,
    });

    expect(model.update(source(99, { key: 0, item: 0 }))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(model.render().props).toMatchObject({
      semantics: {
        role: "status",
        value: "virtualized list update rejected",
      },
    });
    expect(model.render().props.semantics).toMatchObject({
      description: "repair the virtualization controller for virtualization.update and retry",
    });
  });

  it("scrolls valid sources beyond the controller item bound", () => {
    const model = createVirtualizedList(options(source(65_537, { key: 0, item: 0 })));

    const scrolled = requireValue(model.scrollTo(1_000));

    expect(model.controller).toBeUndefined();
    expect(scrolled.offset).toBe(1_000);
    expect(scrolled.visibleStart).toBe(1_000);
  });

  it("keeps keyboard and pointer dispatch operational beyond the controller bound", () => {
    const model = createVirtualizedList(options(source(65_544, { key: 0, item: 0 })));

    requireValue(model.dispatch({ kind: "keyboard", key: "ArrowDown" }));
    const pointer = requireValue(
      model.dispatch({ kind: "pointer", gesture: "scroll", delta: 65_535 }),
    );

    expect(model.controller).toBeUndefined();
    expect(pointer.offset).toBe(65_536);
    expect(pointer.visibleStart).toBe(65_536);

    const rendered = renderSurface(model.render(), model.list.viewport);
    const viewport = rendered.scene.nodes.find((node) => node.kind === "ScrollArea");
    expect(viewport?.props).toMatchObject({ offsetRow: 2 });
    expect(viewport?.semantics?.value).toBe("row 65536");
    expectBoundedRender(rendered, 12);
    expect(firstVisiblePlacement(rendered, pointer.visibleStart)?.rect).toMatchObject({
      y: 0,
      height: 1,
    });
  });

  it("shares virtualization scroll commands across keyboard and pointer routes", () => {
    const calls = { key: 0, item: 0 };
    const keyboardController = new VirtualizationController({
      itemCount: 10_000,
      viewportSize: 8,
      overscan: 2,
    });
    const keyboardModel = createVirtualizedList({
      ...options(source(10_000, calls)),
      controller: keyboardController,
    });
    const keyboard = requireValue(keyboardModel.dispatch({ kind: "keyboard", key: "ArrowDown" }));
    expect(keyboard.offset).toBe(1);

    const pointerController = new VirtualizationController({
      itemCount: 10_000,
      viewportSize: 8,
      overscan: 2,
    });
    const pointerModel = createVirtualizedList({
      ...options(source(10_000, calls)),
      controller: pointerController,
    });
    const pointer = requireValue(
      pointerModel.dispatch({ kind: "pointer", gesture: "scroll", delta: 1 }),
    );
    expect(pointer.offset).toBe(1);

    const scene = projectSurface(keyboardModel.render());
    const binding = scene.nodes.find((node) =>
      node.bindings.some((candidate) => candidate.commandId === "virtualization.scroll"),
    );
    expect(binding?.bindings[0]).toMatchObject({
      commandId: "virtualization.scroll",
      keyboardRoutes: [{ keys: ["ArrowUp"] }, { keys: ["ArrowDown"] }],
      pointerRoutes: [{ gesture: "scroll", button: null }],
    });
  });

  it("keeps structural rows out of the focus order", () => {
    const model = createVirtualizedList(options(source(100, { key: 0, item: 0 })));
    const rendered = renderNative(model.render(), {
      sessionGeneration: 1n,
      revision: 1n,
      baseRevision: null,
      viewport: model.list.viewport,
    });
    const value = requireRender(rendered);
    const rows = value.scene.nodes.filter((node) => node.semantics?.role === "listitem");
    const viewport = requireScrollViewport(value.scene);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.filter((node) => node.style.interaction.focusable)).toHaveLength(0);
    expect(viewport.style.interaction.focusable).toBe(true);
    expect(value.interaction.focusOrder).toEqual([BigInt(viewport.id)]);
  });

  it("projects multi-cell row offsets into the scroll-area scene", () => {
    const model = createVirtualizedList({
      ...options(source(100, { key: 0, item: 0 })),
      rowHeight: 2,
    });
    requireValue(model.scrollTo(3));

    const scene = projectSurface(model.render());
    const viewport = scene.nodes.find((node) => node.kind === "ScrollArea");

    expect(viewport?.props).toMatchObject({ kind: "scroll-area", offsetRow: 6 });
    expect(viewport?.semantics?.value).toBe("row 6");
  });

  it.each([32_768, 65_536, 1_000_000])(
    "preserves contract-valid scroll offsets at %i cells",
    (offsetRow) => {
      const scene = projectSurface(
        ScrollArea({
          label: "activity",
          offsetRow,
          children: Text({ text: "activity" }),
        }),
      );
      const viewport = scene.nodes.find((node) => node.kind === "ScrollArea");

      expect(viewport?.props).toMatchObject({ offsetRow });
      expect(viewport?.semantics?.value).toBe(`row ${offsetRow}`);
    },
  );

  it("clamps invalid scroll offsets before scene admission", () => {
    const negative = projectSurface(
      ScrollArea({ offsetRow: -1, children: Text({ text: "activity" }) }),
    );
    const oversized = projectSurface(
      ScrollArea({ offsetRow: Number.MAX_SAFE_INTEGER, children: Text({ text: "activity" }) }),
    );

    expect(negative.nodes.find((node) => node.kind === "ScrollArea")?.props).toMatchObject({
      offsetRow: 0,
    });
    expect(oversized.nodes.find((node) => node.kind === "ScrollArea")?.props).toMatchObject({
      offsetRow: MAX_SCROLL_OFFSET,
    });
  });

  it("keeps disabled scroll surfaces inert", () => {
    const scene = projectSurface(
      ScrollArea({
        label: "activity",
        style: { interaction: { disabled: true } },
        children: Text({ text: "activity" }),
      }),
    );
    const viewport = scene.nodes.find((node) => node.kind === "ScrollArea");

    expect(viewport?.style.interaction).toMatchObject({ disabled: true, focusable: false });
    expect(viewport?.bindings).toEqual(
      expect.arrayContaining([expect.objectContaining({ disabled: true })]),
    );
  });

  it("keeps high offsets renderable with the maximum logical overscan", () => {
    const model = createVirtualizedList({
      ...options(source(1_000_000, { key: 0, item: 0 })),
      overscan: 1_024,
    });
    requireValue(model.scrollTo(65_536));

    // Projecting the maximum-window boundary avoids rasterizing hundreds of
    // rows here; canonical frame rendering is covered by the smaller windows.
    const scene = projectSurfaceAt(model.render(), model.list.viewport);
    const viewport = requireScrollViewport(scene);

    expect(viewport.props).toMatchObject({ offsetRow: 252 });
    expect(
      scene.nodes.filter((node) => node.semantics?.role === "listitem").length,
    ).toBeLessThanOrEqual(512);
    expect(scene.nodes.length).toBeLessThan(2_100);
    expect(
      scene.nodes
        .filter((node) => node.semantics?.role === "listitem")
        .map((node) => node.semantics?.value),
    ).toContain("65536");
  });

  it.each([
    { itemOffset: 16_384, rowHeight: 2, sceneOffset: 32_768, cellOffset: 32_768 },
    { itemOffset: 500_000, rowHeight: 2, sceneOffset: 4, cellOffset: 1_000_000 },
    { itemOffset: 500_001, rowHeight: 2, sceneOffset: 4, cellOffset: 1_000_002 },
    { itemOffset: 500_000, rowHeight: 3, sceneOffset: 6, cellOffset: 1_500_000 },
    { itemOffset: 500_000, rowHeight: 1_024, sceneOffset: 2_048, cellOffset: 512_000_000 },
    { itemOffset: 999_992, rowHeight: 1, sceneOffset: 2, cellOffset: 999_992 },
  ])(
    "keeps high logical offsets bounded at item offset $itemOffset with row height $rowHeight",
    ({ itemOffset, rowHeight, sceneOffset, cellOffset }) => {
      const model = createVirtualizedList({
        ...options(source(1_000_000, { key: 0, item: 0 })),
        rowHeight,
      });
      const window = requireValue(model.scrollTo(itemOffset));
      const rendered = renderSurface(model.render(), model.list.viewport);
      const viewport = requireScrollViewport(rendered.scene);

      expect(model.controller).toBeUndefined();
      expect(window.offset).toBe(itemOffset);
      expect(window.rows[0]?.offset).toBe(window.start * rowHeight);
      expect(viewport.props).toMatchObject({ offsetRow: sceneOffset });
      expect(viewport.semantics?.value).toBe(`row ${cellOffset}`);
      expectBoundedRender(rendered, 12);
      const fixedHeights = fixedLayoutHeights(rendered.scene);
      expect(fixedHeights.length).toBeGreaterThan(0);
      expect(Math.max(...fixedHeights)).toBeLessThanOrEqual(32_768);
      expect(rendered.scene.nodes.length).toBeLessThan(128);
      expect(firstVisiblePlacement(rendered, window.visibleStart)?.rect).toMatchObject({
        y: 0,
        height: rowHeight,
      });
    },
  );

  it("renders useful empty and failure states instead of throwing on malformed sources", () => {
    const empty = VirtualizedList({
      ...options({ count: 0, getKey: () => "unused", getItem: () => "unused" }),
      emptyLabel: "nothing matched",
    });
    expect(empty.props).toMatchObject({
      semantics: { role: "status", value: "nothing matched" },
    });

    const malformed = VirtualizedList(
      options({
        count: 1,
        getKey: () => "bad\nkey",
        getItem: () => "bad",
      }),
    );
    expect(malformed.props).toMatchObject({
      semantics: { role: "status", value: "unable to render virtualized list" },
    });

    const invalidCount = VirtualizedList(
      options({
        count: -1,
        getKey: () => "bad",
        getItem: () => "bad",
      }),
    );
    expect(invalidCount.props).toMatchObject({ semantics: { role: "status" } });
  });

  it.each([
    { rows: 513, rowHeight: 1 },
    { rows: 1_026, rowHeight: 2 },
  ])("fails closed before materializing an oversized viewport", ({ rows, rowHeight }) => {
    const calls = { key: 0, item: 0 };
    const surface = VirtualizedList({
      ...options(source(10_000, calls)),
      viewport: { columns: 80, rows },
      rowHeight,
    });

    expect(surface.props).toMatchObject({
      semantics: { role: "status", value: "unable to render virtualized list" },
    });
    expect(calls).toEqual({ key: 0, item: 0 });
  });

  it("does not materialize source records when a row renderer fails", () => {
    const calls = { key: 0, item: 0 };
    const model = createVirtualizedList({
      ...options(source(10_000, calls)),
      renderItem: (): UIElement => {
        throw new Error("row failed");
      },
    });
    const surface = model.render();
    expect(surface.props).toMatchObject({ semantics: { role: "status" } });
    expect(calls.item).toBe(10);
  });
});
