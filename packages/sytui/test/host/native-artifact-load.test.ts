import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import { loadVerifiedNativeArtifact } from "../../src/host/native-artifact-load-loading.ts";
import {
  admitDespiteTouchedFiles,
  nativeBindingAdmissionSnapshotForPaths,
} from "../../src/host/native-artifact-load-manifest.ts";
import {
  createNativeBindingCache,
  nativeBindingAdmissionSnapshot,
  nativeBindingFileFingerprints,
  nativeBindingFingerprintPaths,
} from "../../src/host/native-artifact-load-provenance.ts";
import { readVerifiedNativeArtifact } from "../../src/host/native-artifact-load-validation.ts";
import { NATIVE_BUILD_CONFIGURATION } from "../../src/host/native-artifact.ts";
import { NATIVE_PROVENANCE_SCHEMA } from "../../src/host/native-provenance.ts";

function requiredNativeBindingFingerprints(
  paths: readonly string[],
  optionalPaths: readonly string[] = [],
): ReadonlyMap<string, string> {
  const fingerprints = nativeBindingFileFingerprints(paths, optionalPaths);
  if (fingerprints === null) throw new Error("cache input fingerprint is missing");
  return fingerprints;
}

function runPatchedMapCacheChild() {
  const artifactLoadUrl = new URL(
    "../../src/host/native-artifact-load-provenance.ts",
    import.meta.url,
  ).href;
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
        import assert from "node:assert/strict";
        import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
        import { join } from "node:path";
        import { tmpdir } from "node:os";
        const artifactLoad = await import(${JSON.stringify(artifactLoadUrl)});
        const directory = mkdtempSync(join(tmpdir(), "sytui-native-map-authority-"));
        const input = join(directory, "input");
        writeFileSync(input, "trusted");
        const cache = artifactLoad.createNativeBindingCache(2);
        const fingerprints = artifactLoad.nativeBindingFileFingerprints([input]);
        assert.notEqual(fingerprints, null);
        const value = Object.freeze({ id: 1 });
        cache.set("selection", value, fingerprints);
        const originalMap = globalThis.Map;
        const iteratorPrototype = Object.getPrototypeOf(
          originalMap.prototype.keys.call(new originalMap()),
        );
        const iteratorNextDescriptor = Object.getOwnPropertyDescriptor(iteratorPrototype, "next");
        const descriptors = Object.fromEntries(
          ["get", "set", "delete", "keys", "size"].map((name) => [
            name,
            Object.getOwnPropertyDescriptor(originalMap.prototype, name),
          ]),
        );
        try {
          for (const name of ["get", "set", "delete", "keys"]) {
            Object.defineProperty(originalMap.prototype, name, {
              configurable: true,
              value: () => { throw new Error("patched Map method"); },
              writable: true,
            });
          }
          Object.defineProperty(originalMap.prototype, "size", {
            configurable: true,
            get: () => { throw new Error("patched Map size"); },
          });
          Object.defineProperty(iteratorPrototype, "next", {
            configurable: true,
            value: () => { throw new Error("patched Map iterator next"); },
            writable: true,
          });
          globalThis.Map = class PatchedMap {
            constructor() { throw new Error("replaced Map constructor"); }
          };
          assert.equal(cache.get("selection"), value);
          process.stdout.write("patched-map-safe");
        } finally {
          globalThis.Map = originalMap;
          for (const [name, descriptor] of Object.entries(descriptors)) {
            Object.defineProperty(originalMap.prototype, name, descriptor);
          }
          Object.defineProperty(iteratorPrototype, "next", iteratorNextDescriptor);
          rmSync(directory, { force: true, recursive: true });
        }
      `,
    ],
    { encoding: "utf8" },
  );
}

describe("native artifact loading", () => {
  it("keeps a warmed cache authoritative when Map is replaced or patched", () => {
    const result = runPatchedMapCacheChild();

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe("patched-map-safe");
  });

  it("invalidates the bounded binding cache when a verified input is replaced", () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-native-binding-cache-"));
    const input = join(directory, "input");
    try {
      writeFileSync(input, "verified");
      const cache = createNativeBindingCache<{ readonly id: number }>(2);
      const binding = { id: 1 } as const;
      const fingerprints = requiredNativeBindingFingerprints([input]);
      cache.set("selection", binding, fingerprints);
      expect(cache.get("selection")).toBe(binding);

      renameSync(input, `${input}-replaced`);
      writeFileSync(input, "replacement");
      expect(cache.get("selection")).toBeUndefined();
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("keeps a binding until an absent provenance file appears or a required byte changes", () => {
    const root = mkdtempSync(join(tmpdir(), "sytui-native-binding-cache-optional-"));
    const nativeDirectory = join(root, "dist/native");
    const compatibilityPath = join(root, NATIVE_PROVENANCE_SCHEMA.paths.compatibilityAttestation);
    const compatibilityMetadataPath = join(
      root,
      `${NATIVE_BUILD_CONFIGURATION.artifact}.provenance.json`,
    );
    const artifactRelativePath = "dist/native/sytui-napi-linux-arm64-gnu.node";
    const artifactPath = join(root, artifactRelativePath);

    try {
      mkdirSync(nativeDirectory, { recursive: true });
      const descriptor = {
        path: artifactRelativePath,
        sha256: createHash("sha256").update("verified").digest("hex"),
        napiVersion: 4,
      };
      const fingerprintPaths = nativeBindingFingerprintPaths(root, artifactPath, descriptor);
      expect(fingerprintPaths.optionalPaths).toContain(compatibilityPath);
      expect(fingerprintPaths.optionalPaths).toContain(compatibilityMetadataPath);
      for (const inputPath of fingerprintPaths.paths.filter(
        (candidatePath) => !fingerprintPaths.optionalPaths.includes(candidatePath),
      )) {
        mkdirSync(dirname(inputPath), { recursive: true });
        writeFileSync(inputPath, "verified");
      }

      const cache = createNativeBindingCache<{ readonly id: number }>(1);
      const binding = { id: 1 } as const;
      const absentAdmission = nativeBindingAdmissionSnapshot(root, artifactPath, descriptor);
      expect(absentAdmission.fingerprints).not.toBeNull();
      cache.admit(
        "linux-cell",
        binding,
        absentAdmission.fingerprints,
        absentAdmission.paths,
        absentAdmission.optionalPaths,
      );
      expect(cache.get("linux-cell")).toBe(binding);

      writeFileSync(compatibilityPath, "verified");
      expect(cache.get("linux-cell")).toBeUndefined();
      const partialAdmission = nativeBindingAdmissionSnapshot(root, artifactPath, descriptor);
      expect(partialAdmission.fingerprints).not.toBeNull();
      cache.admit(
        "linux-cell",
        binding,
        partialAdmission.fingerprints,
        partialAdmission.paths,
        partialAdmission.optionalPaths,
      );
      expect(cache.get("linux-cell")).toBe(binding);

      expect(
        readVerifiedNativeArtifact(
          artifactPath,
          "linux-x64-gnu",
          descriptor,
          (_code, message) => new Error(message),
        ),
      ).toEqual(Buffer.from("verified"));
      writeFileSync(artifactPath, "tampered");
      expect(statSync(artifactPath).size).toBe(Buffer.byteLength("verified"));
      expect(cache.get("linux-cell")).toBeUndefined();
      expect(() =>
        readVerifiedNativeArtifact(
          artifactPath,
          "linux-x64-gnu",
          descriptor,
          (_code, message) => new Error(message),
        ),
      ).toThrow(/checksum/u);
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it.runIf(process.platform !== "win32")(
    "does not cache a dangling compatibility symlink whose target appears later",
    () => {
      const root = mkdtempSync(join(tmpdir(), "sytui-native-binding-cache-dangling-"));
      const nativeDirectory = join(root, "dist/native");
      const compatibilityPath = join(root, NATIVE_PROVENANCE_SCHEMA.paths.compatibilityAttestation);
      const externalTarget = join(root, "external/provenance-attestation.json");
      const artifactRelativePath = "dist/native/sytui-napi-linux-arm64-gnu.node";
      const artifactPath = join(root, artifactRelativePath);
      const descriptor = { path: artifactRelativePath, napiVersion: 4 };

      try {
        mkdirSync(nativeDirectory, { recursive: true });
        const absentPaths = nativeBindingFingerprintPaths(root, artifactPath, descriptor);
        for (const inputPath of absentPaths.paths.filter(
          (candidatePath) => !absentPaths.optionalPaths.includes(candidatePath),
        )) {
          mkdirSync(dirname(inputPath), { recursive: true });
          writeFileSync(inputPath, "verified");
        }
        symlinkSync(externalTarget, compatibilityPath);

        const paths = nativeBindingFingerprintPaths(root, artifactPath, descriptor);
        expect(() =>
          nativeBindingAdmissionSnapshot(
            root,
            artifactPath,
            descriptor,
            (_code, message) => new Error(message),
          ),
        ).toThrow(/symbolic link/u);
        const cache = createNativeBindingCache<{ readonly id: number }>(1);
        cache.admit(
          "linux-cell",
          { id: 1 },
          nativeBindingFileFingerprints(paths.paths, paths.optionalPaths),
          paths.paths,
          paths.optionalPaths,
        );

        mkdirSync(dirname(externalTarget), { recursive: true });
        writeFileSync(externalTarget, "appeared");
        expect(cache.get("linux-cell")).toBeUndefined();
      } finally {
        rmSync(root, { force: true, recursive: true });
      }
    },
  );

  it("invalidates when tracked compatibility provenance is tampered", () => {
    const root = mkdtempSync(join(tmpdir(), "sytui-native-binding-cache-race-"));
    const nativeDirectory = join(root, "dist/native");
    const compatibilityPath = join(root, NATIVE_PROVENANCE_SCHEMA.paths.compatibilityAttestation);
    const compatibilityMetadataPath = join(
      root,
      `${NATIVE_BUILD_CONFIGURATION.artifact}.provenance.json`,
    );
    const artifactRelativePath = "dist/native/sytui-napi-linux-arm64-gnu.node";
    const artifactPath = join(root, artifactRelativePath);

    try {
      mkdirSync(nativeDirectory, { recursive: true });
      const fingerprintPaths = nativeBindingFingerprintPaths(root, artifactPath, {
        path: artifactRelativePath,
        napiVersion: 4,
      });
      for (const inputPath of fingerprintPaths.paths.filter(
        (candidatePath) => !fingerprintPaths.optionalPaths.includes(candidatePath),
      )) {
        mkdirSync(dirname(inputPath), { recursive: true });
        writeFileSync(inputPath, "verified");
      }

      writeFileSync(compatibilityPath, "original");
      writeFileSync(compatibilityMetadataPath, "original");
      const cache = createNativeBindingCache<{ readonly id: number }>(1);
      const binding = { id: 1 } as const;
      cache.admit(
        "linux-cell",
        binding,
        nativeBindingFileFingerprints(fingerprintPaths.paths, fingerprintPaths.optionalPaths),
        fingerprintPaths.paths,
        fingerprintPaths.optionalPaths,
      );
      expect(cache.get("linux-cell")).toBe(binding);

      writeFileSync(compatibilityPath, "tampered content");
      expect(cache.get("linux-cell")).toBeUndefined();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("evicts the oldest entry while refreshing a warm cache hit", () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-native-binding-cache-lru-"));
    const input = join(directory, "input");
    try {
      writeFileSync(input, "verified");
      const cache = createNativeBindingCache<{ readonly id: string }>(2);
      const fingerprints = requiredNativeBindingFingerprints([input]);
      cache.set("a", { id: "a" }, fingerprints);
      cache.set("b", { id: "b" }, fingerprints);
      expect(cache.get("a")).toEqual({ id: "a" });
      cache.set("c", { id: "c" }, fingerprints);
      expect(cache.get("b")).toBeUndefined();
      expect(cache.get("a")).toEqual({ id: "a" });
      expect(cache.get("c")).toEqual({ id: "c" });
    } finally {
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("loads the installed artifact in place and reuses its module", () => {
    const artifactPath = join(tmpdir(), "installed-native.node");
    const exports = Object.freeze({ create: () => undefined });
    const dlopen = vi.spyOn(process, "dlopen").mockImplementation((module) => {
      Reflect.set(module, "exports", exports);
    });

    expect(loadVerifiedNativeArtifact("direct-load", artifactPath)).toBe(exports);
    expect(loadVerifiedNativeArtifact("direct-load", artifactPath)).toBe(exports);
    expect(dlopen).toHaveBeenCalledExactlyOnceWith(expect.anything(), artifactPath);
  });
});

/** An admission whose file changes during its first `runs` runs. */
const touchedFor = (runs: number) => {
  const root = mkdtempSync(join(tmpdir(), "sytui-native-admission-touched-"));
  const paths = [join(root, "manifest.json")];
  writeFileSync(paths[0] ?? root, "verified");
  let run = 0;
  const admit = () => {
    run += 1;
    const before = nativeBindingAdmissionSnapshotForPaths(paths);
    if (run <= runs) writeFileSync(paths[0] ?? root, `verified ${"!".repeat(run)}`);
    nativeBindingAdmissionSnapshotForPaths(
      paths,
      (_code, message) => new Error(message),
      before.fingerprints,
    );
    return run;
  };
  return { admit, remove: () => rmSync(root, { force: true, recursive: true }) };
};

describe("admission of package files that are touched during a start", () => {
  it("checks the files again after one change", () => {
    const start = touchedFor(1);
    try {
      expect(admitDespiteTouchedFiles(start.admit)).toBe(2);
    } finally {
      start.remove();
    }
  });

  it("refuses files that keep changing", () => {
    const start = touchedFor(Number.POSITIVE_INFINITY);
    try {
      expect(() => admitDespiteTouchedFiles(start.admit)).toThrow(/changed during admission/u);
    } finally {
      start.remove();
    }
  });
});
