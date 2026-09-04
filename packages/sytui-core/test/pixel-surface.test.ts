import { describe, expect, it } from "vitest";

import {
  CURRENT_CUSTOM_PAINT_REVISION,
  CUSTOM_PAINT_CONTRACT_ID,
  CURRENT_PIXEL_SURFACE_REVISION,
  PIXEL_SURFACE_CONTRACT_ID,
  createCustomPaintRegistry,
  createPixelSurface,
  type CustomPaintNativeRegistryAdapter,
  type CustomPaintNode,
  type CustomPaintNodeInput,
  type PixelSurface,
  type PixelSurfaceNativeAdapter,
  type PixelSurfaceNativeRequest,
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

function nativeNode(request: CustomPaintNodeInput): Record<string, unknown> {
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

function nativeRaster(request: PixelSurfaceNativeRequest) {
  return {
    bounds: request.bounds,
    damage: request.damage,
    format: request.format,
    handle: Object.freeze({ request }),
    height: request.height,
    kind: "raster" as const,
    resource: request.resource,
    sessionGeneration: request.sessionGeneration,
    width: request.width,
  };
}

function createNativeAdapter(state: {
  admits: PixelSurfaceNativeRequest[];
  replacements: PixelSurfaceNativeRequest[];
  cleanups: object[];
}): PixelSurfaceNativeAdapter {
  return {
    admit: (request) => {
      state.admits.push(request);
      return nativeRaster(request);
    },
    replace: (current, request) => {
      state.replacements.push(request);
      expect(current).toBeDefined();
      return nativeRaster(request);
    },
    cleanup: (current) => {
      state.cleanups.push(current);
    },
  };
}

function required(result: ReturnType<typeof createPixelSurface>): PixelSurface {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("pixel surface facade", () => {
  it("forwards bounded decoded RGBA data only with positive Kitty evidence", () => {
    const state = { admits: [], replacements: [], cleanups: [] } as {
      admits: PixelSurfaceNativeRequest[];
      replacements: PixelSurfaceNativeRequest[];
      cleanups: object[];
    };
    const surface = required(
      createPixelSurface({
        adapter: createNativeAdapter(state),
        bounds,
        capability: { kitty: true, profile: "kitty", sessionGeneration: "7" },
        damage: bounds,
        fallback,
        forceCell: false,
        frame: 4,
        height: 2,
        node: node(),
        profile: "kitty",
        resource: { generation: 1, id: 9 },
        rgba,
        updateRate: 30,
        width: 3,
      }),
    );

    const result = surface.admit();
    expect(result).toMatchObject({ ok: true, value: { kind: "raster" } });
    expect(state.admits).toHaveLength(1);
    expect(state.admits[0]).toMatchObject({
      bounds,
      contractId: PIXEL_SURFACE_CONTRACT_ID,
      damage: bounds,
      format: "rgba8",
      frame: 4,
      height: 2,
      profile: "kitty",
      resource: { generation: 1, id: 9 },
      revision: CURRENT_PIXEL_SURFACE_REVISION,
      sessionGeneration: "7",
      updateRate: 30,
      width: 3,
    });
    const request = first(state.admits);
    expect(request.rgba).not.toBe(rgba);
    expect([...request.rgba]).toEqual([...rgba]);
  });

  it("fails closed when capability evidence is absent", () => {
    const state = { admits: [], replacements: [], cleanups: [] } as {
      admits: PixelSurfaceNativeRequest[];
      replacements: PixelSurfaceNativeRequest[];
      cleanups: object[];
    };
    const value = required(
      createPixelSurface({
        ...baseOptions(),
        adapter: createNativeAdapter(state),
        resource: { generation: 1, id: 10 },
      }),
    );
    expect(value.admit()).toMatchObject({ ok: true, value: { kind: "cell-fallback" } });
    expect(state.admits).toHaveLength(0);
  });

  it("does not treat media capability as pixel capability", () => {
    const state = { admits: [], replacements: [], cleanups: [] } as {
      admits: PixelSurfaceNativeRequest[];
      replacements: PixelSurfaceNativeRequest[];
      cleanups: object[];
    };
    const value = required(
      createPixelSurface({
        ...baseOptions(),
        adapter: createNativeAdapter(state),
        capability: { profile: "media", sessionGeneration: "7", state: "supported" },
        profile: "media",
        resource: { generation: 1, id: 10 },
      }),
    );
    expect(value.admit()).toMatchObject({ ok: true, value: { kind: "cell-fallback" } });
    expect(state.admits).toHaveLength(0);
  });

  it.each(["stop", "media"] as const)("fails closed for the %s-only profile", (profile) => {
    const state = { admits: [], replacements: [], cleanups: [] } as {
      admits: PixelSurfaceNativeRequest[];
      replacements: PixelSurfaceNativeRequest[];
      cleanups: object[];
    };
    const value = required(
      createPixelSurface({
        ...baseOptions(),
        adapter: createNativeAdapter(state),
        capability: { kitty: false, profile, sessionGeneration: "7" },
        profile,
        resource: { generation: 1, id: 10 },
      }),
    );
    expect(value.admit()).toMatchObject({ ok: true, value: { kind: "cell-fallback" } });
    expect(state.admits).toHaveLength(0);
  });

  it("honors explicit forced-cell output even with positive capability evidence", () => {
    const state = { admits: [], replacements: [], cleanups: [] } as {
      admits: PixelSurfaceNativeRequest[];
      replacements: PixelSurfaceNativeRequest[];
      cleanups: object[];
    };
    const value = required(
      createPixelSurface({
        ...baseOptions(),
        adapter: createNativeAdapter(state),
        capability: { kitty: true, profile: "kitty", sessionGeneration: "7" },
        forceCell: true,
        profile: "kitty",
        resource: { generation: 1, id: 10 },
      }),
    );
    expect(value.admit()).toMatchObject({
      ok: true,
      value: { kind: "cell-fallback", forcedCell: true },
    });
    expect(state.admits).toHaveLength(0);
  });

  it("keeps replacement generation, damage, and cleanup behind the native adapter", () => {
    const state = { admits: [], replacements: [], cleanups: [] } as {
      admits: PixelSurfaceNativeRequest[];
      replacements: PixelSurfaceNativeRequest[];
      cleanups: object[];
    };
    const value = required(
      createPixelSurface({
        adapter: createNativeAdapter(state),
        bounds,
        capability: { kitty: true, profile: "kitty", sessionGeneration: "8" },
        damage: bounds,
        frame: 1,
        height: 2,
        node: node(),
        profile: "kitty",
        resource: { generation: 1, id: 11 },
        rgba,
        width: 3,
      }),
    );
    expect(value.admit()).toMatchObject({ ok: true, value: { kind: "raster" } });
    const nextDamage = { height: 1, width: 2, x: 1, y: 2 };
    expect(
      value.replace({
        damage: bounds,
        frame: 2,
        resource: { generation: 2, id: 11 },
        rgba: new Uint8Array(rgba),
      }),
    ).toMatchObject({ ok: true, value: { kind: "raster" } });
    expect(state.replacements[0]).toMatchObject({ frame: 2, resource: { generation: 2, id: 11 } });
    expect(value.resource).toEqual({ generation: 2, id: 11 });
    expect(value.dispose()).toMatchObject({ ok: true, value: { disposed: true } });
    expect(value.dispose()).toMatchObject({ ok: true, value: { disposed: true } });
    expect(state.cleanups).toHaveLength(1);
    expect(
      value.replace({ damage: nextDamage, frame: 3, resource: { generation: 3, id: 11 }, rgba }),
    ).toMatchObject({ ok: false });
  });

  it("rejects malformed dimensions and decoded bytes before native admission", () => {
    const options = {
      ...baseOptions(),
      resource: { generation: 1, id: 12 },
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
});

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

function first<Value>(values: readonly Value[]): Value {
  const value = values[0];
  if (value === undefined) throw new Error("expected one value");
  return value;
}
