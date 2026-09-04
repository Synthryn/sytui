import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  CURRENT_CUSTOM_PAINT_REVISION,
  CUSTOM_PAINT_CONTRACT_ID,
  createCustomPaintRegistry,
  createPixelSurface,
  type CustomPaintNativeRegistryAdapter,
  type CustomPaintNode,
  type CustomPaintNodeInput,
  type PixelSurfaceNativeRequest,
} from "@sytui/core";
import { bindNativePixelSurface, createNativePixelSurfaceSession } from "../src/pixel-surface.ts";
import { nativeSessionHandle } from "../src/native.ts";

const artifactPath =
  process.env.SYTUI_PIXEL_SURFACE_ARTIFACT ??
  fileURLToPath(new URL("../dist/native/sytui-napi.node", import.meta.url));
const artifactSuite = existsSync(artifactPath) ? describe : describe.skip;
const bounds = Object.freeze({ height: 1, width: 2, x: 0, y: 0 });
const fallback = Object.freeze({
  cell: Object.freeze({
    color: Object.freeze({ alpha: 255, blue: 3, green: 2, red: 1 }),
    kind: "solid" as const,
  }),
  kind: "cell" as const,
});
const rgba = new Uint8Array([1, 2, 3, 255, 4, 5, 6, 255]);

interface NativeArtifact {
  readonly create: (options?: { readonly headless?: boolean }) => unknown;
}

interface NativeArtifactSession {
  readonly dispose: () => void;
  readonly isDisposed: () => boolean;
  readonly pixelSurfaceCapability: () => {
    readonly profile: string;
    readonly state: string;
    readonly sessionGeneration: string;
  };
  readonly admitPixelSurface: (request: PixelSurfaceNativeRequest) => {
    readonly receipt: object;
    readonly output: Record<string, unknown>;
  };
  readonly prepareReplacePixelSurface: (
    receipt: object,
    request: PixelSurfaceNativeRequest,
  ) => {
    readonly receipt: object;
    readonly output: Record<string, unknown>;
  };
  readonly commitPixelSurfaceReplacement: (
    current: object,
    replacement: object,
  ) => { readonly prepared: boolean; readonly committed: boolean };
  readonly cleanupPixelSurface: (receipt: object) => object;
}

function isNativeArtifact(value: unknown): value is NativeArtifact {
  return (
    value !== null &&
    typeof value === "object" &&
    "create" in value &&
    typeof value.create === "function"
  );
}

function isNativeArtifactSession(value: unknown): value is NativeArtifactSession {
  return (
    value !== null &&
    typeof value === "object" &&
    "dispose" in value &&
    typeof value.dispose === "function" &&
    "isDisposed" in value &&
    typeof value.isDisposed === "function" &&
    "pixelSurfaceCapability" in value &&
    typeof value.pixelSurfaceCapability === "function" &&
    "admitPixelSurface" in value &&
    typeof value.admitPixelSurface === "function" &&
    "prepareReplacePixelSurface" in value &&
    typeof value.prepareReplacePixelSurface === "function" &&
    "commitPixelSurfaceReplacement" in value &&
    typeof value.commitPixelSurfaceReplacement === "function" &&
    "cleanupPixelSurface" in value &&
    typeof value.cleanupPixelSurface === "function"
  );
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
    id: "artifact.pixel",
    payload: "solid",
    revision: CURRENT_CUSTOM_PAINT_REVISION,
  });
  if (!registered.ok) throw new Error(registered.error.code);
  const result = registry.node({
    bounds,
    damage: bounds,
    id: "artifact.pixel",
    payload: { color: fallback.cell.color, kind: "solid" },
    revision: CURRENT_CUSTOM_PAINT_REVISION,
    semantics: { label: "artifact pixel", role: "image" },
  });
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function nativePaintNode(input: CustomPaintNodeInput): Record<string, unknown> {
  return {
    bounds: input.bounds,
    clip: input.clip ?? null,
    contractId: CUSTOM_PAINT_CONTRACT_ID,
    damage: input.damage,
    fallback,
    id: input.id,
    payload: input.payload,
    payloadKind: input.payload.kind,
    registered: true,
    requiredCapability: null,
    revision: input.revision,
    semantics: input.semantics,
    usage: { payloadBytes: 4, pathCommands: 0, semanticBytes: 13, textBytes: 0 },
    visibleBounds: input.bounds,
  };
}

function rawArtifactSession(): { readonly raw: NativeArtifactSession; readonly session: object } {
  const candidate: unknown = createRequire(import.meta.url)(artifactPath);
  if (!isNativeArtifact(candidate)) throw new Error("native artifact is malformed");
  const value: unknown = candidate.create({ headless: true });
  if (!isNativeArtifactSession(value)) throw new Error("native artifact session is malformed");
  const raw = nativeSessionHandle(value, artifactPath);
  return { raw: value, session: createNativePixelSurfaceSession(raw) };
}

function surface(): ReturnType<typeof requiredSurface> {
  const result = createPixelSurface({
    bounds,
    damage: bounds,
    frame: 1,
    height: 1,
    node: node(),
    resource: { generation: 1, id: 1 },
    rgba,
    width: 2,
  });
  return requiredSurface(result);
}

function requiredSurface(result: ReturnType<typeof createPixelSurface>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function nativeRequestFor(
  sessionGeneration: string,
  generation: number,
  frame: number,
): PixelSurfaceNativeRequest {
  return Object.freeze({
    bounds,
    contractId: "sytui.pixel-surface",
    damage: bounds,
    format: "rgba8",
    frame,
    height: 1,
    id: "artifact.pixel",
    placementId: 1,
    profile: "kitty",
    resource: Object.freeze({ generation, id: 1 }),
    revision: "0.1",
    rgba,
    semantic: Object.freeze({
      copyText: "artifact pixel",
      displayText: "artifact pixel",
      searchText: "artifact pixel",
      semanticText: "artifact pixel",
    }),
    sessionGeneration,
    sourceOrder: 0,
    updateRate: 60,
    width: 2,
    zIndex: 0,
  });
}

artifactSuite("native pixel-surface artifact", () => {
  it("keeps prepare and commit ownership native and cleanup replayable", () => {
    const { raw } = rawArtifactSession();
    const capability = raw.pixelSurfaceCapability();
    const admitted = raw.admitPixelSurface(nativeRequestFor(capability.sessionGeneration, 1, 1));
    const prepared = raw.prepareReplacePixelSurface(
      admitted.receipt,
      nativeRequestFor(capability.sessionGeneration, 2, 2),
    );
    expect(prepared.output.resource.generation).toBe(2);
    expect(raw.commitPixelSurfaceReplacement(admitted.receipt, prepared.receipt)).toEqual({
      committed: true,
      prepared: true,
    });
    const cleanup = raw.cleanupPixelSurface(prepared.receipt);
    expect(Object.keys(cleanup)).toHaveLength(0);
    expect(Object.keys(raw.cleanupPixelSurface(prepared.receipt))).toHaveLength(0);
    raw.dispose();

    const value = surface();
    const { raw: hostRaw, session: hostSession } = rawArtifactSession();
    bindNativePixelSurface(value, hostSession);
    expect(value.admit()).toMatchObject({ ok: true, value: { kind: "raster" } });
    expect(
      value.replace({ frame: 2, resource: { generation: 2, id: value.resource.id }, rgba }),
    ).toMatchObject({ ok: true, value: { kind: "raster" } });
    expect(value.dispose()).toMatchObject({ ok: true });
    hostRaw.dispose();
  });
});
