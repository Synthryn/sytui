import { describe, expect, it } from "vitest";

import { Chart } from "../src/catalogue/chart.ts";
import { dispatchControllerAction } from "../src/controllers.ts";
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
import {
  lowerSemanticTree,
  type UIActionContext,
  type UIElement,
  type UIPropValue,
} from "@sytui/jsx";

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

    expect(forced.props.style).toMatchObject({ interaction: { focusable: true } });
    expect(JSON.stringify(forced.props.bindings)).toContain("chart.inspect");
    expect(disabled.props.style).toMatchObject({
      interaction: { disabled: true, focusable: false },
    });
    expect(disabled.children[0]?.props.style).toMatchObject({
      interaction: { disabled: true, focusable: false },
    });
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
    expect(requireLastChild(initial).props.anchorId).toMatch(
      /^sytui-chart-instance-\d+:chart-point:key-two$/u,
    );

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
    expect(controller.snapshot.activeId).toBe("new");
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
    const chart = Chart({ columns: 20, id: "multi", model: chartModel });
    const ids = chart.children.map((child) => childActionId(child, "chart.select"));

    expect(ids).toEqual(["first:same", "second:same"]);
  });
});

type LoweredScene = Extract<ReturnType<typeof lowerSemanticTree>, { readonly ok: true }>["value"];

function requireScene(result: ReturnType<typeof lowerSemanticTree>): LoweredScene {
  if (!result.ok) throw new Error(result.error.code);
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
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
}

function requireLastChild(element: UIElement): UIElement {
  const child = element.children.at(-1);
  if (child === undefined) throw new Error("missing chart tooltip");
  return child;
}
