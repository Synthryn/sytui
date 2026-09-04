import { describe, expect, it } from "vitest";

import {
  CUSTOM_PAINT_CONTRACT_ID,
  createCustomPaintRegistry,
  type CustomPaintNodeInput,
  type CustomPaintRegistrationInput,
} from "@sytui/core";
import { renderChartCells, renderChartPaint } from "../src/catalogue/chart-renderer.ts";
import { normalizeChart, type ChartModel } from "../src/catalogue/chart-model.ts";

describe("chart renderer", () => {
  it("keeps a deterministic bounded cell golden for block and braille modes", () => {
    const model = chartModel();
    const blocks = renderChartCells(model, {
      height: 6,
      mode: "blocks",
      showLegend: true,
      width: 16,
    });
    const braille = renderChartCells(model, { height: 3, mode: "braille", width: 8 });

    expect(blocks.rows).toEqual([
      "line  bars•     ",
      "  +    ••█ •••  ",
      "  +  ••  █    ••",
      "  █••    █      ",
      "  █--+---█--+--+",
      "                ",
    ]);
    expect(braille.rows).toHaveLength(3);
    expect(braille.rows.every((row) => row.length === 8)).toBe(true);
    expect(
      renderChartCells(model, { height: 6, mode: "blocks", showLegend: true, width: 16 }),
    ).toEqual(blocks);
  });

  it("emits bounded retained nodes for every chart visual part", () => {
    const model = chartModel();
    const result = renderChartPaint(model, {
      damage: { height: 1, width: 1, x: 2, y: 0 },
      height: 6,
      id: "charts.renderer",
      registry: registry(),
      showLegend: true,
      width: 16,
    });

    expect(result.mode).toBe("paint");
    expect(result.parts.map(({ part }) => part)).toEqual([
      "plot",
      "axes",
      "ticks",
      "tick-labels",
      "tick-labels",
      "line",
      "bar",
      "legend",
    ]);
    expect(result.parts.filter(({ node }) => node !== null).length).toBeGreaterThan(0);
    expect(result.parts.filter(({ damage }) => damage !== null).length).toBeGreaterThan(0);
    expect(result.nodes.map(({ bounds, damage }) => damage.width <= bounds.width)).toEqual(
      result.nodes.map(() => true),
    );
    expect(result.nodes.every((node) => node.bounds.width <= 32_768)).toBe(true);
    expect(result.nodes.some((node) => node.payload.kind === "path")).toBe(true);
    expect(result.nodes.some((node) => node.payload.kind === "text")).toBe(true);
  });

  it("closes rich output on the forced-cell and unavailable-registry routes", () => {
    const model = chartModel();
    const forced = renderChartPaint(model, { forceCell: true, height: 4, width: 12 });
    const unavailable = renderChartPaint(model, { height: 4, width: 12 });

    expect(forced).toMatchObject({ mode: "cell", nodes: [] });
    expect(unavailable).toMatchObject({ mode: "cell", nodes: [] });
    expect(forced.fallback).toContain(":");
    expect(forced.cells.rows).toHaveLength(4);
  });
});

function chartModel(): ChartModel {
  return normalizeChart([
    {
      id: "line",
      kind: "line",
      points: [
        { x: 0, value: 0 },
        { x: 1, value: 4 },
        { x: 2, value: 2 },
      ],
    },
    {
      id: "bars",
      kind: "bar",
      points: [
        { x: 0, value: 1 },
        { x: 1, value: 3 },
      ],
    },
  ]);
}

function registry() {
  const fallbacks = new Map<string, NonNullable<CustomPaintRegistrationInput["fallback"]>>();
  return createCustomPaintRegistry({
    instantiate: (request) => nativeNode(request, fallbacks),
    node: (request) => nativeNode(request, fallbacks),
    register: (request) => {
      if (request.fallback !== undefined) fallbacks.set(request.id, request.fallback);
      return {
        contractId: CUSTOM_PAINT_CONTRACT_ID,
        fallback: request.fallback,
        id: request.id,
        payload: request.payload,
        revision: request.revision,
      };
    },
  });
}

function nativeNode(
  request: CustomPaintNodeInput,
  fallbacks: ReadonlyMap<string, NonNullable<CustomPaintRegistrationInput["fallback"]>>,
): Record<string, unknown> {
  const payload = request.payload;
  return {
    bounds: request.bounds,
    clip: request.clip,
    contractId: CUSTOM_PAINT_CONTRACT_ID,
    damage: request.damage,
    fallback: fallbacks.get(request.id) ?? {
      cell: { color: { alpha: 255, blue: 0, green: 0, red: 0 }, kind: "solid" },
      kind: "cell",
    },
    id: request.id,
    payload,
    payloadKind: payload.kind,
    registered: true,
    requiredCapability: null,
    revision: request.revision,
    semantics: request.semantics,
    usage: {
      payloadBytes: payload.kind === "path" ? payload.commands.length * 33 + 4 : 4,
      pathCommands: payload.kind === "path" ? payload.commands.length : 0,
      semanticBytes: request.semantics.label.length,
      textBytes: payload.kind === "text" ? payload.text.length : 0,
    },
    visibleBounds: request.clip ?? request.bounds,
  };
}
