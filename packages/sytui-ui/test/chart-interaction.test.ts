import { describe, expect, it } from "vitest";

import { Chart } from "../src/catalogue/chart.ts";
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
});
