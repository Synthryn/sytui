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
});
