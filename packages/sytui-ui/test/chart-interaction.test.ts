import { describe, expect, it } from "vitest";

import { renderNative, requireRender } from "./helpers.ts";
import { Chart } from "../src/catalogue/chart.ts";
import { dispatchControllerAction } from "../src/controllers.ts";
import { chartInteractionIndexForAction } from "../src/chart-action-support.ts";
import { collectionActionIdForNode } from "../src/component-utils.ts";
import { Stack } from "../src/layout.ts";
import {
  ChartInteractionController,
  createChartInteractionModel,
  createChartTooltipState,
  moveChartFocus,
  nearestChartDatum,
  resolveChartPointer,
  type ChartInteractionDatum,
} from "../src/catalogue/chart-interaction.ts";
import { normalizeChart } from "../src/catalogue/chart-model.ts";
import { chartTooltipForMode } from "../src/catalogue/chart-interaction-render.ts";
import { TooltipTimingController, type TooltipTimingListener } from "../src/tooltip.ts";
import {
  lowerSemanticTree,
  CustomPaint,
  View,
  type UIActionContext,
  type UIElement,
  type UIPropValue,
} from "@sytui/jsx";
import type { CustomPaintNode } from "@sytui/core";

type ChartTestMode = "legacy" | "forced" | "paint";
const CHART_EDGE_CASES: readonly (readonly [ChartTestMode, string])[] = [
  ["legacy", "top-left"],
  ["legacy", "top-right"],
  ["legacy", "bottom-left"],
  ["legacy", "bottom-right"],
  ["forced", "top-left"],
  ["forced", "top-right"],
  ["forced", "bottom-left"],
  ["forced", "bottom-right"],
  ["paint", "top-left"],
  ["paint", "top-right"],
  ["paint", "bottom-left"],
  ["paint", "bottom-right"],
];

function model() {
  return normalizeChart([
    {
      id: "usage",
      kind: "line",
      points: [
        { id: "one", label: "one", x: 0, value: 1 },
        { id: "two", label: "two", x: 1, value: 2 },
        { id: "disabled", label: "disabled", x: 2, value: 3, disabled: true },
      ],
    },
  ]);
}

function datumAt(
  modelValue: ReturnType<typeof createChartInteractionModel>,
  id: string,
): ChartInteractionDatum {
  const datum = modelValue.datums.find((candidate) => candidate.id === id);
  if (datum === undefined) throw new Error(`missing datum ${id}`);
  return datum;
}

class TrackingTooltipTimingController extends TooltipTimingController {
  notifications = 0;
  unsubscriptions = 0;

  override subscribe(listener: TooltipTimingListener): () => void {
    const unsubscribe = super.subscribe((snapshot) => {
      this.notifications += 1;
      listener(snapshot);
    });
    return () => {
      this.unsubscriptions += 1;
      unsubscribe();
    };
  }
}

describe("chart interaction", () => {
  it("projects one roving focus stop and pointer routes onto legacy datum rows", () => {
    const chart = Chart({
      columns: 20,
      id: "usage",
      points: [
        { id: "one", label: "one", value: 1 },
        { id: "two", label: "two", value: 2 },
      ],
    });
    expect(chart.children[0]?.props.style).toMatchObject({ interaction: { focusable: true } });
    expect(chart.children[1]?.props.style).toMatchObject({ interaction: { focusable: false } });
    expect(chart.children[0]?.props.bindings).toMatchObject([
      { pointerRoutes: [{ gesture: "activate", button: "primary" }] },
    ]);
    expect(chart.children[1]?.props.bindings).toMatchObject([
      { pointerRoutes: [{ gesture: "activate", button: "primary" }] },
    ]);
  });

  it("keeps forced-cell and disabled charts bounded and non-stealing", () => {
    const forced = Chart({
      columns: 8,
      forceCell: true,
      id: "forced",
      points: [{ id: "one", label: "one", value: 1 }],
    });
    const disabled = Chart({
      columns: 8,
      disabled: true,
      id: "disabled",
      points: [{ id: "one", label: "one", value: 1 }],
    });
    const passive = Chart({
      columns: 8,
      forceCell: true,
      id: "passive",
      interactive: false,
      points: [{ id: "one", label: "one", value: 1 }],
    });

    expect(forced.props.style).toMatchObject({ interaction: { focusable: true } });
    expect(JSON.stringify(forced.props.bindings)).toContain("chart.inspect");
    expect(disabled.props.style).toMatchObject({
      interaction: { disabled: true, focusable: false },
    });
    expect(disabled.children[0]?.props.style).toMatchObject({
      interaction: { disabled: true, focusable: false },
    });
    expect(passive.props.style).toMatchObject({ interaction: { focusable: false } });
    expect(passive.props.bindings).toBeUndefined();
  });

  it("shares one bounded datum model across focus and pointer resolution", () => {
    const interaction = createChartInteractionModel(model(), {
      height: 8,
      valueSuffix: "%",
      width: 20,
    });
    const first = datumAt(interaction, "one");
    const second = datumAt(interaction, "two");

    expect(interaction.focusOrder).toEqual(["one", "two"]);
    expect(interaction.datums).toHaveLength(3);
    expect(datumAt(interaction, "disabled")).toMatchObject({ disabled: true, valueText: "3%" });
    expect(
      resolveChartPointer(
        interaction,
        interaction.geometry.plot.left,
        interaction.geometry.plot.bottom,
      ),
    ).toBe(first);
    expect(
      nearestChartDatum(
        interaction,
        interaction.geometry.plot.left + Math.round((interaction.geometry.plot.width - 1) / 2),
        interaction.geometry.plot.top + Math.round((interaction.geometry.plot.height - 1) / 2),
      ),
    ).toBe(second);
    expect(moveChartFocus(interaction, first.id, 1)?.id).toBe(second.id);
    expect(moveChartFocus(interaction, second.id, 1)?.id).toBe(second.id);
  });

  it("keeps tooltip content inside the supplied chart bounds", () => {
    const interaction = createChartInteractionModel(model(), { height: 4, width: 6 });
    const first = datumAt(interaction, "one");
    const tooltip = createChartTooltipState(first, {
      anchor: interaction.hitTargets[0]?.bounds,
      bounds: interaction.bounds,
      open: true,
      valueSuffix: "%",
    });

    expect(tooltip.open).toBe(true);
    expect(tooltip.text).toBe("one: 1%");
    expect(tooltip.bounds?.left).toBeGreaterThanOrEqual(interaction.bounds.left);
    expect(tooltip.bounds?.right).toBeLessThanOrEqual(interaction.bounds.right);
    expect(tooltip.bounds?.top).toBeGreaterThanOrEqual(interaction.bounds.top);
    expect(tooltip.bounds?.bottom).toBeLessThanOrEqual(interaction.bounds.bottom);
  });

  it("uses the same datum for keyboard and pointer activation and survives updates", () => {
    const controller = new ChartInteractionController(model(), {
      height: 8,
      tooltip: { timing: { reducedMotion: true } },
      valueSuffix: "%",
      width: 20,
    });
    const first = datumAt(controller.snapshot.model, "one");
    const second = datumAt(controller.snapshot.model, "two");

    controller.dispatch({ kind: "keyboard", key: "ArrowRight" });
    expect(controller.snapshot.focusedId).toBe(second.id);
    const pointer = {
      x:
        controller.snapshot.geometry.plot.left +
        Math.round((controller.snapshot.geometry.plot.width - 1) / 2),
      y:
        controller.snapshot.geometry.plot.top +
        Math.round((controller.snapshot.geometry.plot.height - 1) / 2),
    };
    const activated = controller.dispatch({
      column: pointer.x,
      gesture: "activate",
      kind: "pointer",
      row: pointer.y,
    });
    expect(activated).toMatchObject({ ok: true, value: { datumId: second.id, activated: true } });
    expect(controller.snapshot.selectedId).toBe(second.id);
    expect(controller.snapshot.tooltip.text).toBe("two: 2%");

    controller.resize(10, 4);
    expect(controller.snapshot.geometry.width).toBe(10);
    expect(controller.snapshot.focusedId).toBe(second.id);
    controller.setModel(
      normalizeChart([{ id: "usage", kind: "line", points: [{ id: "one", value: 1 }] }]),
    );
    expect(controller.snapshot.focusedId).toBe(first.id);
    expect(controller.snapshot.selectedId).toBe(null);
    controller.setModel(
      normalizeChart([{ id: "usage", kind: "line", points: [{ id: "one", value: 4 }] }]),
    );
    expect(controller.snapshot.datums[0]?.value).toBe(4);
  });

  it("preserves projected datum identity through programmatic and off-origin pointer routes", () => {
    const controller = new ChartInteractionController(model());
    const sceneResult = lowerSemanticTree(Chart({ id: "chart", columns: 20, model: model() }), {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 8 },
    });
    const scene = requireScene(sceneResult);
    const second = requireSceneNode(scene, "two");
    const binding = requireSceneBinding(second, "chart.select");
    const context: UIActionContext = {
      actionId: binding.actionId,
      commandId: binding.commandId,
      inputRoute: "programmatic",
      nodeId: second.id,
    };

    expect(dispatchControllerAction(controller, context)).toMatchObject({
      ok: true,
      value: { datumId: "two" },
    });
    expect(controller.snapshot.selectedId).toBe("two");

    const pointerContext: UIActionContext = {
      ...context,
      button: "primary",
      gesture: "activate",
      inputRoute: "pointer",
      pointer: {
        dx: 0,
        dy: 0,
        modifiers: [],
        phase: "release",
        x: 999,
        y: 999,
      },
    };
    expect(dispatchControllerAction(controller, pointerContext)).toMatchObject({
      ok: true,
      value: { datumId: "two" },
    });
    expect(controller.snapshot.selectedId).toBe("two");
  });

  it("uses a supplied controller as the sole chart authority", () => {
    const controller = new ChartInteractionController(model(), {
      valueSuffix: "%",
      width: 20,
      height: 8,
      tooltip: { timing: { reducedMotion: true } },
    });
    controller.select("two");
    controller.openTooltip();
    const initial = Chart({ interaction: controller });
    expect(initial.props.semantics).toMatchObject({ value: "one: 1%, two: 2%, disabled: 3%" });
    expect(JSON.stringify(initial.children)).toContain("two: 2%");
    expect(requireLastChild(initial).props.anchorId).toBeUndefined();

    const anchored = Chart({ id: "chart", interaction: controller });
    expect(requireLastChild(anchored).props.anchorId).toBe("chart:chart-point:key-two");

    const replacement = normalizeChart([
      {
        id: "replacement",
        kind: "line",
        points: [
          { id: "new", label: "new", value: 9 },
          { id: "other", label: "other", value: 4 },
        ],
      },
    ]);
    controller.setModel(replacement, {
      activeId: "new",
      focusedId: "other",
      selectedId: "other",
      width: 12,
      height: 3,
    });
    expect(controller.snapshot.geometry.domain.y.max).toBe(9);
    expect(controller.snapshot.activeId).toBe("other");
    expect(controller.snapshot.focusedId).toBe("other");
    expect(controller.snapshot.selectedId).toBe("other");
    const updated = Chart({ interaction: controller });
    expect(updated.props.semantics).toMatchObject({ value: "new: 9%, other: 4%" });
    expect(JSON.stringify(updated.children)).toContain("other: 4%");

    controller.hover("other");
    const disabled = normalizeChart([
      {
        id: "replacement",
        kind: "line",
        points: [{ id: "other", label: "other", value: 4, disabled: true }],
      },
    ]);
    controller.setModel(disabled);
    expect(controller.snapshot.hoveredId).toBe(null);
  });

  it("qualifies action identities for duplicate point IDs across series", () => {
    const chartModel = normalizeChart([
      { id: "first", kind: "line", points: [{ id: "same", value: 1 }] },
      { id: "second", kind: "line", points: [{ id: "same", value: 2 }] },
    ]);
    const left = Chart({ columns: 20, id: "left", model: chartModel });
    const right = Chart({ columns: 20, id: "right", model: chartModel });
    const ids = [...left.children, ...right.children].map((child) =>
      childActionId(child, "chart.select"),
    );
    const scene = requireScene(
      lowerSemanticTree(Stack({ children: [left, right] }), {
        baseRevision: null,
        revision: 1n,
        sessionGeneration: 1n,
        viewport: { columns: 40, rows: 8 },
      }),
    );
    const datumNodes = scene.nodes.filter((node) => node.semantics?.role === "listitem");

    expect(new Set(ids).size).toBe(4);
    expect(new Set(datumNodes.map((node) => node.id)).size).toBe(4);
    expect(
      new Set(datumNodes.flatMap((node) => node.bindings.map((binding) => binding.actionId))).size,
    ).toBe(4);

    const leftController = new ChartInteractionController(chartModel);
    const leftSecond = requireDefined(datumNodes[1], "missing scoped datum");
    const binding = requireDefined(
      leftSecond.bindings.find(({ commandId }) => commandId === "chart.select"),
      "missing scoped action",
    );
    expect(
      dispatchControllerAction(leftController, {
        actionId: binding.actionId,
        commandId: binding.commandId,
        inputRoute: "programmatic",
        nodeId: leftSecond.id,
      }),
    ).toMatchObject({ ok: true, value: { datumId: "second:same" } });
    const leftFirst = requireDefined(datumNodes[0], "missing first scoped datum");
    const firstBinding = requireDefined(
      leftFirst.bindings.find(({ commandId }) => commandId === "chart.select"),
      "missing first scoped action",
    );
    const rightFirst = requireDefined(datumNodes[2], "missing second chart datum");
    expect(
      chartInteractionIndexForAction(leftController.snapshot, firstBinding.actionId, rightFirst.id),
    ).toBeUndefined();
    expect(chartInteractionIndexForAction(leftController.snapshot, "first:same")).toBe(0);
    expect(
      chartInteractionIndexForAction(leftController.snapshot, "first:same", leftFirst.id),
    ).toBeUndefined();
    expect(
      chartInteractionIndexForAction(
        leftController.snapshot,
        collectionActionIdForNode(undefined, "chart-point", "first:same", 0),
        leftFirst.id,
      ),
    ).toBeUndefined();
  });

  it("dispatches keyed actions independently across id-less chart instances", () => {
    const left = new ChartInteractionController(model());
    const right = new ChartInteractionController(model());
    const scene = requireScene(
      lowerSemanticTree(
        Stack({
          children: [
            Chart({ columns: 20, interaction: left }),
            Chart({ columns: 20, interaction: right }),
          ],
        }),
        {
          baseRevision: null,
          revision: 1n,
          sessionGeneration: 1n,
          viewport: { columns: 40, rows: 8 },
        },
      ),
    );
    const targets = scene.nodes.filter((node) => node.semantics?.name === "two");
    const leftTarget = requireDefined(targets[0], "missing first id-less target");
    const rightTarget = requireDefined(targets[1], "missing second id-less target");
    const leftBinding = requireSceneBinding(leftTarget, "chart.select");
    const rightBinding = requireSceneBinding(rightTarget, "chart.select");

    expect(
      dispatchControllerAction(left, {
        actionId: leftBinding.actionId,
        commandId: leftBinding.commandId,
        inputRoute: "programmatic",
        nodeId: leftTarget.id,
      }),
    ).toMatchObject({ ok: true, value: { datumId: "two" } });
    expect(
      dispatchControllerAction(right, {
        actionId: rightBinding.actionId,
        button: "primary",
        commandId: rightBinding.commandId,
        gesture: "activate",
        inputRoute: "pointer",
        nodeId: rightTarget.id,
        pointer: {
          dx: 0,
          dy: 0,
          modifiers: [],
          phase: "release",
          x: 999,
          y: 999,
        },
      }),
    ).toMatchObject({ ok: true, value: { datumId: "two" } });
    expect(leftBinding.actionId).not.toBe(rightBinding.actionId);
    expect(left.snapshot.selectedId).toBe("two");
    expect(right.snapshot.selectedId).toBe("two");
  });

  it("uses one focus authority and publishes one consistent model replacement", () => {
    const controller = new ChartInteractionController(model(), {
      activeId: "one",
      focusedId: "two",
      tooltip: { timing: { reducedMotion: true } },
    });

    expect(controller.snapshot).toMatchObject({ activeId: "two", focusedId: "two" });
    controller.dispatch({ kind: "keyboard", key: "Enter" });
    expect(controller.snapshot).toMatchObject({
      activeId: "two",
      focusedId: "two",
      selectedId: "two",
    });

    const published: (typeof controller.snapshot)[] = [];
    const selectionPublished: (typeof controller.selectionController.snapshot)[] = [];
    controller.subscribe((snapshot) => published.push(snapshot));
    controller.selectionController.subscribe((snapshot) => selectionPublished.push(snapshot));
    const replacement = normalizeChart([
      {
        id: "replacement",
        kind: "bar",
        points: [
          { id: "new", value: 8 },
          { id: "other", value: 3 },
        ],
      },
    ]);
    controller.setModel(replacement, {
      activeId: "new",
      focusedId: "other",
      height: 3,
      selectedId: "other",
      width: 12,
    });

    expect(published).toHaveLength(1);
    expect(selectionPublished).toHaveLength(1);
    expect(selectionPublished[0]?.items.map((item) => item.id)).toEqual(["new", "other"]);
    expect(published[0]?.model.model).toBe(replacement);
    expect(published[0]?.datums.map((datum) => datum.id)).toEqual(["new", "other"]);
    expect(published[0]).toMatchObject({
      activeId: "other",
      focusedId: "other",
      selectedId: "other",
      geometry: { height: 3, width: 12 },
    });
  });

  it("keeps reentrant model replacement and disposal snapshots atomic", () => {
    const controller = new ChartInteractionController(model());
    expect(Reflect.get(controller.selectionController, "setItems")).toBeUndefined();
    expect(Reflect.get(controller.selectionController, "dispose")).toBeUndefined();
    const middle = normalizeChart([
      { id: "middle", kind: "line", points: [{ id: "middle", value: 2 }] },
    ]);
    const final = normalizeChart([
      { id: "final", kind: "line", points: [{ id: "final", value: 3 }] },
    ]);
    const observed: string[] = [];
    controller.subscribe((snapshot) =>
      recordChartReplacement(controller, final, snapshot, observed),
    );
    controller.selectionController.subscribe((snapshot) =>
      recordSelectionReplacement(controller, snapshot, observed),
    );

    controller.setModel(middle);

    expect(observed).toEqual([
      "chart:middle",
      "selection:middle:middle",
      "chart:final",
      "selection:final:final",
    ]);
    expect(controller.snapshot.datums[0]?.id).toBe("final");
    expect(controller.selectionController.snapshot.items[0]?.id).toBe("final");

    const disposable = new ChartInteractionController(model());
    const disposedSnapshots: string[] = [];
    disposable.subscribe((snapshot) =>
      disposeDuringPublication(disposable, snapshot, disposedSnapshots),
    );
    disposable.setModel(middle);
    expect(disposedSnapshots).toEqual(["middle"]);
    expect(disposable.selectionController.snapshot.items[0]?.id).toBe("middle");
  });

  it("releases caller-owned tooltip timing subscriptions without disposing timing", () => {
    const timing = new TrackingTooltipTimingController();
    const controller = new ChartInteractionController(model(), {
      tooltipController: timing,
    });

    expect(controller.dispose()).toEqual({ ok: true, value: null });
    expect(controller.dispose()).toEqual({ ok: true, value: null });
    expect(timing.unsubscriptions).toBe(1);

    timing.open();
    expect(timing.snapshot.open).toBe(true);
    expect(timing.notifications).toBe(0);
  });

  it("does not requeue a subscriber's same-model replacement", () => {
    const controller = new ChartInteractionController(model());
    const published: string[] = [];
    controller.subscribe((snapshot) => reapplyPublishedModel(controller, snapshot, published));

    controller.setModel(singlePointModel("same", 2));

    expect(published).toEqual(["same"]);
    expect(controller.replacementFailure).toBeNull();
  });

  it("coalesces multiple reentrant replacements to the latest model", () => {
    const controller = new ChartInteractionController(model());
    const published: string[] = [];
    const first = singlePointModel("first-queued", 2);
    const second = singlePointModel("second-queued", 3);
    const latest = singlePointModel("latest-queued", 4);
    controller.subscribe((snapshot) =>
      queueReplacementBurst(controller, snapshot, published, first, second, latest),
    );

    controller.setModel(singlePointModel("middle-queued", 1));

    expect(published).toEqual(["middle-queued", "latest-queued"]);
    expect(controller.snapshot.model.model).toBe(latest);
    expect(controller.replacementFailure).toBeNull();
  });

  it("keeps cell and paint tooltips anchored and translates host pointer coordinates", () => {
    const controller = new ChartInteractionController(model(), {
      height: 8,
      pointerOrigin: { x: 30, y: 10 },
      tooltip: { offset: 3, timing: { reducedMotion: true } },
      width: 20,
    });
    controller.select("two");
    controller.openTooltip();
    const tooltipBounds = requireDefined(
      controller.snapshot.tooltip.bounds,
      "missing tooltip bounds",
    );

    const legacy = Chart({
      id: "legacy",
      interaction: controller,
      pointerOrigin: { x: 30, y: 10 },
    });
    expect(anchoredSurfaceAction(legacy, false)).toBeUndefined();
    expect(chartTooltipAnchorName(legacy)).toBe("two");
    expect(chartTooltipRect(legacy)).toMatchObject({ left: 0, top: 5 });
    const cell = Chart({
      id: "cell",
      forceCell: true,
      interaction: controller,
      pointerOrigin: { x: 30, y: 10 },
    });
    const surfaceAction = requireDefined(
      anchoredSurfaceAction(cell, true),
      "missing cell pointer action",
    );
    expect(chartTooltipRect(cell)).toMatchObject(tooltipBounds);
    const paint = Chart({
      id: "paint",
      customPaint: CustomPaint({ node: customPaintNode() }),
      interaction: controller,
      pointerOrigin: { x: 30, y: 10 },
    });
    expect(anchoredSurfaceAction(paint, true)).toBeDefined();
    expect(chartTooltipRect(paint)).toMatchObject(tooltipBounds);
    expect(controller.snapshot.tooltip.offset).toBe(3);

    const second = datumAt(controller.snapshot.model, "two");
    const position = requireDefined(second.position, "missing projected datum position");
    const activated = dispatchControllerAction(controller, {
      ...surfaceAction,
      pointer: {
        dx: 0,
        dy: 0,
        modifiers: [],
        phase: "release",
        x: 30 + position.x,
        y: 10 + position.y,
      },
    });
    expect(activated).toMatchObject({ ok: true, value: { datumId: "two", activated: true } });
    expect(() => Chart({ interaction: controller, pointerOrigin: { x: 0, y: 0 } })).toThrow(
      /pointerOrigin must match/u,
    );
  });

  it("scopes id-less tooltip anchors across chart instances", () => {
    const [left, right] = openTooltipControllers();
    const first = idlessTooltipScene(left, right, 1n);
    const firstAnchors = tooltipAnchorIds(first);

    expect(firstAnchors).toHaveLength(2);
    expect(new Set(firstAnchors).size).toBe(2);
    expect(firstAnchors.every((id) => first.nodes.some((node) => node.id === id))).toBe(true);
  });

  it("keeps id-less tooltip anchors stable across fresh-props rerenders", () => {
    const [left, right] = openTooltipControllers();
    expect(tooltipAnchorIds(idlessTooltipScene(left, right, 1n))).toEqual(
      tooltipAnchorIds(idlessTooltipScene(left, right, 2n)),
    );
  });

  it("solves tooltip placement at every chart edge", () => {
    const datum = datumAt(createChartInteractionModel(model(), { height: 4, width: 10 }), "one");
    const bounds = { bottom: 3, height: 4, left: 0, right: 9, top: 0, width: 10 };

    expect(
      createChartTooltipState(datum, { anchor: chartAnchor(0, 0), bounds, maxWidth: 4, open: true })
        .bounds,
    ).toMatchObject({ left: 0, top: 2 });
    expect(
      createChartTooltipState(datum, { anchor: chartAnchor(9, 0), bounds, maxWidth: 4, open: true })
        .bounds,
    ).toMatchObject({ left: 6, top: 2 });
    expect(
      createChartTooltipState(datum, { anchor: chartAnchor(0, 3), bounds, maxWidth: 4, open: true })
        .bounds,
    ).toMatchObject({ left: 0, top: 1 });
    expect(
      createChartTooltipState(datum, { anchor: chartAnchor(9, 3), bounds, maxWidth: 4, open: true })
        .bounds,
    ).toMatchObject({ left: 6, top: 1 });
  });

  it.each(CHART_EDGE_CASES)(
    "places %s %s tooltip content inside a smaller offset chart",
    (mode, datumId) => {
      const origin = { x: 3, y: 2 };
      const controller = new ChartInteractionController(edgeModel(), {
        height: 4,
        margin: { bottom: 0, left: 0, right: 0, top: 0 },
        pointerOrigin: origin,
        tooltip: { maxWidth: 3, timing: { reducedMotion: true } },
        width: 8,
      });
      controller.select(datumId);
      controller.openTooltip();
      const chart = chartForMode(mode, controller, origin);
      const offsetChart = View({
        children: [
          View({ style: { layout: { height: { kind: "cells", value: origin.y } } } }),
          View({
            children: [
              View({ style: { layout: { width: { kind: "cells", value: origin.x } } } }),
              chart,
            ],
            style: { layout: { direction: "row" } },
          }),
        ],
      });
      expect(chartTooltipRect(offsetChart, datumId, { columns: 20, rows: 12 })).toEqual(
        expectedChartTooltipBounds(controller, mode, origin),
      );
    },
  );
});

type LoweredScene = Extract<ReturnType<typeof lowerSemanticTree>, { readonly ok: true }>["value"];

function requireScene(result: ReturnType<typeof lowerSemanticTree>): LoweredScene {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result.value;
}

function requireSceneNode(scene: LoweredScene, name: string): LoweredScene["nodes"][number] {
  const node = scene.nodes.find((candidate) => candidate.semantics?.name === name);
  if (node === undefined) throw new Error(`missing chart datum ${name}`);
  return node;
}

function requireSceneBinding(
  node: LoweredScene["nodes"][number],
  commandId: string,
): LoweredScene["nodes"][number]["bindings"][number] {
  const binding = node.bindings.find((candidate) => candidate.commandId === commandId);
  if (binding === undefined || binding.actionId === undefined) {
    throw new Error(`missing ${commandId} binding`);
  }
  return binding;
}

function childActionId(child: UIElement, commandId: string): UIPropValue {
  const bindings = child.props["bindings"];
  if (!isPropArray(bindings)) throw new Error("missing chart datum bindings");
  const binding = bindings
    .map((value) => propRecord(value))
    .find((value) => value?.commandId === commandId);
  if (binding?.actionId === undefined) throw new Error(`missing ${commandId} action`);
  return binding.actionId;
}

function isPropArray(value: UIPropValue | undefined): value is readonly UIPropValue[] {
  return Array.isArray(value);
}

function propRecord(value: UIPropValue | undefined): Readonly<Record<string, UIPropValue>> | null {
  return value !== undefined &&
    typeof value === "object" &&
    value !== null &&
    !isPropArray(value) &&
    !(value instanceof Uint8Array)
    ? value
    : null;
}

function requireLastChild(element: UIElement): UIElement {
  const child = element.children.at(-1);
  if (child === undefined) throw new Error("missing chart tooltip");
  return child;
}

function requireDefined<Value>(value: Value | null | undefined, message: string): Value {
  if (value === undefined || value === null) throw new Error(message);
  return value;
}

function anchoredSurfaceAction(
  chart: UIElement,
  rootPointer: boolean,
): UIActionContext | undefined {
  const scene = requireScene(
    lowerSemanticTree(chart, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 8 },
    }),
  );
  const root = requireDefined(
    scene.nodes.find((node) => node.semantics?.role === "chart"),
    "missing chart root",
  );
  const pointer = root.bindings.find(({ commandId }) => commandId === "chart.inspect");
  const overlay = requireDefined(
    scene.nodes.find((node) => node.anchorId !== undefined),
    "missing chart tooltip overlay",
  );
  expect(pointer?.pointerRoutes).toEqual(
    rootPointer ? [{ button: "primary", gesture: "activate" }] : undefined,
  );
  expect(scene.nodes.some((node) => node.id === overlay.anchorId)).toBe(true);
  if (pointer === undefined) return undefined;
  return {
    actionId: pointer.actionId,
    button: "primary",
    commandId: pointer.commandId,
    gesture: "activate",
    inputRoute: "pointer",
    nodeId: root.id,
  };
}

function chartAnchor(x: number, y: number) {
  return { bottom: y, height: 1, left: x, right: x, top: y, width: 1 };
}

function recordChartReplacement(
  controller: ChartInteractionController,
  final: ReturnType<typeof normalizeChart>,
  snapshot: typeof controller.snapshot,
  observed: string[],
): void {
  observed.push(`chart:${snapshot.datums[0]?.id ?? "empty"}`);
  if (snapshot.datums[0]?.id === "middle") controller.setModel(final);
}

function recordSelectionReplacement(
  controller: ChartInteractionController,
  snapshot: typeof controller.selectionController.snapshot,
  observed: string[],
): void {
  observed.push(
    `selection:${snapshot.items[0]?.id ?? "empty"}:${controller.snapshot.datums[0]?.id ?? "empty"}`,
  );
}

function disposeDuringPublication(
  controller: ChartInteractionController,
  snapshot: typeof controller.snapshot,
  observed: string[],
): void {
  observed.push(snapshot.datums[0]?.id ?? "empty");
  controller.dispose();
}

function reapplyPublishedModel(
  controller: ChartInteractionController,
  snapshot: typeof controller.snapshot,
  published: string[],
): void {
  published.push(snapshot.datums[0]?.id ?? "empty");
  controller.setModel(snapshot.model.model);
}

function queueReplacementBurst(
  controller: ChartInteractionController,
  snapshot: typeof controller.snapshot,
  published: string[],
  first: ReturnType<typeof normalizeChart>,
  second: ReturnType<typeof normalizeChart>,
  latest: ReturnType<typeof normalizeChart>,
): void {
  const id = snapshot.datums[0]?.id ?? "empty";
  published.push(id);
  if (id !== "middle-queued") return;
  controller.setModel(first);
  controller.setModel(second);
  controller.setModel(latest);
}

function singlePointModel(id: string, value: number) {
  return normalizeChart([{ id, kind: "line", points: [{ id, value }] }]);
}

function chartTooltipRect(chart: UIElement, label = "two", viewport = { columns: 20, rows: 8 }) {
  const rendered = requireRender(
    renderNative(chart, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport,
    }),
  );
  const content = requireDefined(
    rendered.scene.nodes.find((node) => node.semantics?.name === `${label} details`),
    "missing chart tooltip content",
  );
  const rect = requireDefined(
    rendered.result.layout.placements.find((placement) => placement.id === content.id)?.rect,
    "missing chart tooltip content placement",
  );
  const textId = requireDefined(content.children[0], "missing chart tooltip text");
  const textRect = requireDefined(
    rendered.result.layout.placements.find((placement) => placement.id === textId)?.rect,
    "missing chart tooltip text placement",
  );
  expect(textRect).toEqual(rect);
  return {
    bottom: rect.y + rect.height - 1,
    height: rect.height,
    left: rect.x,
    right: rect.x + rect.width - 1,
    top: rect.y,
    width: rect.width,
  };
}

function chartTooltipAnchorName(chart: UIElement): string | undefined {
  const scene = requireScene(
    lowerSemanticTree(chart, {
      baseRevision: null,
      revision: 1n,
      sessionGeneration: 1n,
      viewport: { columns: 20, rows: 8 },
    }),
  );
  const overlay = requireDefined(
    scene.nodes.find((node) => node.semantics?.name === "two tooltip"),
    "missing chart tooltip overlay",
  );
  return scene.nodes.find((node) => node.id === overlay.anchorId)?.semantics?.name;
}

function offsetChartBounds(
  bounds: NonNullable<ReturnType<typeof createChartTooltipState>["bounds"]>,
  origin: Readonly<{ readonly x: number; readonly y: number }>,
) {
  return {
    ...bounds,
    bottom: bounds.bottom + origin.y,
    left: bounds.left + origin.x,
    right: bounds.right + origin.x,
    top: bounds.top + origin.y,
  };
}

function chartForMode(
  mode: ChartTestMode,
  controller: ChartInteractionController,
  pointerOrigin: Readonly<{ readonly x: number; readonly y: number }>,
): UIElement {
  if (mode === "paint") {
    // The painted node declares the cells the host lays the chart out in.
    return Chart({
      customPaint: CustomPaint({
        node: customPaintNode({ ...pointerOrigin, height: 4, width: 8 }),
      }),
      interaction: controller,
      pointerOrigin,
    });
  }
  return Chart({
    ...(mode === "forced" ? { forceCell: true } : {}),
    interaction: controller,
    pointerOrigin,
  });
}

function expectedChartTooltipBounds(
  controller: ChartInteractionController,
  mode: ChartTestMode,
  origin: Readonly<{ readonly x: number; readonly y: number }>,
) {
  const datumId = requireDefined(controller.snapshot.selectedId, "missing selected edge datum");
  const datum = datumAt(controller.snapshot.model, datumId);
  const tooltip = chartTooltipForMode(
    controller.snapshot.tooltip,
    datum,
    controller.snapshot.bounds,
    controller.snapshot.geometry.width,
    mode === "legacy",
  );
  const bounds = requireDefined(tooltip?.bounds, "missing placed edge tooltip bounds");
  return offsetChartBounds(bounds, origin);
}

function edgeModel() {
  return normalizeChart([
    {
      id: "edges",
      kind: "line",
      points: [
        { id: "top-left", x: 0, value: 1 },
        { id: "top-right", x: 1, value: 1 },
        { id: "bottom-left", x: 0, value: 0 },
        { id: "bottom-right", x: 1, value: 0 },
      ],
    },
  ]);
}

function idlessTooltipScene(
  left: ChartInteractionController,
  right: ChartInteractionController,
  revision: bigint,
): LoweredScene {
  return requireScene(
    lowerSemanticTree(
      Stack({
        children: [Chart({ interaction: left }), Chart({ forceCell: true, interaction: right })],
      }),
      {
        baseRevision: revision === 1n ? null : revision - 1n,
        revision,
        sessionGeneration: 1n,
        viewport: { columns: 40, rows: 16 },
      },
    ),
  );
}

function openTooltipControllers(): readonly [
  ChartInteractionController,
  ChartInteractionController,
] {
  const options = {
    height: 8,
    tooltip: { timing: { reducedMotion: true } },
    width: 20,
  } as const;
  const left = new ChartInteractionController(model(), options);
  const right = new ChartInteractionController(model(), options);
  left.select("two");
  right.select("two");
  left.openTooltip();
  right.openTooltip();
  return [left, right];
}

function tooltipAnchorIds(scene: LoweredScene): readonly string[] {
  return scene.nodes
    .filter((node) => node.semantics?.name === "two tooltip")
    .flatMap((node) => (node.anchorId === undefined ? [] : [node.anchorId]));
}

function customPaintNode(
  rect: CustomPaintNode["bounds"] = { height: 8, width: 20, x: 0, y: 0 },
): CustomPaintNode {
  const color = { red: 1, green: 2, blue: 3 };
  return {
    bounds: rect,
    clip: rect,
    contractId: "sytui.custom-paint",
    damage: rect,
    fallback: { cell: { color, kind: "solid" }, kind: "cell" },
    id: "charts.interaction.test",
    kind: "custom-paint",
    payload: { color, kind: "solid" },
    payloadKind: "solid",
    requiredCapability: null,
    registered: true,
    revision: "0.1",
    semantics: { label: "chart", role: "graphic" },
    usage: { payloadBytes: 4, pathCommands: 0, semanticBytes: 5, textBytes: 0 },
    visibleBounds: rect,
  };
}
