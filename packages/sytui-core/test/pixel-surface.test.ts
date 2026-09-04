import { describe, expect, it } from "vitest";

import {
  CURRENT_CUSTOM_PAINT_REVISION,
  CUSTOM_PAINT_CONTRACT_ID,
  createCustomPaintRegistry,
  createPixelSurface,
  type CustomPaintNativeRegistryAdapter,
  type CustomPaintNode,
  type PixelSurface,
} from "../src/index.ts";

const fallback = Object.freeze({
  cell: Object.freeze({
    color: Object.freeze({ red: 1, green: 2, blue: 3 }),
    kind: "solid" as const,
  }),
  kind: "cell" as const,
});
const bounds = Object.freeze({ height: 2, width: 3, x: 1, y: 2 });
const rgba = new Uint8Array(3 * 2 * 4).fill(7);

function node(): CustomPaintNode {
  const nativePaint: CustomPaintNativeRegistryAdapter = {
    instantiate: (request) => nativeNode(request),
    node: (request) => nativeNode(request),
    register: (request) => ({
      contractId: CUSTOM_PAINT_CONTRACT_ID,
      fallback,
      id: request.id,
      payload: request.payload,
      revision: request.revision,
    }),
  };
  const registry = createCustomPaintRegistry(nativePaint);
  const registered = registry.register({
    fallback,
    id: "pixel.demo",
    payload: "solid",
    revision: CURRENT_CUSTOM_PAINT_REVISION,
  });
  if (!registered.ok) throw new Error(registered.error.code);
  const result = registry.node({
    bounds,
    damage: bounds,
    id: "pixel.demo",
    payload: { color: { blue: 3, green: 2, red: 1 }, kind: "solid" },
    revision: CURRENT_CUSTOM_PAINT_REVISION,
    semantics: { label: "demo", role: "image" },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function nativeNode(
  request: Parameters<CustomPaintNativeRegistryAdapter["node"]>[0],
): Record<string, unknown> {
  return {
    bounds: request.bounds,
    clip: request.clip ?? null,
    contractId: CUSTOM_PAINT_CONTRACT_ID,
    damage: request.damage,
    fallback,
    id: request.id,
    payload: request.payload,
    payloadKind: request.payload.kind,
    registered: true,
    requiredCapability: null,
    revision: request.revision,
    semantics: request.semantics,
    usage: { payloadBytes: 4, pathCommands: 0, semanticBytes: 4, textBytes: 0 },
    visibleBounds: request.bounds,
  };
}

function required(result: ReturnType<typeof createPixelSurface>): PixelSurface {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function baseOptions() {
  return {
    bounds,
    damage: bounds,
    height: 2,
    node: node(),
    rgba,
    width: 3,
  } as const;
}

describe("pixel surface facade", () => {
  it("keeps decoded bytes and logical metadata immutable before host admission", () => {
    const value = required(
      createPixelSurface({
        ...baseOptions(),
        resource: { generation: 1, id: 10 },
      }),
    );
    expect(value.format).toBe("rgba8");
    expect(value.bounds).toEqual(bounds);
    expect(value.damage).toEqual(bounds);
    const copy = value.rgba;
    copy[0] = 0;
    expect(value.rgba[0]).toBe(7);
    expect(value.request()).toMatchObject({ ok: false });
  });

  it("lowers to the declared cell fallback when no host authority is present", () => {
    const value = required(
      createPixelSurface({
        ...baseOptions(),
        forceCell: true,
        resource: { generation: 1, id: 11 },
      }),
    );
    expect(value.admit()).toMatchObject({
      ok: true,
      value: { forcedCell: true, kind: "cell-fallback" },
    });
    expect(() => value.bytes).toThrow(/no longer retained/u);
  });

  it("rejects stale replacement generations and malformed replacement bytes", () => {
    const value = required(
      createPixelSurface({
        ...baseOptions(),
        resource: { generation: 2, id: 12 },
      }),
    );
    expect(
      value.replace({
        frame: 2,
        resource: { generation: 2, id: 12 },
        rgba,
      }),
    ).toMatchObject({ error: { code: "SYTUI_STALE_GENERATION" }, ok: false });
    expect(
      value.replace({
        frame: 2,
        resource: { generation: 3, id: 12 },
        rgba: new Uint8Array(1),
      }),
    ).toMatchObject({ ok: false });
  });

  it("rejects malformed dimensions and decoded bytes before host admission", () => {
    const options = {
      ...baseOptions(),
      resource: { generation: 1, id: 13 },
    } as const;
    expect(createPixelSurface({ ...options, rgba: new Uint8Array(4) })).toMatchObject({
      error: { class: "invalid-input" },
      ok: false,
    });
    expect(createPixelSurface({ ...options, width: 0 })).toMatchObject({
      error: { class: "resource-limit" },
      ok: false,
    });
  });

  it("rejects a structurally forged CustomPaint node", () => {
    const original = node();
    const forged = Object.freeze({ ...original });
    expect(
      createPixelSurface({
        ...baseOptions(),
        node: forged,
        resource: { generation: 1, id: 14 },
      }),
    ).toMatchObject({ ok: false });
  });

  it("does not accept caller-supplied native authority fields", () => {
    const forged = Object.assign(baseOptions(), {
      adapter: Object.freeze({ capability: "kitty" }),
      resource: { generation: 1, id: 15 },
    });
    expect(createPixelSurface(forged)).toMatchObject({ ok: false });
  });
});
