import { createHash } from "node:crypto";
import {
  spawn,
  spawnSync,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { once } from "node:events";
import type * as fs from "node:fs";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  createNativeBindingCache,
  nativeBindingAdmissionSnapshot,
  loadVerifiedNativeArtifact,
  nativeBindingFileFingerprints,
  nativeBindingFingerprintPaths,
  readVerifiedNativeArtifact,
  reclaimStaleWindowsSnapshots,
} from "../src/native-artifact-load.ts";
import { NATIVE_BUILD_CONFIGURATION } from "../src/native-artifact.ts";
import { NATIVE_PROVENANCE_SCHEMA } from "../src/native-provenance.ts";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    openSync: vi.fn<typeof fs.openSync>(actual.openSync),
    rmSync: vi.fn<typeof fs.rmSync>(actual.rmSync),
  };
});

function firstOutputLine(child: ChildProcessWithoutNullStreams): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = "";
    let errorOutput = "";
    const timeout = setTimeout(
      () => reject(new Error("native snapshot child did not start")),
      10_000,
    );
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      const newline = output.indexOf("\n");
      if (newline < 0) return;
      clearTimeout(timeout);
      resolve(output.slice(0, newline));
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      errorOutput += chunk;
    });
    child.once("exit", (code) => {
      clearTimeout(timeout);
      reject(new Error(`native snapshot child exited with ${String(code)}: ${errorOutput}`));
    });
    child.once("error", reject);
  });
}

function expectedSnapshotModes(): { readonly directory: number; readonly snapshot: number } {
  return process.platform === "win32"
    ? { directory: 0o666, snapshot: 0o444 }
    : { directory: 0o700, snapshot: 0o400 };
}

function childExitCode(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve, reject) => {
    child.once("exit", resolve);
    child.once("error", reject);
  });
}

async function waitForPath(path: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!existsSync(path)) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${path}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function grantEveryoneWindowsAccess(path: string): void {
  const result = spawnSync(
    join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe"),
    [path, "/inheritance:r", "/grant:r", "*S-1-1-0:(OI)(CI)F"],
    { stdio: "ignore", windowsHide: true },
  );
  if (result.status !== 0) throw new Error("could not create permissive Windows test ACL");
}

function createFakeWindowsSnapshot(cacheKey: string): {
  readonly directory: string;
  readonly path: string;
  readonly root: string;
} {
  let path = "";
  vi.spyOn(process, "dlopen").mockImplementation((module, filename) => {
    path = filename;
    Reflect.set(module, "exports", {});
  });
  loadVerifiedNativeArtifact(cacheKey, Buffer.from("verified"), { platform: "win32" });
  if (path.length === 0) throw new Error("fake Windows snapshot did not load");
  const directory = dirname(path);
  return { directory, path, root: dirname(directory) };
}

function ownerRecord(directory: string): Record<string, unknown> {
  const value: unknown = JSON.parse(readFileSync(join(directory, "owner.json"), "utf8"));
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Windows snapshot owner is invalid");
  }
  const record: Record<string, unknown> = {};
  for (const key of Object.keys(value)) record[key] = Reflect.get(value, key);
  return record;
}

function synchronizeRootReplacementBeforeOpen(root: string, displaced: string): void {
  const open = vi.mocked(openSync);
  const actualOpen = open.getMockImplementation();
  if (actualOpen === undefined) throw new Error("native snapshot open mock is missing");
  open.mockImplementationOnce((path, flags, mode) => {
    renameSync(root, displaced);
    mkdirSync(root);
    grantEveryoneWindowsAccess(root);
    return actualOpen(path, flags, mode);
  });
}

function synchronizeReplacementBeforeRemove(directory: string): () => string {
  const remove = vi.mocked(rmSync);
  const actualRemove = remove.getMockImplementation();
  if (actualRemove === undefined) throw new Error("native snapshot remove mock is missing");
  let deleteTarget = "";
  remove.mockImplementationOnce((target, options) => {
    deleteTarget = String(target);
    if (deleteTarget === directory) renameSync(directory, `${directory}-displaced`);
    mkdirSync(directory);
    writeFileSync(join(directory, "foreign"), "retain");
    actualRemove(target, options);
  });
  return () => deleteTarget;
}

function restoreTemp(value: string | undefined): void {
  if (value === undefined) delete process.env.TEMP;
  else process.env.TEMP = value;
}

function removeSnapshotRoot(root: string): void {
  if (root.length > 0) rmSync(root, { force: true, recursive: true });
}

function snapshotToken(owner: Record<string, unknown>): string {
  const token = Reflect.get(owner, "token");
  if (typeof token !== "string") throw new Error("snapshot token is invalid");
  return token;
}

function requiredNativeBindingFingerprints(
  paths: readonly string[],
  optionalPaths: readonly string[] = [],
): ReadonlyMap<string, string> {
  const fingerprints = nativeBindingFileFingerprints(paths, optionalPaths);
  if (fingerprints === null) throw new Error("cache input fingerprint is missing");
  return fingerprints;
}

function runPatchedMapCacheChild() {
  const artifactLoadUrl = new URL("../src/native-artifact-load.ts", import.meta.url).href;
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

describe("native artifact snapshot loading", () => {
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

  it("revalidates required bytes when compatibility provenance is absent", () => {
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
      expect(cache.get("linux-cell")).toBeUndefined();

      writeFileSync(compatibilityPath, "verified");
      const partialAdmission = nativeBindingAdmissionSnapshot(root, artifactPath, descriptor);
      expect(partialAdmission.fingerprints).not.toBeNull();
      cache.admit(
        "linux-cell",
        binding,
        partialAdmission.fingerprints,
        partialAdmission.paths,
        partialAdmission.optionalPaths,
      );
      expect(cache.get("linux-cell")).toBeUndefined();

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

  it("invalidates when compatibility provenance appears after path selection and is tampered", () => {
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
    expect(snapshotMode).toBe(expectedSnapshotModes().snapshot);
    expect(directoryMode).toBe(expectedSnapshotModes().directory);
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

  it.runIf(process.platform === "win32")(
    "retains one Windows snapshot for the cached module lifetime",
    () => {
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
      const root = dirname(dirname(loadedPath));
      rmSync(dirname(loadedPath), { force: true, recursive: true });
      expect(existsSync(loadedPath)).toBe(false);
      rmSync(root, { force: true, recursive: true });
    },
  );

  it.runIf(process.platform === "win32")(
    "reclaims the retained Windows snapshot on the next process invocation",
    async () => {
      const artifactLoadUrl = new URL("../src/native-artifact-load.ts", import.meta.url).href;
      const loaderUrl = new URL("../src/native-loader.ts", import.meta.url).href;
      const child = spawn(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `
            import assert from "node:assert/strict";
            import { readFileSync } from "node:fs";
            const artifactLoad = await import(${JSON.stringify(artifactLoadUrl)});
            const loader = await import(${JSON.stringify(loaderUrl)});
            const artifactPath = loader.resolveNativeArtifactPath(undefined, { runtimeVersion: "22.23.2" });
            const bytes = readFileSync(artifactPath);
            const originalDlopen = process.dlopen;
            let loadedPath = "";
            let loads = 0;
            process.dlopen = function (...args) {
              loads += 1;
              loadedPath = String(args[1]);
              bytes.fill(0);
              return Reflect.apply(originalDlopen, process, args);
            };
            const cacheKey = "windows-owner-" + process.pid;
            const first = artifactLoad.loadVerifiedNativeArtifact(cacheKey, bytes, { platform: "win32" });
            const second = artifactLoad.loadVerifiedNativeArtifact(cacheKey, bytes, { platform: "win32" });
            assert.equal(first, second);
            assert.equal(loads, 1);
            process.stdout.write(Buffer.from(loadedPath).toString("base64") + "\\n");
            process.stdin.resume();
          `,
        ],
        { stdio: ["pipe", "pipe", "pipe"] },
      );
      let snapshotRoot = "";
      try {
        const retainedSnapshot = Buffer.from(await firstOutputLine(child), "base64").toString(
          "utf8",
        );
        snapshotRoot = dirname(dirname(retainedSnapshot));
        expect(readdirSync(snapshotRoot)).toHaveLength(1);
        child.stdin.end();
        await once(child, "exit");
        expect(existsSync(retainedSnapshot)).toBe(true);
        const reclaim = spawn(
          process.execPath,
          [
            "--input-type=module",
            "--eval",
            `
              const artifactLoad = await import(${JSON.stringify(artifactLoadUrl)});
              const loader = await import(${JSON.stringify(loaderUrl)});
              const { readFileSync } = await import("node:fs");
              const artifactPath = loader.resolveNativeArtifactPath(undefined, { runtimeVersion: "22.23.2" });
              artifactLoad.loadVerifiedNativeArtifact(
                "windows-reclaim-" + process.pid,
                readFileSync(artifactPath),
                { platform: "win32" },
              );
            `,
          ],
          { stdio: "ignore" },
        );
        expect(await childExitCode(reclaim)).toBe(0);
        expect(existsSync(retainedSnapshot)).toBe(false);
        expect(readdirSync(snapshotRoot)).toHaveLength(1);
      } finally {
        child.kill();
        removeSnapshotRoot(snapshotRoot);
      }
    },
  );

  it.runIf(process.platform === "win32")(
    "rejects a second-principal root replacement without trusting TEMP",
    () => {
      const first = createFakeWindowsSnapshot("windows-root-seed");
      rmSync(first.directory, { force: true, recursive: true });
      const displaced = `${first.root}-displaced`;
      const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-native-permissive-parent-"));
      grantEveryoneWindowsAccess(temporaryRoot);
      const originalTemp = process.env.TEMP;
      process.env.TEMP = temporaryRoot;
      synchronizeRootReplacementBeforeOpen(first.root, displaced);
      try {
        expect(() =>
          loadVerifiedNativeArtifact("windows-root-replaced", Buffer.from("verified"), {
            platform: "win32",
          }),
        ).toThrowError("native snapshot root identity changed");
        expect(readdirSync(temporaryRoot)).toEqual([]);
      } finally {
        restoreTemp(originalTemp);
        rmSync(temporaryRoot, { force: true, recursive: true });
        rmSync(first.root, { force: true, recursive: true });
        rmSync(displaced, { force: true, recursive: true });
      }
    },
  );

  it.runIf(process.platform === "win32")(
    "bounds the stable Windows snapshot namespace at 64 live owners",
    () => {
      const artifactLoadUrl = new URL("../src/native-artifact-load.ts", import.meta.url).href;
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `
            import assert from "node:assert/strict";
            import { lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
            import { dirname, join } from "node:path";
            const artifactLoad = await import(${JSON.stringify(artifactLoadUrl)});
            let loadedPath = "";
            process.dlopen = (module, filename) => {
              loadedPath = filename;
              Reflect.set(module, "exports", {});
            };
            artifactLoad.loadVerifiedNativeArtifact("limit-seed", new Uint8Array([1]), { platform: "win32" });
            const root = dirname(dirname(loadedPath));
            try {
              const seedOwner = JSON.parse(readFileSync(join(dirname(loadedPath), "owner.json"), "utf8"));
              for (let index = 0; index < 63; index += 1) {
                const token = index.toString(16).padStart(32, "0");
                const name = process.pid + "-" + token + "-" + String(index).padStart(6, "0");
                const directory = join(root, name);
                mkdirSync(directory);
                const stats = lstatSync(directory, { bigint: true });
                writeFileSync(join(directory, "owner.json"), JSON.stringify({
                  device: stats.dev.toString(),
                  inode: stats.ino.toString(),
                  pid: process.pid,
                  processStartedAt: seedOwner.processStartedAt,
                  schemaVersion: 2,
                  token,
                }));
              }
              assert.equal(readdirSync(root).length, 64);
              assert.throws(
                () => artifactLoad.loadVerifiedNativeArtifact("over-limit", new Uint8Array([2]), { platform: "win32" }),
                /native snapshot retention limit was reached/,
              );
              assert.equal(readdirSync(root).length, 64);
            } finally {
              rmSync(root, { force: true, recursive: true });
            }
            process.stdout.write("bounded");
          `,
        ],
        { encoding: "utf8", timeout: 30_000, windowsHide: true },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("bounded");
    },
  );

  it.runIf(process.platform === "win32")(
    "reclaims ownerless initialization and quarantine residues before counting capacity",
    () => {
      const artifactLoadUrl = new URL("../src/native-artifact-load.ts", import.meta.url).href;
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `
            import assert from "node:assert/strict";
            import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
            import { dirname, join } from "node:path";
            const artifactLoad = await import(${JSON.stringify(artifactLoadUrl)});
            const loadedPaths = [];
            process.dlopen = (module, filename) => {
              loadedPaths.push(String(filename));
              Reflect.set(module, "exports", {});
            };
            artifactLoad.loadVerifiedNativeArtifact("recovery-seed", new Uint8Array([1]), { platform: "win32" });
            const root = dirname(dirname(loadedPaths[0]));
            try {
              const deadPid = 2147483647;
              for (let index = 0; index < 63; index += 1) {
                const token = index.toString(16).padStart(32, "0");
                mkdirSync(join(root, deadPid + "-" + token + "-" + String(index).padStart(6, "0")));
                mkdirSync(join(root, ".reclaim-" + token));
              }
              assert.equal(readdirSync(root).length, 127);
              artifactLoad.loadVerifiedNativeArtifact("recovery-result", new Uint8Array([2]), { platform: "win32" });
              assert.equal(loadedPaths.length, 2);
              assert.equal(readdirSync(root).length, 2);
              assert.equal(readdirSync(root).some((name) => name.startsWith(".reclaim-")), false);
              assert.equal(readFileSync(loadedPaths[1])[0], 2);
            } finally {
              rmSync(root, { force: true, recursive: true });
            }
            process.stdout.write("recovered");
          `,
        ],
        { encoding: "utf8", timeout: 30_000, windowsHide: true },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe("recovered");
    },
  );

  it.runIf(process.platform === "win32")(
    "preserves a live ownerless initialization while another process reclaims",
    async () => {
      const artifactLoadUrl = new URL("../src/native-artifact-load.ts", import.meta.url).href;
      const gateRoot = mkdtempSync(join(tmpdir(), "sytui-native-pause-"));
      const markerPath = join(gateRoot, "ownerless-path");
      const releasePath = join(gateRoot, "release");
      const loadedPath = join(gateRoot, "loaded-path");
      const child = spawn(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `
            import fs from "node:fs";
            import { syncBuiltinESMExports } from "node:module";
            import { dirname } from "node:path";
            const markerPath = ${JSON.stringify(markerPath)};
            const releasePath = ${JSON.stringify(releasePath)};
            const loadedPath = ${JSON.stringify(loadedPath)};
            const originalWriteFileSync = fs.writeFileSync.bind(fs);
            const waitBuffer = new Int32Array(new SharedArrayBuffer(4));
            fs.writeFileSync = (path, data, options) => {
              if (String(path).endsWith("owner.json")) {
                originalWriteFileSync(markerPath, dirname(String(path)));
                while (!fs.existsSync(releasePath)) Atomics.wait(waitBuffer, 0, 0, 100);
              }
              return originalWriteFileSync(path, data, options);
            };
            syncBuiltinESMExports();
            const artifactLoad = await import(${JSON.stringify(artifactLoadUrl)});
            process.dlopen = (module, filename) => {
              originalWriteFileSync(loadedPath, String(filename));
              Reflect.set(module, "exports", {});
            };
            artifactLoad.loadVerifiedNativeArtifact("paused-owner", new Uint8Array([3]), { platform: "win32" });
          `,
        ],
        { stdio: "ignore" },
      );
      const childExited = childExitCode(child);
      let snapshotRoot = "";
      try {
        await waitForPath(markerPath);
        const snapshotDirectory = readFileSync(markerPath, "utf8");
        snapshotRoot = dirname(snapshotDirectory);
        expect(existsSync(join(snapshotDirectory, "owner.json"))).toBe(false);
        const reclaimer = spawn(
          process.execPath,
          [
            "--input-type=module",
            "--eval",
            `
              const artifactLoad = await import(${JSON.stringify(artifactLoadUrl)});
              artifactLoad.reclaimStaleWindowsSnapshots();
            `,
          ],
          { stdio: "ignore" },
        );
        expect(await childExitCode(reclaimer)).toBe(0);
        expect(existsSync(snapshotDirectory)).toBe(true);
        expect(existsSync(join(snapshotDirectory, "owner.json"))).toBe(false);
        writeFileSync(releasePath, "release");
        await waitForPath(loadedPath);
        expect(await childExited).toBe(0);
        const retainedPath = readFileSync(loadedPath, "utf8");
        expect(existsSync(retainedPath)).toBe(true);
        expect(dirname(dirname(retainedPath))).toBe(snapshotRoot);
      } finally {
        child.kill();
        removeSnapshotRoot(snapshotRoot);
        rmSync(gateRoot, { force: true, recursive: true });
      }
    },
  );

  it.runIf(process.platform === "win32")(
    "authenticates and reclaims a stale quarantine residue",
    () => {
      const snapshot = createFakeWindowsSnapshot("windows-reclaim-residue");
      const owner = ownerRecord(snapshot.directory);
      const residue = join(snapshot.root, `.reclaim-${snapshotToken(owner)}`);
      renameSync(snapshot.directory, residue);
      Reflect.set(owner, "pid", 2_147_483_647);
      Reflect.set(owner, "processStartedAt", "1");
      writeFileSync(join(residue, "owner.json"), JSON.stringify(owner));
      try {
        reclaimStaleWindowsSnapshots();
        expect(existsSync(residue)).toBe(false);
      } finally {
        rmSync(snapshot.root, { force: true, recursive: true });
      }
    },
  );

  it.runIf(process.platform === "win32")(
    "keeps a synchronized replacement outside the quarantined delete",
    () => {
      const snapshot = createFakeWindowsSnapshot("windows-quarantine-seed");
      const pid = 2_147_483_647;
      const owner = ownerRecord(snapshot.directory);
      const token = snapshotToken(owner);
      const directory = join(snapshot.root, `${pid}-${token}-ABC123`);
      renameSync(snapshot.directory, directory);
      const identity = lstatSync(directory, { bigint: true });
      writeFileSync(
        join(directory, "owner.json"),
        JSON.stringify({
          device: identity.dev.toString(),
          inode: identity.ino.toString(),
          pid,
          processStartedAt: "1",
          schemaVersion: 2,
          token,
        }),
      );
      const deleteTarget = synchronizeReplacementBeforeRemove(directory);
      try {
        reclaimStaleWindowsSnapshots();
        expect(deleteTarget()).not.toBe(directory);
        expect(readFileSync(join(directory, "foreign"), "utf8")).toBe("retain");
      } finally {
        rmSync(snapshot.root, { force: true, recursive: true });
      }
    },
  );

  it.runIf(process.platform === "win32")(
    "reclaims an occupied PID when its process lifetime does not match",
    () => {
      const snapshot = createFakeWindowsSnapshot("windows-reused-pid");
      const owner = ownerRecord(snapshot.directory);
      Reflect.set(owner, "processStartedAt", "1");
      writeFileSync(join(snapshot.directory, "owner.json"), JSON.stringify(owner));
      try {
        reclaimStaleWindowsSnapshots();
        expect(existsSync(snapshot.directory)).toBe(false);
      } finally {
        rmSync(snapshot.root, { force: true, recursive: true });
      }
    },
  );
});
