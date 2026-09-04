import { describe, expect, it } from "vitest";

import {
  CURRENT_CUSTOM_PAINT_REVISION,
  CUSTOM_PAINT_CONTRACT_ID,
  createCustomPaintPainter,
  createCustomPaintRegistry,
  MAX_CUSTOM_PAINT_PAINTER_COMMANDS,
  MAX_CUSTOM_PAINT_PAINTER_INVALIDATIONS,
  type CustomPaintNativeRegistryAdapter,
  type CustomPaintNodeInput,
  type CustomPaintPainter,
  type CustomPaintPainterNode,
} from "../src/index.ts";

const color = Object.freeze({ red: 1, green: 2, blue: 3 });
const fallback = Object.freeze({ kind: "cell" as const, cell: { color, kind: "solid" as const } });

function nativeNode(request: CustomPaintNodeInput): Record<string, unknown> {
  const clip = request.clip ?? request.bounds;
  const payloadKind = request.payload.kind;
  return {
    bounds: request.bounds,
    clip: request.clip,
    contractId: CUSTOM_PAINT_CONTRACT_ID,
    damage: request.damage,
    fallback,
    id: request.id,
    payload: request.payload,
    payloadKind,
    registered: true,
    requiredCapability: null,
    revision: request.revision,
    semantics: request.semantics,
    usage: {
      payloadBytes: payloadKind === "path" ? request.payload.commands.length * 33 + 4 : 4,
      pathCommands: payloadKind === "path" ? request.payload.commands.length : 0,
      semanticBytes: request.semantics.label.length,
      textBytes: payloadKind === "text" ? request.payload.text.length : 0,
    },
    visibleBounds: clip,
  };
}

function painter(): CustomPaintPainter {
  const adapter: CustomPaintNativeRegistryAdapter = {
    instantiate: nativeNode,
    node: nativeNode,
    register: (request) => ({
      contractId: CUSTOM_PAINT_CONTRACT_ID,
      fallback: request.fallback ?? fallback,
      id: request.id,
      payload: request.payload,
      revision: request.revision,
    }),
  };
  const result = createCustomPaintPainter({
    bounds: { height: 8, width: 12, x: 0, y: 0 },
    fallback,
    id: "charts.scene",
    registry: createCustomPaintRegistry(adapter),
    revision: CURRENT_CUSTOM_PAINT_REVISION,
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function node(result: ReturnType<CustomPaintPainter["paint"]>): CustomPaintPainterNode {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("retained custom paint painter", () => {
  it("emits a bounded path node with deterministic cached output and provenance", () => {
    const value = painter();
    value.fillRect({ height: 2, width: 4, x: 1, y: 2 }, color);
    value.pushClip({ height: 1, width: 2, x: 2, y: 2 });

    const first = node(value.paint());
    const second = node(value.paint());
    expect(first).toBe(second);
    expect(first.bounds).toEqual({ height: 8, width: 12, x: 0, y: 0 });
    expect(first.clip).toEqual({ height: 1, width: 2, x: 2, y: 2 });
    expect(first.payload.kind).toBe("path");
    expect(first.provenance).toEqual({
      contractId: CUSTOM_PAINT_CONTRACT_ID,
      invalidationEpoch: "0",
      operationCount: 2,
      painterId: "charts.scene",
      revision: CURRENT_CUSTOM_PAINT_REVISION,
    });
    expect(value.flush()).toMatchObject({ ok: true, value: null });
  });

  it("rejects geometry and path budgets before native admission", () => {
    const value = painter();
    expect(() => value.fillRect({ height: 1, width: 2, x: 11, y: 0 }, color)).toThrow(/bounds/u);
    expect(() =>
      value.fillPath(
        Array.from({ length: MAX_CUSTOM_PAINT_PAINTER_COMMANDS + 1 }, () => ({
          kind: "move-to" as const,
          point: { x: 0, y: 0 },
        })),
        color,
      ),
    ).toThrow(/maximum/u);
  });

  it("retains semantics, bounded invalidations, and the explicit cell fallback", () => {
    const value = painter();
    value.fillRect({ height: 2, width: 4, x: 0, y: 0 }, color);
    value.setTextMetadata({ description: "trend", label: "trend chart", value: "42" });
    const request = value.invalidate({ height: 1, width: 2, x: 0, y: 0 });
    expect(request).toMatchObject({
      kind: "custom-paint-invalidation",
      painterId: "charts.scene",
      reason: "explicit",
      rect: { height: 1, width: 2, x: 0, y: 0 },
      sequence: 1,
    });
    expect(value.invalidationEpoch).toBe(1n);
    expect(value.drainInvalidations()).toEqual([request]);
    expect(value.fallbackValue()).toEqual({
      cell: { color: { alpha: 255, blue: 3, green: 2, red: 1 }, kind: "solid" },
      kind: "cell",
    });
    expect(node(value.paint()).semantics).toEqual({
      description: "trend",
      label: "trend chart",
      role: "graphic",
      value: "42",
    });
    for (let index = 1; index <= MAX_CUSTOM_PAINT_PAINTER_INVALIDATIONS; index += 1) {
      value.invalidate();
    }
    expect(() => value.invalidate()).toThrow(/maximum/u);
  });

  it("supports semantic text as a separate bounded payload mode", () => {
    const value = painter();
    value.drawText("ready", { x: 0, y: 0 });
    const result = node(value.paint());
    expect(result.payload).toEqual({ kind: "text", text: "ready" });
    expect(result.semantics.label).toBe("charts.scene");
  });

  it("keeps Canvas-style numeric rectangles and clips nested scopes", () => {
    const value = painter();
    value.save().clipRect({ height: 2, width: 4, x: 2, y: 2 });
    value.fillRect(2, 2, 2, 1, color);
    expect(node(value.paint()).clip).toEqual({ height: 2, width: 4, x: 2, y: 2 });
    value.restore();
    expect(value.clip).toEqual({ height: 8, width: 12, x: 0, y: 0 });
  });
});
