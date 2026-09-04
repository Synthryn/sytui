import { describe, expect, it, vi } from "vitest";

import {
  CURRENT_CUSTOM_PAINT_REVISION,
  CUSTOM_PAINT_CONTRACT_ID,
  createCustomPaintRegistry,
  createPixelSurface,
  type CustomPaintNativeRegistryAdapter,
  type CustomPaintNodeInput,
  type CustomPaintNode,
  type PixelSurfaceNativeRequest,
} from "@sytui/core";
import {
  bindNativePixelSurface,
  createNativePixelSurfaceSession,
  nativePixelSurfaceResidentBytes,
  type NativePixelSurfaceDriver,
} from "../src/index.ts";

const bounds = Object.freeze({ height: 1, width: 2, x: 0, y: 0 });
const fallback = Object.freeze({
  cell: Object.freeze({
    color: Object.freeze({ alpha: 255, blue: 3, green: 2, red: 1 }),
    kind: "solid" as const,
  }),
  kind: "cell" as const,
});
const rgba = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255]);
let nextResourceId = 1;

function node(): CustomPaintNode {
  const nativePaint: CustomPaintNativeRegistryAdapter = {
    instantiate: nativePaintNode,
    node: nativePaintNode,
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
    id: "host.pixel",
    payload: "solid",
    revision: CURRENT_CUSTOM_PAINT_REVISION,
  });
  if (!registered.ok) throw new Error(registered.error.code);
  const result = registry.node({
    bounds,
    damage: bounds,
    id: "host.pixel",
    payload: { color: fallback.cell.color, kind: "solid" },
    revision: CURRENT_CUSTOM_PAINT_REVISION,
    semantics: { label: "host pixel", role: "image" },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function nativePaintNode(request: CustomPaintNodeInput): Record<string, unknown> {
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
    usage: { payloadBytes: 4, pathCommands: 0, semanticBytes: 10, textBytes: 0 },
    visibleBounds: request.bounds,
  };
}

function surface(options: { readonly adapter?: NativePixelSurfaceDriver } = {}) {
  const created = createPixelSurface({
    bounds,
    damage: bounds,
    fallback,
    frame: 1,
    height: 1,
    node: node(),
    resource: { generation: 1, id: nextResourceId++ },
    rgba,
    width: 2,
  });
  if (!created.ok) throw new Error(created.error.code);
  if (options.adapter !== undefined) {
    const session = createNativePixelSurfaceSession(options.adapter);
    bindNativePixelSurface(created.value, session);
  }
  return created.value;
}

function raster(request: PixelSurfaceNativeRequest) {
  return {
    bounds: request.bounds,
    damage: request.damage,
    format: request.format,
    height: request.height,
    kind: "raster" as const,
    resource: request.resource,
    sessionGeneration: request.sessionGeneration,
    width: request.width,
  };
}

function driver(overrides: Partial<NativePixelSurfaceDriver> = {}): NativePixelSurfaceDriver {
  const sessionIdentity = Object.freeze({});
  return {
    abort: () => undefined,
    admit: (request) => ({ output: raster(request), receipt: Object.freeze({}) }),
    capability: { profile: "kitty", sessionGeneration: "7", state: "supported" },
    cleanup: () => Object.freeze({}),
    maxResidentBytes: 64,
    replace: (receipt, request) => {
      expect(receipt).toBeDefined();
      return { output: raster(request), receipt: Object.freeze({}) };
    },
    sessionIdentity,
    ...overrides,
  };
}

describe("native pixel-surface facade", () => {
  it("injects one session authority and keeps the adapter out of surface options", () => {
    const calls: PixelSurfaceNativeRequest[] = [];
    const native = driver({
      admit: (request) => (
        calls.push(request),
        { output: raster(request), receipt: Object.freeze({}) }
      ),
    });
    const value = surface({ adapter: native });
    expect(value.admit()).toMatchObject({ ok: true, value: { kind: "raster" } });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.profile).toBe("kitty");
    expect(calls[0]?.sessionGeneration).toBe("7");
    expect(value.request()).toMatchObject({ ok: false });
    expect(() => value.bytes).toThrow(/no longer retained/u);
  });

  it("rejects generic graphics capability and forged session identities", () => {
    const malformed = driver();
    Object.defineProperty(malformed, "capability", {
      configurable: false,
      enumerable: true,
      value: { profile: "graphics", sessionGeneration: "7", state: "supported" },
      writable: false,
    });
    expect(() => createNativePixelSurfaceSession(malformed)).toThrow(/exact Kitty/u);
    const value = surface();
    expect(() => bindNativePixelSurface(value, Object.freeze({}))).toThrow(/not issued/u);
    const session = createNativePixelSurfaceSession(driver());
    bindNativePixelSurface(value, session);
    expect(() => bindNativePixelSurface(value, session)).toThrow(/already bound/u);
  });

  it("rolls back malformed native receipts without retaining or exposing pixels", () => {
    let aborted = 0;
    const value = surface({
      adapter: driver({
        abort: () => {
          aborted += 1;
        },
        admit: () => ({ output: { kind: "raster" }, receipt: Object.freeze({}) }),
      }),
    });
    expect(value.admit()).toMatchObject({ ok: false });
    expect(aborted).toBe(1);
    expect(() => value.rgba).not.toThrow();
    expect(value.dispose()).toMatchObject({ ok: true });
    expect(() => value.request()).not.toThrow();
    expect(value.request()).toMatchObject({ ok: false });
    expect(() => value.bytes).toThrow(/no longer retained/u);
  });

  it("rejects generic profile/state fields even when the session is Kitty-capable", () => {
    let aborted = 0;
    const value = surface({
      adapter: driver({
        abort: () => {
          aborted += 1;
        },
        admit: (request) => ({
          output: { ...raster(request), profile: "graphics" },
          receipt: Object.freeze({}),
        }),
      }),
    });
    expect(value.admit()).toMatchObject({ ok: false });
    expect(aborted).toBe(1);
  });

  it("makes replacement and cleanup idempotent through native-issued receipts", () => {
    let cleanups = 0;
    const value = surface({
      adapter: driver({
        cleanup: () => {
          cleanups += 1;
          return Object.freeze({});
        },
      }),
    });
    expect(value.admit()).toMatchObject({ ok: true, value: { kind: "raster" } });
    expect(
      value.replace({ frame: 2, resource: { generation: 2, id: value.resource.id }, rgba }),
    ).toMatchObject({ ok: true, value: { kind: "raster" } });
    expect(value.dispose()).toMatchObject({ ok: true });
    expect(value.dispose()).toMatchObject({ ok: true });
    expect(cleanups).toBe(1);
  });

  it("retries a failed cleanup without double-releasing a committed receipt", () => {
    const cleanup = vi
      .fn<NativePixelSurfaceDriver["cleanup"]>()
      .mockImplementationOnce(() => {
        throw new Error("cleanup unavailable");
      })
      .mockImplementationOnce(() => Object.freeze({}));
    const native = driver({ cleanup });
    const session = createNativePixelSurfaceSession(native);
    const value = surface();
    bindNativePixelSurface(value, session);
    expect(value.admit()).toMatchObject({ ok: true, value: { kind: "raster" } });
    expect(value.dispose()).toMatchObject({ ok: false });
    expect(value.dispose()).toMatchObject({ ok: true });
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(nativePixelSurfaceResidentBytes(session)).toBe(0);
  });

  it("enforces the aggregate host allocation bound before retaining a second resource", () => {
    const shared = driver({ maxResidentBytes: 8 });
    const session = createNativePixelSurfaceSession(shared);
    const first = surface();
    const second = surface();
    bindNativePixelSurface(first, session);
    bindNativePixelSurface(second, session);
    expect(first.admit()).toMatchObject({ ok: true, value: { kind: "raster" } });
    expect(second.admit()).toMatchObject({ ok: false });
    expect(nativePixelSurfaceResidentBytes(session)).toBe(8);
    expect(first.dispose()).toMatchObject({ ok: true });
    expect(nativePixelSurfaceResidentBytes(session)).toBe(0);
  });

  it("requires a fresh surface and authority after session-generation rollover", () => {
    const firstSession = createNativePixelSurfaceSession(driver());
    const first = surface();
    bindNativePixelSurface(first, firstSession);
    expect(first.admit()).toMatchObject({ ok: true, value: { kind: "raster" } });
    expect(first.dispose()).toMatchObject({ ok: true });

    const nextDriver = driver({
      capability: { profile: "kitty", sessionGeneration: "8", state: "supported" },
    });
    const nextSession = createNativePixelSurfaceSession(nextDriver);
    const next = surface();
    bindNativePixelSurface(next, nextSession);
    expect(next.admit()).toMatchObject({ ok: true, value: { kind: "raster" } });
    expect(() => bindNativePixelSurface(first, nextSession)).toThrow(/already bound/u);
  });
});
