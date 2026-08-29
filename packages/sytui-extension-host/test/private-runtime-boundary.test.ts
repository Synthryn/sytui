import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { createCleanupBudget } from "../src/private-runtime-cleanup.ts";
import { ownerlessProcessStatus } from "../src/private-runtime.ts";

interface ChildResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runProbe(source: string, environment: NodeJS.ProcessEnv): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", source],
      {
        cwd: fileURLToPath(new URL("../../..", import.meta.url)),
        env: { ...environment, NODE_OPTIONS: "" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("private runtime boundary probe timed out"));
    }, 30_000);
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.once("error", (cause) => {
      clearTimeout(timeout);
      reject(cause);
    });
    child.once("close", (status) => {
      clearTimeout(timeout);
      resolve({ status, stdout, stderr });
    });
  });
}

describe("private runtime cleanup boundary", () => {
  it.skipIf(process.platform !== "linux")(
    "fails closed when ownerless removal races a foreign replacement",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-ownerless-race-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { existsSync, lstatSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const ownerless = mkdtempSync(join(root, 'ownerless-'));",
        "const replacement = mkdtempSync(join(root, 'replacement-'));",
        "writeFileSync(join(replacement, 'foreign-marker'), 'preserve');",
        "const retained = `${ownerless}-retained`;",
        "const originalStats = lstatSync(ownerless);",
        "const originalLstat = fs.lstatSync;",
        "let swapped = false;",
        "fs.lstatSync = (path, ...arguments_) => { const stats = originalLstat(path, ...arguments_); if (!swapped && path === ownerless) { swapped = true; renameSync(ownerless, retained); renameSync(replacement, ownerless); } return stats; };",
        "syncBuiltinESMExports();",
        `const { createCleanupBudget, reclaimPrivateRuntimeOwnerlessQuarantine } = await import(${JSON.stringify(cleanupUrl)});`,
        "const ownership = { directoryDevice: originalStats.dev, directoryInode: originalStats.ino };",
        "const removed = reclaimPrivateRuntimeOwnerlessQuarantine(ownerless, ownership, createCleanupBudget(64, 60_000));",
        "const staging = readdirSync(root).find((name) => name.startsWith('.sytui-ownerless-reclaim-'));",
        "const preserved = staging !== undefined && existsSync(join(root, staging, 'directory', 'foreign-marker'));",
        "const result = { removed, retained: existsSync(retained), preserved };",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      try {
        const result = await runProbe(source, {
          ...process.env,
          NODE_ENV: "test",
          SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
          TMPDIR: runtimeRoot,
        });
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({ removed: false, retained: true, preserved: true }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "reclaims an empty ownerless directory without creating a stage on macOS",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-ownerless-darwin-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const ownerless = mkdtempSync(join(root, 'ownerless-'));",
        `const { createCleanupBudget, reclaimPrivateRuntimeOwnerlessQuarantine } = await import(${JSON.stringify(cleanupUrl)});`,
        "const stats = lstatSync(ownerless);",
        "const removed = reclaimPrivateRuntimeOwnerlessQuarantine(ownerless, { directoryDevice: stats.dev, directoryInode: stats.ino }, createCleanupBudget(128, 60_000));",
        "const result = { removed, original: existsSync(ownerless), stages: readdirSync(root).filter((name) => name.startsWith('.sytui-ownerless-reclaim-')).length };",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      try {
        const result = await runProbe(source, {
          ...process.env,
          NODE_ENV: "test",
          SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
          TMPDIR: runtimeRoot,
        });
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(JSON.stringify({ removed: true, original: false, stages: 0 }));
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform === "win32")(
    "returns unknown without probing an ownerless process when the budget is empty",
    () => {
      const budget = createCleanupBudget(0, 60_000);
      expect(
        ownerlessProcessStatus({ pid: process.pid, startToken: "foreign-token" }, budget),
      ).toBe("unknown");
      expect(budget.work).toBe(0);
    },
  );

  it.skipIf(process.platform === "win32")(
    "returns unknown instead of confirming PID reuse when one probe is budgeted",
    () => {
      const budget = createCleanupBudget(1, 60_000);
      expect(
        ownerlessProcessStatus({ pid: process.pid, startToken: "foreign-token" }, budget),
      ).toBe("unknown");
      expect(budget.work).toBe(1);
    },
  );

  it.skipIf(process.platform !== "linux")(
    "recovers an interrupted ownerless cleanup stage",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-ownerless-stage-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, lstatSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const original = mkdtempSync(join(root, 'original-'));",
        "const originalStats = lstatSync(original);",
        "const stage = mkdtempSync(join(root, `.sytui-ownerless-reclaim-${String(originalStats.dev)}-${String(originalStats.ino)}-`));",
        "renameSync(original, join(stage, 'directory'));",
        `const { createCleanupBudget, reclaimPrivateRuntimeOwnerlessStaging } = await import(${JSON.stringify(cleanupUrl)});`,
        "const recovered = reclaimPrivateRuntimeOwnerlessStaging(stage, createCleanupBudget(128, 60_000));",
        "const result = { recovered, original: existsSync(original), stage: existsSync(stage), entries: readdirSync(root) };",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      try {
        const result = await runProbe(source, {
          ...process.env,
          NODE_ENV: "test",
          SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
          TMPDIR: runtimeRoot,
        });
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({ recovered: true, original: false, stage: false, entries: [] }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "linux")(
    "preserves a stage replaced after its scan identity",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-ownerless-stage-race-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { existsSync, lstatSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const original = mkdtempSync(join(root, 'original-'));",
        "const originalStats = lstatSync(original);",
        "const stage = mkdtempSync(join(root, `.sytui-ownerless-reclaim-${String(originalStats.dev)}-${String(originalStats.ino)}-`));",
        "const stageStats = lstatSync(stage);",
        "renameSync(original, join(stage, 'directory'));",
        "const replacement = mkdtempSync(join(root, 'replacement-'));",
        "const retained = `${stage}-retained`;",
        "const originalLstat = fs.lstatSync;",
        "let swapped = false;",
        "fs.lstatSync = (path, ...arguments_) => { const stats = originalLstat(path, ...arguments_); if (!swapped && path === stage) { swapped = true; renameSync(stage, retained); renameSync(replacement, stage); } return stats; };",
        "syncBuiltinESMExports();",
        `const { createCleanupBudget, reclaimPrivateRuntimeOwnerlessStaging } = await import(${JSON.stringify(cleanupUrl)});`,
        "const recovered = reclaimPrivateRuntimeOwnerlessStaging(stage, createCleanupBudget(128, 60_000), { device: stageStats.dev, inode: stageStats.ino });",
        "const result = { recovered, retained: existsSync(retained), replacement: existsSync(replacement), stage: existsSync(stage), stages: readdirSync(root).filter((name) => name.startsWith('.sytui-ownerless-reclaim-')).length };",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      try {
        const result = await runProbe(source, {
          ...process.env,
          NODE_ENV: "test",
          SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
          TMPDIR: runtimeRoot,
        });
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({
            recovered: false,
            retained: true,
            replacement: true,
            stage: true,
            stages: 1,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "linux")(
    "refuses an ownerless move when the source crosses filesystems",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-ownerless-exdev-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { existsSync, lstatSync, mkdtempSync, readdirSync, rmSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const ownerless = mkdtempSync(join(root, 'ownerless-'));",
        `const { createCleanupBudget, reclaimPrivateRuntimeOwnerlessQuarantine } = await import(${JSON.stringify(cleanupUrl)});`,
        "const originalRename = fs.renameSync;",
        "fs.renameSync = () => { const cause = new Error('cross-device'); Object.defineProperty(cause, 'code', { value: 'EXDEV' }); throw cause; };",
        "syncBuiltinESMExports();",
        "const stats = lstatSync(ownerless);",
        "const removed = reclaimPrivateRuntimeOwnerlessQuarantine(ownerless, { directoryDevice: stats.dev, directoryInode: stats.ino }, createCleanupBudget(128, 60_000));",
        "const stages = readdirSync(root).filter((name) => name.startsWith('.sytui-ownerless-reclaim-'));",
        "const result = { removed, original: existsSync(ownerless), stages: stages.length };",
        "fs.renameSync = originalRename;",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      try {
        const result = await runProbe(source, {
          ...process.env,
          NODE_ENV: "test",
          SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
          TMPDIR: runtimeRoot,
        });
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(JSON.stringify({ removed: false, original: true, stages: 0 }));
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "linux")(
    "fails closed when the final stage component changes during removal",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-ownerless-final-race-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { existsSync, lstatSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const original = mkdtempSync(join(root, 'original-'));",
        "const originalStats = lstatSync(original);",
        "const stage = mkdtempSync(join(root, `.sytui-ownerless-reclaim-${String(originalStats.dev)}-${String(originalStats.ino)}-`));",
        "renameSync(original, join(stage, 'directory'));",
        "const replacement = mkdtempSync(join(root, 'replacement-'));",
        "writeFileSync(join(replacement, 'foreign-marker'), 'preserve');",
        "const retained = `${stage}-retained`;",
        "const stageName = stage.slice(stage.lastIndexOf('/') + 1);",
        "const originalLstat = fs.lstatSync;",
        "let stageScans = 0;",
        "let swapped = false;",
        "fs.lstatSync = (path, ...arguments_) => { const stats = originalLstat(path, ...arguments_); if (!swapped && typeof path === 'string' && path.endsWith('/' + stageName)) { stageScans += 1; if (stageScans === 2) { swapped = true; renameSync(stage, retained); renameSync(replacement, stage); } } return stats; };",
        "syncBuiltinESMExports();",
        `const { createCleanupBudget, reclaimPrivateRuntimeOwnerlessStaging } = await import(${JSON.stringify(cleanupUrl)});`,
        "const recovered = reclaimPrivateRuntimeOwnerlessStaging(stage, createCleanupBudget(128, 60_000));",
        "const result = { recovered, retained: existsSync(retained), stage: existsSync(stage), replacement: existsSync(replacement), marker: existsSync(join(stage, 'foreign-marker')), scans: stageScans };",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      try {
        const result = await runProbe(source, {
          ...process.env,
          NODE_ENV: "test",
          SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
          TMPDIR: runtimeRoot,
        });
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({
            recovered: false,
            retained: true,
            stage: true,
            replacement: false,
            marker: true,
            scans: 2,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );
});
