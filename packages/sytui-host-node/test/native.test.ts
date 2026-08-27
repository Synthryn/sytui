import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";

import { describe, expect, it } from "vitest";

import {
  createNativeSession,
  loadNativeBinding,
  NATIVE_BUILD_CONFIGURATION,
  NativeLoaderError,
  resolveNativeArtifactPath,
  selectHostEngine,
} from "../src/index.ts";
import { readNativeArtifactManifest, verifyArtifactIntegrity } from "../src/native-artifact.ts";
import { selectAttestedProvenanceCell } from "../src/native-loader.ts";

function testArtifactFailure(code: string, message: string, path?: string): Error {
  const location = path === undefined ? "" : ` (${path})`;
  return new Error(`${code}: ${message}${location}`);
}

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

  it("rejects an undeclared artifact path before loading", () => {
    expect(() => loadNativeBinding({ artifactPath: "dist/native/missing.node" })).toThrowError(
      /manifest-declared artifact/u,
    );
  });

  it("rejects a tampered artifact and descriptors without an authenticated checksum", () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-native-loader-"));
    const artifactPath = join(directory, "native.node");
    try {
      writeFileSync(artifactPath, "native bytes");
      expect(() =>
        verifyArtifactIntegrity(
          artifactPath,
          { path: "dist/native/native.node", napiVersion: 4, sha256: "0".repeat(64) },
          testArtifactFailure,
        ),
      ).toThrowError(/checksum/u);
      expect(() =>
        verifyArtifactIntegrity(
          artifactPath,
          { path: "dist/native/native.node", napiVersion: 4 },
          testArtifactFailure,
        ),
      ).toThrowError(/authenticated checksum/u);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("rejects tampered and missing native attestation metadata", () => {
    const artifactPath = resolveNativeArtifactPath();
    const attestationPath = `${artifactPath}.provenance.json`;
    const original = readFileSync(attestationPath, "utf8");
    try {
      writeFileSync(
        attestationPath,
        original.replace(/"sha256": "[a-f0-9]{64}"/u, `"sha256": "${"0".repeat(64)}"`),
      );
      expect(() => loadNativeBinding()).toThrowError(/attestation/u);
      rmSync(attestationPath);
      expect(() => loadNativeBinding()).toThrowError(/attestation/u);
    } finally {
      writeFileSync(attestationPath, original);
    }
  });

  it("fails closed when the generated checksum manifest is missing", () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-native-loader-"));
    const configPath = join(directory, "native-artifacts.json");
    const packageManifestPath = join(directory, "package.json");
    try {
      writeFileSync(
        configPath,
        JSON.stringify({
          packageName: "@sytui/host-node",
          crate: "sytui-napi",
          runtimeAbi: "node-api-4",
          artifactExtension: ".node",
          compatibilityArtifact: "dist/native/sytui-napi.node",
          install: { downloads: false, fallback: false, mode: "packaged-artifact" },
          cells: [
            {
              id: "darwin-arm64",
              abi: "node-api-4",
              artifact: "dist/native/sytui-napi.node",
            },
          ],
        }),
      );
      writeFileSync(
        packageManifestPath,
        JSON.stringify({
          name: "@sytui/host-node",
          engines: { node: ">=22 <25", bun: ">=1.3 <2" },
        }),
      );
      expect(() =>
        readNativeArtifactManifest(
          configPath,
          packageManifestPath,
          directory,
          NATIVE_BUILD_CONFIGURATION,
          testArtifactFailure,
        ),
      ).toThrowError(/generated native artifact manifest/u);
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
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
      resolveNativeArtifactPath("dist/native/sytui-napi-linux-x64-musl.node", {
        platform: "linux",
        arch: "x64",
        libc: "musl",
        runtime: "bun",
        runtimeVersion: "1.3.14",
      }),
    ).toBe(
      resolveNativeArtifactPath(undefined, {
        platform: "linux",
        arch: "x64",
        libc: "musl",
        runtime: "bun",
        runtimeVersion: "1.3.14",
      }),
    );
  });

  it("selects exactly one aggregate provenance record for every native cell", () => {
    const first = {
      cell: "darwin-arm64",
      target: "aarch64-apple-darwin",
      artifact: { path: "dist/native/sytui-napi.node", sha256: "a".repeat(64), bytes: 1 },
    };
    const second = {
      cell: "linux-x64-gnu",
      target: "x86_64-unknown-linux-gnu",
      artifact: {
        path: "dist/native/sytui-napi-linux-x64-gnu.node",
        sha256: "b".repeat(64),
        bytes: 2,
      },
    };
    const aggregate = {
      aggregate: true,
      cell: first.cell,
      target: first.target,
      cells: [first, second],
    };
    expect(selectAttestedProvenanceCell(aggregate, second.cell)).toEqual(second);
    expect(selectAttestedProvenanceCell(aggregate, "linux-arm64-gnu")).toBeNull();
    expect(
      selectAttestedProvenanceCell({ ...aggregate, cells: [first, second, second] }, second.cell),
    ).toBeNull();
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
