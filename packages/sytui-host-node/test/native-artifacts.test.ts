import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const PACKAGE_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CONFIG_PATH = join(PACKAGE_ROOT, "native-artifacts.json");
const BUILD_SCRIPT = join(PACKAGE_ROOT, "scripts", "build-native.mjs");

interface NativeArtifactCell {
  readonly id: string;
  readonly os: string;
  readonly arch: string;
  readonly libc: string | null;
  readonly platformAbi: string;
  readonly abi: string;
  readonly target: string;
  readonly artifact: string;
}

interface NativeArtifactConfig {
  readonly schemaVersion: string;
  readonly packageName: string;
  readonly crate: string;
  readonly runtimeAbi: string;
  readonly compatibilityArtifact: string;
  readonly install: Readonly<{
    readonly downloads: boolean;
    readonly fallback: boolean;
    readonly mode: string;
  }>;
  readonly noticeFiles: readonly string[];
  readonly cells: readonly NativeArtifactCell[];
}

function readConfig(): NativeArtifactConfig {
  return JSON.parse(readFileSync(CONFIG_PATH, "utf8")) as NativeArtifactConfig;
}

function builtArtifact(manifest: {
  readonly built?: {
    readonly artifact?: {
      readonly path?: string;
      readonly sha256?: string;
      readonly bytes?: number;
    };
  };
}): { readonly path: string; readonly sha256: string } {
  const artifact = manifest.built?.artifact;
  if (artifact?.path === undefined || artifact.sha256 === undefined) {
    throw new Error("native build metadata has no artifact digest");
  }
  return { path: artifact.path, sha256: artifact.sha256 };
}

describe("native artifact release matrix", () => {
  it("declares every supported ABI cell without an install-time fallback", () => {
    const config = readConfig();
    expect(config).toMatchObject({
      schemaVersion: "0.1",
      packageName: "@sytui/host-node",
      crate: "sytui-napi",
      runtimeAbi: "node-api-4",
      compatibilityArtifact: "dist/native/sytui-napi.node",
      install: { downloads: false, fallback: false, mode: "packaged-artifact" },
      noticeFiles: ["LICENSE", "THIRD-PARTY-NOTICES"],
    });
    expect(config.cells.map(({ id }) => id)).toEqual([
      "darwin-arm64",
      "darwin-x64",
      "linux-arm64-gnu",
      "linux-x64-gnu",
      "linux-arm64-musl",
      "linux-x64-musl",
      "win32-arm64",
      "win32-x64",
    ]);
    expect(new Set(config.cells.map(({ target }) => target)).size).toBe(config.cells.length);
    for (const cell of config.cells) {
      expect(cell.artifact).toMatch(/^dist\/native\/sytui-napi(?:-[a-z0-9-]+)?\.node$/u);
      expect(cell.target.length).toBeGreaterThan(0);
      expect(cell.platformAbi.length).toBeGreaterThan(0);
      expect(cell.abi).toBe("node-api-4");
      expect(cell.os).toMatch(/^(darwin|linux|win32)$/u);
      expect(cell.arch).toMatch(/^(arm64|x64)$/u);
    }
    expect(config.cells.filter(({ os }) => os === "linux").map(({ libc }) => libc)).toEqual([
      "gnu",
      "gnu",
      "musl",
      "musl",
    ]);
    expect(config.cells.filter(({ os }) => os !== "linux").every(({ libc }) => libc === null)).toBe(
      true,
    );
  });

  it("rejects an undeclared platform before invoking cargo", () => {
    const result = spawnSync(process.execPath, [BUILD_SCRIPT], {
      cwd: PACKAGE_ROOT,
      env: { ...process.env, SYTUI_NATIVE_CELL: "freebsd-x64" },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(`${result.stdout}\n${result.stderr}`).toContain("SYTUI_NATIVE_CELL_UNSUPPORTED");
  });

  it.skipIf(!existsSync(join(PACKAGE_ROOT, "dist", "native", "manifest.json")))(
    "records checksums and notice hooks for a built artifact",
    () => {
      const manifestPath = join(PACKAGE_ROOT, "dist", "native", "manifest.json");
      const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
        readonly built?: {
          readonly artifact?: {
            readonly path?: string;
            readonly sha256?: string;
            readonly bytes?: number;
          };
          readonly symbol?: { readonly symbol?: string };
        };
      };
      expect(manifest.built?.artifact?.sha256).toMatch(/^[a-f0-9]{64}$/u);
      expect(manifest.built?.artifact?.bytes).toBeGreaterThan(0);
      expect(manifest.built?.symbol?.symbol).toBe("napi_register_module_v1");
      const artifact = builtArtifact(manifest);
      const artifactPath = artifact.path;
      expect(artifactPath).toMatch(/^dist\/native\/sytui-napi(?:-[a-z0-9-]+)?\.node$/u);
      const checksum = readFileSync(`${join(PACKAGE_ROOT, artifactPath)}.sha256`, "utf8");
      expect(checksum).toContain(artifact.sha256);
      const provenance = JSON.parse(
        readFileSync(join(PACKAGE_ROOT, "dist", "native", "provenance.json"), "utf8"),
      ) as {
        readonly notices?: { readonly required?: boolean; readonly files?: readonly unknown[] };
      };
      expect(provenance.notices?.required).toBe(true);
      expect(provenance.notices?.files).toHaveLength(2);
    },
  );
});
