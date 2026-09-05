import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { describe, expect, it, vi } from "vitest";

import {
  loadVerifiedNativeArtifact,
  reclaimStaleWindowsSnapshots,
} from "../src/native-artifact-load.ts";

function firstOutputLine(child: ChildProcessWithoutNullStreams): Promise<string> {
  return new Promise((resolve, reject) => {
    let output = "";
    const timeout = setTimeout(
      () => reject(new Error("native snapshot child did not start")),
      5_000,
    );
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      const newline = output.indexOf("\n");
      if (newline < 0) return;
      clearTimeout(timeout);
      resolve(output.slice(0, newline));
    });
    child.once("error", reject);
  });
}

function requiredFirst(values: readonly string[]): string {
  const first = values[0];
  if (first === undefined) throw new Error("native snapshot directory was missing");
  return first;
}

function childExitCode(child: ChildProcess): Promise<number | null> {
  return new Promise((resolve, reject) => {
    child.once("exit", resolve);
    child.once("error", reject);
  });
}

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
      rmSync(dirname(loadedPath), { force: true, recursive: true });
      expect(existsSync(loadedPath)).toBe(false);
    },
  );

  it.runIf(process.platform === "win32")(
    "reclaims the retained Windows snapshot on the next process invocation",
    async () => {
      const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-native-owner-test-"));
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
          const artifactPath = loader.resolveNativeArtifactPath(undefined, {
            runtimeVersion: "22.23.2",
          });
          const bytes = readFileSync(artifactPath);
          const originalDlopen = process.dlopen;
          let loads = 0;
          process.dlopen = function (...args) {
            loads += 1;
            return Reflect.apply(originalDlopen, process, args);
          };
          const cacheKey = "windows-owner-" + process.pid;
          const first = artifactLoad.loadVerifiedNativeArtifact(cacheKey, bytes, {
            platform: "win32",
          });
          const second = artifactLoad.loadVerifiedNativeArtifact(cacheKey, bytes, {
            platform: "win32",
          });
          assert.equal(first, second);
          assert.equal(loads, 1);
          process.stdout.write("loads:1\\n");
          process.stdin.resume();
          `,
        ],
        {
          env: { ...process.env, TEMP: temporaryRoot, TMP: temporaryRoot, TMPDIR: temporaryRoot },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      try {
        expect(await firstOutputLine(child)).toBe("loads:1");
        const roots = readdirSync(temporaryRoot);
        expect(roots).toHaveLength(1);
        expect(roots[0]).toMatch(/^sytui-native-/u);
        const snapshotRoot = join(temporaryRoot, requiredFirst(roots));
        const retainedSnapshot = join(snapshotRoot, requiredFirst(readdirSync(snapshotRoot)));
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
              const artifactPath = loader.resolveNativeArtifactPath(undefined, {
                runtimeVersion: "22.23.2",
              });
              artifactLoad.loadVerifiedNativeArtifact(
                "windows-reclaim-" + process.pid,
                readFileSync(artifactPath),
                { platform: "win32" },
              );
            `,
          ],
          {
            env: { ...process.env, TEMP: temporaryRoot, TMP: temporaryRoot, TMPDIR: temporaryRoot },
            stdio: "ignore",
          },
        );
        const reclaimCode = await childExitCode(reclaim);
        expect(reclaimCode).toBe(0);
        expect(existsSync(retainedSnapshot)).toBe(false);
        expect(readdirSync(snapshotRoot)).toHaveLength(1);
      } finally {
        child.kill();
        rmSync(temporaryRoot, { force: true, recursive: true });
      }
    },
  );

  it("does not delete a foreign directory that replaces an owned snapshot path", () => {
    const temporaryRoot = mkdtempSync(join(tmpdir(), "sytui-native-identity-test-"));
    const pid = 2_147_483_647;
    const token = "a".repeat(32);
    const name = `${pid}-${token}-ABC123`;
    const directory = join(temporaryRoot, name);
    const displaced = join(temporaryRoot, `${name}-displaced`);
    mkdirSync(directory, { mode: 0o700 });
    const identity = lstatSync(directory, { bigint: true });
    const device = identity.dev.toString();
    const inode = identity.ino.toString();
    writeFileSync(
      join(directory, "owner.json"),
      JSON.stringify({ device, inode, pid, schemaVersion: 1, token }),
    );
    try {
      renameSync(directory, displaced);
      mkdirSync(directory);
      writeFileSync(
        join(directory, "owner.json"),
        JSON.stringify({ device, inode, pid, schemaVersion: 1, token }),
      );
      writeFileSync(join(directory, "foreign"), "retain");
      reclaimStaleWindowsSnapshots(temporaryRoot);
      expect(readFileSync(join(directory, "foreign"), "utf8")).toBe("retain");
      expect(existsSync(displaced)).toBe(true);
    } finally {
      rmSync(temporaryRoot, { force: true, recursive: true });
    }
  });
});
