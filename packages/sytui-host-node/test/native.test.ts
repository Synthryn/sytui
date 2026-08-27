import { existsSync, readFileSync } from "node:fs";
import { basename } from "node:path";

import { describe, expect, it } from "vitest";

import {
  createNativeSession,
  loadNativeBinding,
  NATIVE_BUILD_CONFIGURATION,
  NativeLoaderError,
  resolveNativeArtifactPath,
  selectHostEngine,
} from "../src/index.ts";

describe("host native loader", () => {
  it("keeps native build metadata in the existing host package", () => {
    expect(NATIVE_BUILD_CONFIGURATION).toEqual({
      artifact: "dist/native/sytui-napi.node",
      crate: "sytui-napi",
      packageName: "@sytui/host-node",
      contractId: "sytui.native.slice",
      contractRevision: "0.1",
      specRevision: "0.8",
      napiVersion: 4,
    });
    expect(basename(resolveNativeArtifactPath())).toBe("sytui-napi.node");
  });

  it("loads the built Node-API artifact and disposes an opaque handle", () => {
    const artifactPath = resolveNativeArtifactPath();
    expect(existsSync(artifactPath)).toBe(true);
    expect(readFileSync(artifactPath).byteLength).toBeGreaterThan(0);

    const binding = loadNativeBinding();
    const session = createNativeSession();
    const constructed = new binding.NativeSession();
    expect(typeof binding.create).toBe("function");
    expect(session.isDisposed()).toBe(false);
    expect(constructed.isDisposed()).toBe(false);
    session.dispose();
    constructed.dispose();
    expect(session.isDisposed()).toBe(true);
    expect(constructed.isDisposed()).toBe(true);
    expect(() => session.dispose()).toThrowError(/SYTUI_NAPI_INVALID_STATE/u);
  });

  it("does not silently fall back to the TypeScript engine", () => {
    expect(selectHostEngine()).toBe("native");
    expect(selectHostEngine({ engine: "typescript", allowTypeScriptEngine: true })).toBe(
      "typescript",
    );
    expect(() => selectHostEngine({ engine: "typescript" })).toThrowError(NativeLoaderError);
    expect(() => selectHostEngine({ engine: "typescript" })).toThrowError(
      /SYTUI_NATIVE_ENGINE_MIGRATION_ONLY/u,
    );
  });

  it("reports a missing artifact with an actionable error", () => {
    expect(() => loadNativeBinding({ artifactPath: "dist/native/missing.node" })).toThrowError(
      /SYTUI_NATIVE_ARTIFACT_MISSING/u,
    );
  });

  it("selects one declared artifact for each supported runtime cell", () => {
    expect(
      resolveNativeArtifactPath(undefined, {
        platform: "darwin",
        arch: "arm64",
        runtime: "node",
        runtimeVersion: "22.23.2",
      }),
    ).toBe(resolveNativeArtifactPath("dist/native/sytui-napi.node"));
    expect(
      resolveNativeArtifactPath(undefined, {
        platform: "linux",
        arch: "x64",
        libc: "musl",
        runtime: "bun",
        runtimeVersion: "1.3.14",
      }),
    ).toBe(resolveNativeArtifactPath("dist/native/sytui-napi-linux-x64-musl.node"));
  });

  it("rejects hostile platform cells and runtime API versions before loading", () => {
    expect(() =>
      resolveNativeArtifactPath(undefined, {
        platform: "solaris",
        arch: "x64",
        runtime: "node",
        runtimeVersion: "22.23.2",
      }),
    ).toThrowError(/SYTUI_NATIVE_PLATFORM_UNSUPPORTED/u);
    expect(() =>
      resolveNativeArtifactPath(undefined, {
        platform: "darwin",
        arch: "arm64",
        runtime: "node",
        runtimeVersion: "21.0.0",
      }),
    ).toThrowError(/SYTUI_NATIVE_API_UNSUPPORTED/u);
    expect(() =>
      resolveNativeArtifactPath(undefined, {
        platform: "linux",
        arch: "x64",
        runtime: "node",
        runtimeVersion: "22.23.2",
      }),
    ).toThrowError(/SYTUI_NATIVE_PLATFORM_UNSUPPORTED/u);
  });

  it("exposes bounded input, resize, output, close, and diagnostics through the facade", () => {
    const session = createNativeSession();

    expect(session.diagnostics()).toEqual({
      disposed: false,
      pendingEvents: 0,
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: 0,
      lastFrameRevision: null,
    });
    expect(session.resize(40, 8)).toMatchObject({ columns: 40, rows: 8, woke: true });
    expect(session.feedInput(new Uint8Array([0x1b, 0x5b, 0x41]))).toBe(1);
    expect(session.pendingInputEvents()).toBe(2);
    expect(session.drainInputEvents(2).byteLength).toBeGreaterThan(0);
    expect(session.pendingInputEvents()).toBe(0);

    session.close();
    expect(session.isDisposed()).toBe(true);
    expect(session.diagnostics()).toMatchObject({ disposed: true });
    expect(() => session.close()).toThrowError(/SYTUI_NAPI_INVALID_STATE/u);
  });
});
