import { spawn } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  cleanupOversizedOrphan,
  cleanupTestOwnedResources,
  createTestOwnedRoot,
  readProbePath,
} from "./support/process-boundary-fixtures.ts";
import { registerTestOwnedProbe } from "./support/process-probe.ts";

describe("test-owned process probe cleanup", () => {
  afterEach(cleanupTestOwnedResources);

  it("preserves roots for malformed child-reported cleanup paths", () => {
    const runtimeRoot = createTestOwnedRoot("sytui-probe-cleanup-");
    const siblingRoot = createTestOwnedRoot("sytui-probe-cleanup-sibling-");
    const ownerPid = 2_000_000_000;
    const foreignPid = ownerPid + 1;
    const truncated = join(runtimeRoot, `sytui-node-worker-${String(ownerPid)}-`);
    const valid = join(runtimeRoot, `sytui-node-worker-${String(ownerPid)}-valid`);
    const foreign = join(runtimeRoot, `sytui-node-worker-${String(foreignPid)}-foreign`);
    const sibling = join(siblingRoot, `sytui-node-worker-${String(ownerPid)}-sibling`);
    const symlink = join(runtimeRoot, `sytui-node-worker-${String(ownerPid)}-symlink`);
    const symlinkTarget = join(siblingRoot, "symlink-target");
    const quarantine = join(runtimeRoot, `sytui-node-worker-quarantine-${String(ownerPid)}-keep`);
    for (const directory of [truncated, valid, foreign, sibling, symlinkTarget, quarantine]) {
      mkdirSync(directory);
      writeFileSync(join(directory, "sentinel"), directory);
    }
    symlinkSync(symlinkTarget, symlink);

    for (const path of [
      truncated,
      `sytui-node-worker-${String(ownerPid)}-relative`,
      `${valid}/`,
      sibling,
      foreign,
      symlink,
    ]) {
      cleanupOversizedOrphan(path, runtimeRoot, ownerPid);
    }

    expect(existsSync(join(truncated, "sentinel"))).toBe(true);
    expect(existsSync(join(valid, "sentinel"))).toBe(true);
    expect(existsSync(join(foreign, "sentinel"))).toBe(true);
    expect(existsSync(join(sibling, "sentinel"))).toBe(true);
    expect(lstatSync(symlink).isSymbolicLink()).toBe(true);
    expect(existsSync(join(symlinkTarget, "sentinel"))).toBe(true);
    expect(existsSync(join(quarantine, "sentinel"))).toBe(true);
  });

  it("reclaims only the reported test-owned orphan and its quarantine", () => {
    const runtimeRoot = createTestOwnedRoot("sytui-probe-cleanup-valid-");
    const ownerPid = 2_000_000_000;
    const orphan = join(runtimeRoot, `sytui-node-worker-${String(ownerPid)}-orphan`);
    const quarantine = join(runtimeRoot, `sytui-node-worker-quarantine-${String(ownerPid)}-orphan`);
    const active = join(runtimeRoot, `sytui-node-worker-${String(ownerPid)}-active`);
    const foreignQuarantine = join(
      runtimeRoot,
      `sytui-node-worker-quarantine-${String(ownerPid + 1)}-foreign`,
    );
    const sentinel = join(runtimeRoot, "sentinel");
    for (const directory of [orphan, quarantine, active, foreignQuarantine]) {
      mkdirSync(directory);
      writeFileSync(join(directory, "sentinel"), directory);
    }
    writeFileSync(sentinel, "preserved");

    cleanupOversizedOrphan(orphan, runtimeRoot, ownerPid);

    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(quarantine)).toBe(false);
    expect(existsSync(active)).toBe(true);
    expect(existsSync(foreignQuarantine)).toBe(true);
    expect(readFileSync(sentinel, "utf8")).toBe("preserved");
  });

  it("waits for the complete path across stdout chunks", async () => {
    const runtimeRoot = createTestOwnedRoot("sytui-probe-cleanup-chunks-");
    const child = registerTestOwnedProbe(
      spawn(
        process.execPath,
        [
          "-e",
          'process.stdout.write(`${process.env.SYTUI_TEST_PROBE_ROOT}/sytui-node-worker-${String(process.pid)}-`); process.stdin.once("data", () => process.stdout.write("complete" + String.fromCharCode(10)));',
        ],
        {
          env: { ...process.env, SYTUI_TEST_PROBE_ROOT: runtimeRoot },
          stdio: ["pipe", "pipe", "pipe"],
        },
      ),
    );
    const ownerPid = Number(child.pid);
    expect(ownerPid).toBeGreaterThan(0);
    const expectedPath = join(runtimeRoot, `sytui-node-worker-${String(ownerPid)}-complete`);
    mkdirSync(expectedPath);
    writeFileSync(join(expectedPath, "sentinel"), "preserved");

    const pathPromise = readProbePath(child, "split path probe");
    const firstChunkPromise = new Promise<string>((resolve) =>
      child.stdout?.once("data", (chunk: string) => resolve(chunk)),
    );
    expect(await firstChunkPromise).toBe(
      join(runtimeRoot, `sytui-node-worker-${String(ownerPid)}-`),
    );
    child.stdin?.end("finish probe\n");
    const path = await pathPromise;

    expect(path).toBe(expectedPath);
    cleanupOversizedOrphan(path, runtimeRoot, ownerPid);
    expect(existsSync(expectedPath)).toBe(false);
  });

  it("does not clean a truncated first probe chunk", async () => {
    const runtimeRoot = createTestOwnedRoot("sytui-probe-cleanup-truncated-");
    const child = registerTestOwnedProbe(
      spawn(
        process.execPath,
        [
          "-e",
          'process.stdout.write(`${process.env.SYTUI_TEST_PROBE_ROOT}/sytui-node-worker-${String(process.pid)}-`); process.stdin.once("data", () => undefined);',
        ],
        {
          env: { ...process.env, SYTUI_TEST_PROBE_ROOT: runtimeRoot },
          stdio: ["pipe", "pipe", "pipe"],
        },
      ),
    );
    const ownerPid = Number(child.pid);
    expect(ownerPid).toBeGreaterThan(0);
    const truncated = join(runtimeRoot, `sytui-node-worker-${String(ownerPid)}-`);
    mkdirSync(truncated);
    const marker = join(truncated, "sentinel");
    writeFileSync(marker, "preserved");

    const resultPromise = readProbePath(child, "truncated path probe").then(
      (path) => ({ complete: true as const, path }),
      () => ({ complete: false as const, path: null }),
    );
    child.stdin?.end("finish probe\n");
    const result = await resultPromise;
    cleanupOversizedOrphan(result.path, runtimeRoot, ownerPid);

    expect(result.complete).toBe(false);
    expect(readFileSync(marker, "utf8")).toBe("preserved");
  });
});
