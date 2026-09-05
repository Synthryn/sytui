import { dirname } from "node:path";
import { existsSync, rmSync, statSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import { loadVerifiedNativeArtifact } from "../src/native-artifact-load.ts";

describe("native artifact snapshot loading", () => {
  it("uses and removes a private snapshot when Linux procfs is unavailable", () => {
    let loadedPath = "";
    let snapshotMode = 0;
    let directoryMode = 0;
    const exports = Object.freeze({ create: () => undefined });
    vi.spyOn(process, "dlopen").mockImplementation((module, filename) => {
      loadedPath = filename;
      snapshotMode = statSync(filename).mode & 0o777;
      directoryMode = statSync(dirname(filename)).mode & 0o777;
      Reflect.set(module, "exports", exports);
    });

    expect(
      loadVerifiedNativeArtifact("linux-no-proc-success", Buffer.from("verified"), {
        descriptorPathAvailable: () => false,
        platform: "linux",
      }),
    ).toBe(exports);
    expect(loadedPath).toContain("sytui-native-");
    expect(snapshotMode).toBe(0o400);
    expect(directoryMode).toBe(0o700);
    expect(existsSync(loadedPath)).toBe(false);
  });

  it("reports the procfs remedy without exposing its private snapshot path", () => {
    vi.spyOn(process, "dlopen").mockImplementation((_module, filename) => {
      throw new Error(`private path: ${filename}`);
    });

    expect(() =>
      loadVerifiedNativeArtifact("linux-no-proc-failure", Buffer.from("verified"), {
        descriptorPathAvailable: () => false,
        platform: "linux",
      }),
    ).toThrowError(
      "secure native loading requires /proc/self/fd or an executable OS temporary directory",
    );
  });

  it("retains one Windows snapshot for the cached module lifetime", () => {
    let loadedPath = "";
    const exports = Object.freeze({ create: () => undefined });
    const dlopen = vi.spyOn(process, "dlopen").mockImplementation((module, filename) => {
      loadedPath = filename;
      Reflect.set(module, "exports", exports);
    });

    const first = loadVerifiedNativeArtifact("windows-cache", Buffer.from("verified"), {
      platform: "win32",
    });
    const second = loadVerifiedNativeArtifact("windows-cache", Buffer.from("verified"), {
      platform: "win32",
    });

    expect(first).toBe(exports);
    expect(second).toBe(exports);
    expect(dlopen).toHaveBeenCalledTimes(1);
    expect(existsSync(loadedPath)).toBe(true);
    rmSync(dirname(loadedPath), { force: true, recursive: true });
    expect(existsSync(loadedPath)).toBe(false);
  });
});
