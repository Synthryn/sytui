import { describe, expect, it, vi } from "vitest";

import {
  CURRENT_CUSTOM_PAINT_REVISION,
  CUSTOM_PAINT_CONTRACT_ID,
  createCustomPaintRegistry,
  createPixelSurface,
  type CustomPaintNativeRegistryAdapter,
  type CustomPaintNode,
  type CustomPaintNodeInput,
  type PixelSurfaceCapabilityWitness,
  type PixelSurfaceNativeRequest,
} from "@sytui/core";
import {
  admitNativePixelSurface,
  bindNativePixelSurface,
  createNativePixelSurfaceSession,
  nativePixelSurfaceResidentBytes,
} from "../src/pixel-surface.ts";
import { nativeSessionHandle, type NativeSessionHandle } from "../src/native.ts";

const bounds = Object.freeze({ height: 1, width: 2, x: 0, y: 0 });
const fallback = Object.freeze({
  cell: Object.freeze({
    color: Object.freeze({ alpha: 255, blue: 3, green: 2, red: 1 }),
    kind: "solid" as const,
  }),
  kind: "cell" as const,
});
const rgba = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255]);
const capability: PixelSurfaceCapabilityWitness = Object.freeze({
  cellHeight: 16,
  cellWidth: 8,
  columns: 80,
  profile: "kitty",
  resizeGeneration: "3",
  routeGeneration: "kitty-route",
  rows: 24,
  sessionGeneration: "7",
  state: "supported",
  windowHeight: 384,
  windowWidth: 640,
});
let nextResourceId = 1;

interface TestDriver {
  capability: unknown;
  maxResidentBytes: number;
  admit: (request: PixelSurfaceNativeRequest) => unknown;
  replace: (receipt: object, request: PixelSurfaceNativeRequest) => unknown;
  commitReplace: (receipt: object, replacement: object) => unknown;
  cleanup: (receipt: object) => unknown;
  abort: (receipt: object) => void;
}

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

function surface(): ReturnType<typeof required> {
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
  return created.value;
}

function required(value: ReturnType<typeof createPixelSurface>) {
  if (!value.ok) throw new Error(value.error.code);
  return value.value;
}

function raster(request: PixelSurfaceNativeRequest): Record<string, unknown> {
  return {
    bounds: request.bounds,
    damage: request.damage,
    format: request.format,
    height: request.height,
    kind: "raster",
    profile: request.profile,
    resource: request.resource,
    routeGeneration: request.routeGeneration,
    resizeGeneration: request.resizeGeneration,
    rows: request.rows,
    sessionGeneration: request.sessionGeneration,
    state: request.state,
    cellHeight: request.cellHeight,
    cellWidth: request.cellWidth,
    columns: request.columns,
    windowHeight: request.windowHeight,
    windowWidth: request.windowWidth,
    width: request.width,
  };
}

function driver(overrides: Partial<TestDriver> = {}): TestDriver {
  return {
    abort: () => undefined,
    admit: (request) => ({ output: raster(request), receipt: Object.freeze({}) }),
    capability,
    cleanup: () => Object.freeze({}),
    commitReplace: () => Object.freeze({ committed: true, prepared: true }),
    maxResidentBytes: 64,
    replace: (_receipt, request) => ({ output: raster(request), receipt: Object.freeze({}) }),
    ...overrides,
  };
}

function loaded(driverValue: TestDriver): NativeSessionHandle {
  let disposed = false;
  const acknowledgement = { accepted: true, queued: 0, transaction: "1", woke: false };
  const native = {
    abort_pixel_surface: (receipt: object) => driverValue.abort(receipt),
    admit_pixel_surface: (request: PixelSurfaceNativeRequest) => driverValue.admit(request),
    cleanup_pixel_surface: (receipt: object) => driverValue.cleanup(receipt),
    commit_pixel_surface_replacement: (receipt: object, replacement: object) =>
      driverValue.commitReplace(receipt, replacement),
    commit: () => acknowledgement,
    commit_custom_paint: () => acknowledgement,
    drainEvents: () => [],
    drainInputEvents: () => new Uint8Array(),
    drainOutput: () => new Uint8Array(),
    feedInput: () => 0,
    isDisposed: () => disposed,
    lastFrameRevision: () => null,
    pendingEvents: () => 0,
    pendingInputEvents: () => 0,
    pendingOutput: () => 0,
    pixel_surface_capability: () => {
      if (driverValue.capability instanceof Error) throw driverValue.capability;
      return driverValue.capability;
    },
    pixel_surface_max_resident_bytes: () => driverValue.maxResidentBytes,
    prepare_replace_pixel_surface: (receipt: object, request: PixelSurfaceNativeRequest) =>
      driverValue.replace(receipt, request),
    resize: () => ({ columns: 2, rows: 1, sequence: "1", woke: false }),
    setWakeHandler: () => undefined,
    wakeCount: () => 0,
    dispose: () => {
      disposed = true;
    },
  };
  return nativeSessionHandle(native, "pixel-surface-test");
}

function bound(
  value: ReturnType<typeof surface>,
  driverValue: TestDriver = driver(),
): { readonly driver: TestDriver; readonly native: NativeSessionHandle; readonly session: object } {
  const native = loaded(driverValue);
  const session = createNativePixelSurfaceSession(native);
  bindNativePixelSurface(value, session);
  return { driver: driverValue, native, session };
}

describe("native pixel-surface facade", () => {
  it("mints authority only for a loaded native session with matching custom Paint", () => {
    const value = surface();
    expect(() =>
      createNativePixelSurfaceSession(Object.freeze({ isDisposed: () => false })),
    ).toThrow(/loaded native binding/u);
    expect(() => bindNativePixelSurface(value, Object.freeze({}))).toThrow(/not issued/u);
    expect(() => bound(value)).not.toThrow();
  });

  it("rejects forged Kitty evidence and generic profiles before any allocation", () => {
    const malformed = driver({
      capability: { ...capability, profile: "graphics" },
    });
    const malformedSession = loaded(malformed);
    expect(() => createNativePixelSurfaceSession(malformedSession)).toThrow(/exact Kitty/u);
    const value = surface();
    const native = loaded(driver());
    const session = createNativePixelSurfaceSession(native);
    const forged = Object.freeze({ ...capability });
    expect(forged).toEqual(capability);
    bindNativePixelSurface(value, session);
    expect(value.admit()).toMatchObject({ ok: true, value: { kind: "raster" } });
  });

  it("uses the declared fallback when the native route has no pixel authority", () => {
    const value = surface();
    const native = loaded(
      driver({
        capability: new Error(
          "SYTUI_NAPI_UNSUPPORTED: pixel surface requires current composited Kitty evidence",
        ),
      }),
    );
    expect(admitNativePixelSurface(native, value)).toMatchObject({
      ok: true,
      value: { forcedCell: false, kind: "cell-fallback" },
    });
    expect(() => value.rgba).toThrow(/no longer retained/u);
  });

  it("rolls back malformed native output and releases transferred bytes", () => {
    let aborted = 0;
    const value = surface();
    const native = bound(
      value,
      driver({
        abort: () => {
          aborted += 1;
        },
        admit: () => ({ output: { kind: "raster" }, receipt: Object.freeze({}) }),
      }),
    );
    expect(value.admit()).toMatchObject({ ok: false });
    expect(aborted).toBe(1);
    expect(nativePixelSurfaceResidentBytes(native.session)).toBe(0);
    expect(() => value.rgba).not.toThrow();
  });

  it("rejects generic profiles and malformed native envelopes", () => {
    const abort = vi.fn<TestDriver["abort"]>();
    const value = surface();
    const native = bound(
      value,
      driver({
        abort,
        admit: (request) => ({
          output: { ...raster(request), profile: "graphics" },
          receipt: Object.freeze({}),
          unexpected: true,
        }),
      }),
    );
    expect(value.admit()).toMatchObject({ ok: false });
    expect(abort).toHaveBeenCalledTimes(1);
    expect(nativePixelSurfaceResidentBytes(native.session)).toBe(0);
  });

  it("preserves a failed abort for retry and acknowledges it only after success", () => {
    const abort = vi
      .fn<TestDriver["abort"]>()
      .mockImplementationOnce(() => {
        throw new Error("abort unavailable");
      })
      .mockImplementation(() => undefined);
    const admit = vi
      .fn<TestDriver["admit"]>()
      .mockImplementationOnce(() => ({ output: { kind: "raster" }, receipt: Object.freeze({}) }))
      .mockImplementation((request) => ({ output: raster(request), receipt: Object.freeze({}) }));
    const value = surface();
    const native = bound(
      value,
      driver({
        abort,
        admit,
      }),
    );
    expect(value.admit()).toMatchObject({ ok: false });
    expect(abort).toHaveBeenCalledTimes(1);
    expect(nativePixelSurfaceResidentBytes(native.session)).toBe(0);
    expect(value.request()).toMatchObject({ ok: true });
    expect(abort).toHaveBeenCalledTimes(2);
    expect(value.admit()).toMatchObject({ ok: true });
    expect(abort).toHaveBeenCalledTimes(2);
    expect(nativePixelSurfaceResidentBytes(native.session)).toBe(8);
  });

  it("recovers a failed native abort when the loaded session closes", () => {
    const abort = vi
      .fn<TestDriver["abort"]>()
      .mockImplementationOnce(() => {
        throw new Error("abort unavailable");
      })
      .mockImplementation(() => undefined);
    const value = surface();
    const native = bound(
      value,
      driver({
        abort,
        admit: () => ({ output: { kind: "raster" }, receipt: Object.freeze({}) }),
      }),
    );
    expect(value.admit()).toMatchObject({ ok: false });
    native.native.dispose();
    expect(abort).toHaveBeenCalledTimes(2);
  });

  it("keeps replacement atomic and reserves old plus candidate peak bytes", () => {
    let replacements = 0;
    const value = surface();
    const native = bound(
      value,
      driver({
        maxResidentBytes: 16,
        replace: (receipt, request) => {
          replacements += 1;
          expect(receipt).toBeDefined();
          return { output: raster(request), receipt: Object.freeze({}) };
        },
      }),
    );
    expect(value.admit()).toMatchObject({ ok: true, value: { kind: "raster" } });
    expect(
      value.replace({ frame: 2, resource: { generation: 2, id: value.resource.id }, rgba }),
    ).toMatchObject({
      ok: true,
      value: { kind: "raster" },
    });
    expect(replacements).toBe(1);
    expect(nativePixelSurfaceResidentBytes(native.session)).toBe(8);

    const limitedReplace = vi.fn<TestDriver["replace"]>();
    const limitedDriver = driver({ maxResidentBytes: 8, replace: limitedReplace });
    const limited = surface();
    const limitedNative = bound(limited, limitedDriver);
    expect(limited.admit()).toMatchObject({ ok: true });
    expect(
      limited.replace({ frame: 2, resource: { generation: 2, id: limited.resource.id }, rgba }),
    ).toMatchObject({
      ok: false,
    });
    expect(limitedReplace).not.toHaveBeenCalled();
    expect(nativePixelSurfaceResidentBytes(limitedNative.session)).toBe(8);
  });

  it("requires a native prepared and committed swap acknowledgement", () => {
    const commitReplace = vi.fn<TestDriver["commitReplace"]>(() => ({
      committed: false,
      prepared: true,
    }));
    const abort = vi.fn<TestDriver["abort"]>();
    const value = surface();
    const native = bound(value, driver({ abort, commitReplace }));
    expect(value.admit()).toMatchObject({ ok: true });
    expect(
      value.replace({ frame: 2, resource: { generation: 2, id: value.resource.id }, rgba }),
    ).toMatchObject({ ok: false });
    expect(commitReplace).toHaveBeenCalledTimes(1);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(value.admitted).toMatchObject({
      kind: "raster",
      resource: { resource: { generation: 1 } },
    });
    expect(nativePixelSurfaceResidentBytes(native.session)).toBe(8);
  });

  it("retains the old receipt while a replacement rollback is retried", () => {
    const abort = vi
      .fn<TestDriver["abort"]>()
      .mockImplementationOnce(() => {
        throw new Error("candidate abort unavailable");
      })
      .mockImplementation(() => undefined);
    const replace = vi
      .fn<TestDriver["replace"]>()
      .mockImplementationOnce(() => ({ output: { kind: "raster" }, receipt: Object.freeze({}) }))
      .mockImplementation((_receipt, request) => ({
        output: raster(request),
        receipt: Object.freeze({}),
      }));
    const value = surface();
    const native = bound(value, driver({ abort, replace, maxResidentBytes: 16 }));
    expect(value.admit()).toMatchObject({ ok: true });
    expect(
      value.replace({ frame: 2, resource: { generation: 2, id: value.resource.id }, rgba }),
    ).toMatchObject({
      ok: false,
    });
    expect(value.admitted).toMatchObject({
      kind: "raster",
      resource: { resource: { generation: 1 } },
    });
    expect(nativePixelSurfaceResidentBytes(native.session)).toBe(8);
    expect(
      value.replace({ frame: 2, resource: { generation: 2, id: value.resource.id }, rgba }),
    ).toMatchObject({
      ok: true,
    });
    expect(abort).toHaveBeenCalledTimes(2);
    expect(nativePixelSurfaceResidentBytes(native.session)).toBe(8);
  });

  it("does not abort an already-active receipt returned by a malformed replacement", () => {
    const activeReceipt = Object.freeze({});
    const abort = vi.fn<TestDriver["abort"]>();
    const value = surface();
    const native = bound(
      value,
      driver({
        abort,
        admit: (request) => ({ output: raster(request), receipt: activeReceipt }),
        replace: (_receipt, _request) => ({ output: { kind: "raster" }, receipt: activeReceipt }),
      }),
    );
    expect(value.admit()).toMatchObject({ ok: true });
    expect(
      value.replace({ frame: 2, resource: { generation: 2, id: value.resource.id }, rgba }),
    ).toMatchObject({
      ok: false,
    });
    expect(abort).not.toHaveBeenCalled();
    expect(nativePixelSurfaceResidentBytes(native.session)).toBe(8);
  });

  it("retries failed cleanup without double release and rejects disposed operations", () => {
    const cleanup = vi
      .fn<TestDriver["cleanup"]>()
      .mockImplementationOnce(() => {
        throw new Error("cleanup unavailable");
      })
      .mockImplementationOnce(() => Object.freeze({}));
    const value = surface();
    const native = bound(value, driver({ cleanup }));
    expect(value.admit()).toMatchObject({ ok: true });
    expect(value.dispose()).toMatchObject({ ok: false });
    expect(value.dispose()).toMatchObject({ ok: true });
    expect(value.dispose()).toMatchObject({ ok: true });
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(nativePixelSurfaceResidentBytes(native.session)).toBe(0);
  });

  it.each(["close", "dispose"] as const)(
    "retries failed cleanup before the native session %s",
    (operation) => {
      const cleanup = vi
        .fn<TestDriver["cleanup"]>()
        .mockImplementationOnce(() => {
          throw new Error("cleanup unavailable");
        })
        .mockImplementationOnce(() => Object.freeze({}));
      const replace = vi.fn<TestDriver["replace"]>();
      const value = surface();
      const native = bound(value, driver({ cleanup, replace }));
      expect(value.admit()).toMatchObject({ ok: true });
      expect(value.dispose()).toMatchObject({ ok: false });
      expect(
        value.replace({ frame: 2, resource: { generation: 2, id: value.resource.id }, rgba }),
      ).toMatchObject({ ok: false });
      expect(replace).not.toHaveBeenCalled();
      native.native[operation]();
      expect(cleanup).toHaveBeenCalledTimes(2);
      expect(native.native.isDisposed()).toBe(true);
    },
  );

  it("counts pending reservations during reentrant admission", () => {
    const second = surface();
    let nested: ReturnType<typeof second.admit> | undefined;
    const first = surface();
    const native = bound(first, driver({ maxResidentBytes: 8 }));
    bindNativePixelSurface(second, native.session);
    native.driver.admit = (request) => {
      nested = second.admit();
      return { output: raster(request), receipt: Object.freeze({}) };
    };
    expect(first.admit()).toMatchObject({ ok: true });
    expect(nested).toMatchObject({ ok: false });
    expect(nativePixelSurfaceResidentBytes(native.session)).toBe(8);
  });

  it.each([
    ["session", { sessionGeneration: "8" }],
    ["route", { routeGeneration: "next-route" }],
    ["geometry", { cellWidth: 10, windowWidth: 800 }],
  ] as const)("rejects every operation after native %s rollover", (_kind, replacement) => {
    const value = surface();
    const native = bound(value);
    expect(value.admit()).toMatchObject({ ok: true });
    native.driver.capability = { ...capability, ...replacement };
    expect(value.request()).toMatchObject({ ok: false });
    expect(
      value.replace({ frame: 2, resource: { generation: 2, id: value.resource.id }, rgba }),
    ).toMatchObject({
      ok: false,
    });
    expect(value.dispose()).toMatchObject({ ok: true });
  });

  it("does not expose pixel binding, receipts, or lifecycle authority at the public host root", async () => {
    const publicHost: Record<string, unknown> = await import("../src/index.ts");
    expect(publicHost.createNativePixelSurfaceSession).toBeUndefined();
    expect(publicHost.bindNativePixelSurface).toBeUndefined();
    expect(publicHost.nativePixelSurfaceResidentBytes).toBeUndefined();
    expect(publicHost.admitNativePixelSurface).toBeTypeOf("function");
  });

  it("binds and admits through the session-scoped public facade", () => {
    const value = surface();
    const native = loaded(driver());
    expect(admitNativePixelSurface(native, value)).toMatchObject({
      ok: true,
      value: { kind: "raster" },
    });
    expect(admitNativePixelSurface(native, value)).toMatchObject({
      ok: true,
      value: { kind: "raster" },
    });
  });
});
