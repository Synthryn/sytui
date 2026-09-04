import { describe, expect, it } from "vitest";

import {
  CURRENT_CUSTOM_PAINT_REVISION,
  CUSTOM_PAINT_CONTRACT_ID,
  createCustomPaintPainter,
  createCustomPaintRegistry,
  MAX_CUSTOM_PAINT_PAINTER_COMMANDS,
  MAX_CUSTOM_PAINT_PAINTER_INVALIDATIONS,
  MAX_CUSTOM_PAINT_PAINTER_OPERATIONS,
  type CustomPaintNativeRegistryAdapter,
  type CustomPaintNodeInput,
  type CustomPaintPainter,
  type CustomPaintPainterNode,
  type CustomPaintRegistration,
  type CustomPaintRegistry,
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

function registrationAdapter(
  request: Parameters<CustomPaintNativeRegistryAdapter["register"]>[0],
): Record<string, unknown> {
  return {
    contractId: CUSTOM_PAINT_CONTRACT_ID,
    fallback: request.fallback ?? fallback,
    id: request.id,
    payload: request.payload,
    revision: request.revision,
  };
}

function painter(): CustomPaintPainter {
  const adapter: CustomPaintNativeRegistryAdapter = {
    instantiate: nativeNode,
    node: nativeNode,
    register: registrationAdapter,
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

function requiredPainter(
  options: Parameters<typeof createCustomPaintPainter>[0],
): CustomPaintPainter {
  const result = createCustomPaintPainter(options);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requiredRegistration(registry: CustomPaintRegistry): CustomPaintRegistration {
  const result = registry.register({
    fallback,
    id: "charts.external",
    payload: "path",
    revision: CURRENT_CUSTOM_PAINT_REVISION,
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

interface RegistryState {
  registerCalls: number;
  nodeCalls: number;
  failNode: boolean;
}

function sharedRegistry(state: RegistryState): CustomPaintRegistry {
  return createCustomPaintRegistry({
    instantiate: nativeNode,
    node: (request) => {
      state.nodeCalls += 1;
      if (state.failNode) {
        state.failNode = false;
        throw new Error("transient native node failure");
      }
      return nativeNode(request);
    },
    register: (request) => {
      state.registerCalls += 1;
      return {
        contractId: CUSTOM_PAINT_CONTRACT_ID,
        fallback: request.fallback ?? fallback,
        id: request.id,
        payload: request.payload,
        revision: request.revision,
      };
    },
  });
}

describe("retained custom paint painter", () => {
  it("emits a bounded path node with deterministic cached output and provenance", () => {
    const value = painter();
    value.pushClip({ height: 1, width: 2, x: 2, y: 2 });
    value.fillRect({ height: 2, width: 4, x: 1, y: 2 }, color);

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
    value.drawText("ready");
    const result = node(value.paint());
    expect(result.payload).toEqual({ kind: "text", text: "ready" });
    expect(result.semantics.label).toBe("charts.scene");
  });

  it("keeps Canvas-style numeric rectangles and clips nested scopes", () => {
    const value = painter();
    value.save().clipRect({ height: 2, width: 4, x: 2, y: 2 });
    value.fillRect(2, 2, 2, 1, color);
    expect(node(value.paint()).clip).toEqual({ height: 2, width: 4, x: 2, y: 2 });
    expect(() => value.restore()).toThrow(/immutable/u);
    expect(value.clip).toEqual({ height: 2, width: 4, x: 2, y: 2 });
  });

  it("rejects clip changes after drawing so node-wide clipping cannot reorder output", () => {
    const value = painter();
    value.pushClip({ height: 2, width: 4, x: 2, y: 2 });
    value.fillRect({ height: 1, width: 2, x: 2, y: 2 }, color);
    expect(() => value.restore()).toThrow(/immutable/u);
    expect(() => value.popClip()).toThrow(/immutable/u);
    expect(value.clip).toEqual({ height: 2, width: 4, x: 2, y: 2 });
  });

  it("keeps identical and fully-clipped nested clip frames for balanced pops", () => {
    const value = painter();
    const bounds = { height: 8, width: 12, x: 0, y: 0 };
    value.pushClip(bounds);
    expect(value.clip).toEqual(bounds);
    value.pushClip({ height: 1, width: 1, x: 20, y: 20 });
    expect(value.clip).toBeNull();
    value.popClip();
    expect(value.clip).toEqual(bounds);
    value.popClip();
    expect(value.clip).toEqual(bounds);
  });

  it("shares exact registrations by registry and retries a node after native failure", () => {
    const state: RegistryState = { failNode: true, nodeCalls: 0, registerCalls: 0 };
    const registry = sharedRegistry(state);
    const options = {
      bounds: { height: 8, width: 12, x: 0, y: 0 },
      fallback,
      id: "charts.shared",
      registry,
      revision: CURRENT_CUSTOM_PAINT_REVISION,
    } as const;
    const first = requiredPainter(options);
    first.fillRect({ height: 2, width: 4, x: 0, y: 0 }, color);
    expect(first.paint()).toMatchObject({ ok: false });

    const second = requiredPainter(options);
    second.fillRect({ height: 2, width: 4, x: 0, y: 0 }, color);
    expect(second.paint()).toMatchObject({ ok: true });
    expect(state.registerCalls).toBe(1);
    expect(state.nodeCalls).toBe(2);

    const conflict = requiredPainter({
      ...options,
      fallback: { cell: { color: { red: 9, green: 9, blue: 9 }, kind: "solid" }, kind: "cell" },
    });
    conflict.fillRect({ height: 2, width: 4, x: 0, y: 0 }, color);
    expect(conflict.paint()).toMatchObject({ ok: false });
    expect(state.registerCalls).toBe(1);
  });

  it("rejects a cached painter when the authoritative registry schema changes", () => {
    const base = createCustomPaintRegistry({
      instantiate: nativeNode,
      node: nativeNode,
      register: registrationAdapter,
    });
    const initial = requiredRegistration(base);
    let current: CustomPaintRegistration = initial;
    const registry: CustomPaintRegistry = {
      ...base,
      registration: () => current,
    };
    const value = requiredPainter({
      bounds: { height: 8, width: 12, x: 0, y: 0 },
      fallback,
      id: "charts.external",
      registry,
      revision: CURRENT_CUSTOM_PAINT_REVISION,
    });
    value.fillRect({ height: 2, width: 4, x: 0, y: 0 }, color);
    expect(value.paint()).toMatchObject({ ok: true });

    for (const change of [
      { fallback: { cell: { color: { red: 8, green: 8, blue: 8 }, kind: "solid" }, kind: "cell" } },
      { revision: "0.2" },
      { payload: "text" },
    ] as const satisfies readonly Partial<CustomPaintRegistration>[]) {
      current = { ...current, ...change };
      value.invalidate();
      expect(value.paint()).toMatchObject({ ok: false });
      current = initial;
      value.invalidate();
      expect(value.paint()).toMatchObject({ ok: true });
    }
  });

  it("consumes clear and fully-clipped removal flushes and stays idle", () => {
    const value = painter();
    value.fillRect({ height: 2, width: 4, x: 0, y: 0 }, color);
    expect(value.paint()).toMatchObject({ ok: true });
    value.clear();
    expect(value.dirty).toBe(true);
    expect(value.flush()).toMatchObject({ ok: true, value: null });
    expect(value.dirty).toBe(false);
    expect(value.flush()).toMatchObject({ ok: true, value: null });

    const clipped = painter();
    clipped.pushClip({ height: 1, width: 1, x: 20, y: 20 });
    expect(clipped.flush()).toMatchObject({ ok: true, value: null });
    expect(clipped.dirty).toBe(false);
    expect(clipped.flush()).toMatchObject({ ok: true, value: null });
  });

  it("reserves the operation budget before mutating rejected state", () => {
    const value = painter();
    value.solid(color);
    while (value.operations < MAX_CUSTOM_PAINT_PAINTER_OPERATIONS) value.solid(color);
    const before = {
      dirty: value.dirty,
      operations: value.operations,
      payloadKind: value.payloadKind,
      provenance: value.provenance,
    };
    expect(() => value.solid({ red: 4, green: 5, blue: 6 })).toThrow(/maximum/u);
    expect(value.dirty).toBe(before.dirty);
    expect(value.operations).toBe(before.operations);
    expect(value.payloadKind).toBe(before.payloadKind);
    expect(value.provenance).toEqual(before.provenance);
  });
});
