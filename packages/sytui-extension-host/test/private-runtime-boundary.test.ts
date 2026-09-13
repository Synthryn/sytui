import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { createCleanupBudget } from "../src/private-runtime-cleanup.ts";
import { privateRuntimeProcessStartToken } from "../src/private-runtime-process.ts";
import { ownerlessProcessStatus } from "../src/private-runtime.ts";

interface ChildResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const nodeMajorVersion = Number.parseInt(process.versions.node, 10);
const supportedNodeWorkerRuntime =
  typeof process.versions.bun !== "string" &&
  (process.platform === "darwin" || process.platform === "linux") &&
  nodeMajorVersion >= 22 &&
  nodeMajorVersion < 25;
const supportedLinuxNodeWorkerRuntime = process.platform === "linux" && supportedNodeWorkerRuntime;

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

function requireProcessStartToken(): string {
  const token = privateRuntimeProcessStartToken(process.pid);
  if (token === null) throw new Error("private runtime process start token is unavailable");
  return token;
}

describe("private runtime cleanup boundary", () => {
  it.skipIf(!supportedNodeWorkerRuntime)(
    "keeps an attested runtime through resumed beforeExit work and launches again",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-before-exit-resume-"));
      const processPermissionUrl = pathToFileURL(
        fileURLToPath(new URL("../src/process-permission.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync } from "node:fs";',
        'import { spawnSync } from "node:child_process";',
        `const { resolveTrustedNodeWorkerRuntime } = await import(${JSON.stringify(processPermissionUrl)});`,
        "const first = resolveTrustedNodeWorkerRuntime();",
        "if (first === null) process.exit(71);",
        "let result = null;",
        "process.once('beforeExit', () => setImmediate(() => {",
        "  const second = resolveTrustedNodeWorkerRuntime();",
        "  const launch = second === null ? null : spawnSync(second.executable, ['--version'], { stdio: 'ignore' });",
        "  result = { sameExecutable: second?.executable === first.executable, exists: second !== null && existsSync(second.executable), launched: launch?.status === 0 };",
        "}));",
        "process.once('exit', () => process.stdout.write(JSON.stringify(result)));",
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
          JSON.stringify({ sameExecutable: true, exists: true, launched: true }),
        );
      } finally {
        spawnSync("chmod", ["-R", "u+rwX", runtimeRoot], { stdio: "ignore" });
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!supportedLinuxNodeWorkerRuntime)(
    "materializes the worker image through its retained directory descriptor",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-directory-substitution-"));
      const processPermissionUrl = pathToFileURL(
        fileURLToPath(new URL("../src/process-permission.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { chmodSync, existsSync, mkdirSync, readdirSync, readlinkSync, renameSync, rmSync } from "node:fs";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const originalOpen = fs.openSync;",
        "let swapped = false;",
        "let retained = '';",
        "fs.openSync = (path, ...arguments_) => { if (!swapped && typeof path === 'string' && path.endsWith('/node')) { let target = ''; if (path.startsWith('/proc/self/fd/')) { try { target = readlinkSync(path.slice(0, path.lastIndexOf('/'))); } catch {} } else if (path.startsWith(root + '/sytui-node-worker-')) target = path.slice(0, path.lastIndexOf('/')); if (target.startsWith(root + '/sytui-node-worker-')) { swapped = true; retained = `${target}-retained`; renameSync(target, retained); mkdirSync(target, 0o700); } } return originalOpen(path, ...arguments_); };",
        'import { syncBuiltinESMExports } from "node:module";',
        'process.env.NODE_ENV = "test";',
        `process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT = ${JSON.stringify(runtimeRoot)};`,
        `process.env.TMPDIR = ${JSON.stringify(runtimeRoot)};`,
        "syncBuiltinESMExports();",
        `const { resolveTrustedNodeWorkerRuntime } = await import(${JSON.stringify(processPermissionUrl)});`,
        "const runtime = resolveTrustedNodeWorkerRuntime();",
        "const replacement = readdirSync(root).find((name) => name.startsWith('sytui-node-worker-') && `${root}/${name}` !== retained);",
        "const replacementEmpty = replacement === undefined || readdirSync(`${root}/${replacement}`).length === 0;",
        "const retainedImage = retained.length > 0 && readdirSync(retained).some((name) => name !== '.sytui-owner');",
        "const publicPath = runtime !== null && runtime.executable.startsWith(root + '/sytui-node-worker-') && !runtime.executable.startsWith('/proc/self/fd/');",
        "const result = { swapped, runtime: runtime !== null, replacementEmpty, retainedImage, publicPath };",
        "if (retained.length > 0) chmodSync(retained, 0o700); chmodSync(root, 0o700); rmSync(root, { recursive: true, force: true });",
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
            swapped: true,
            runtime: true,
            replacementEmpty: true,
            retainedImage: true,
            publicPath: true,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!supportedLinuxNodeWorkerRuntime)(
    "executes unrestricted probes through the attested executable descriptor",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-exec-substitution-"));
      const processPermissionUrl = pathToFileURL(
        fileURLToPath(new URL("../src/process-permission.ts", import.meta.url)),
      ).href;
      const source = [
        'import childProcess from "node:child_process";',
        'import { chmodSync, existsSync, mkdirSync, readlinkSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const originalSpawnSync = childProcess.spawnSync;",
        "let swapped = false;",
        "let observedExecutable = '';",
        "let replacedDirectory = '';",
        "const marker = `${root}/replacement-ran`;",
        "childProcess.spawnSync = (executable, argumentsList, options) => { if (!swapped && typeof executable === 'string' && argumentsList?.[0] === '--version') { swapped = true; observedExecutable = executable; let target = executable; try { if (target.startsWith('/proc/self/fd/')) target = readlinkSync(target); } catch {} replacedDirectory = target.slice(0, target.lastIndexOf('/')); const retainedDirectory = `${replacedDirectory}-retained`; chmodSync(replacedDirectory, 0o700); renameSync(replacedDirectory, retainedDirectory); mkdirSync(replacedDirectory, 0o700); writeFileSync(`${replacedDirectory}/node`, `#!/bin/sh\nprintf replacement > ${marker}\nprintf 'v22.23.2\\n'\n`); chmodSync(`${replacedDirectory}/node`, 0o700); let result; try { result = originalSpawnSync(executable, argumentsList, options); } finally { rmSync(replacedDirectory, { recursive: true, force: true }); renameSync(retainedDirectory, replacedDirectory); chmodSync(replacedDirectory, 0o500); } return result; } return originalSpawnSync(executable, argumentsList, options); };",
        'process.env.NODE_ENV = "test";',
        `process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT = ${JSON.stringify(runtimeRoot)};`,
        `process.env.TMPDIR = ${JSON.stringify(runtimeRoot)};`,
        'const { syncBuiltinESMExports } = await import("node:module");',
        "syncBuiltinESMExports();",
        `const { resolveTrustedNodeWorkerRuntime } = await import(${JSON.stringify(processPermissionUrl)});`,
        "const runtime = resolveTrustedNodeWorkerRuntime();",
        "const result = { runtime: runtime !== null, replacementRan: existsSync(marker), descriptorPath: observedExecutable.startsWith('/proc/self/fd/') };",
        "chmodSync(root, 0o700); for (const name of readdirSync(root)) { try { chmodSync(`${root}/${name}`, 0o700); } catch {} } rmSync(root, { recursive: true, force: true });",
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
          JSON.stringify({ runtime: true, replacementRan: false, descriptorPath: true }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "preserves absent trash authority across reopen without touching a replacement",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-absent-trash-race-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const quarantineUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-quarantine.ts", import.meta.url)),
      ).href;
      const treeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-tree.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, existsSync, lstatSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const quarantine = mkdtempSync(join(root, 'sytui-node-worker-quarantine-2000000000-dead-'));",
        "const ownerBytes = Buffer.from('sytui-node-worker-owner-v1\\npid=2000000000\\nstart=dead\\n');",
        "const ownerPath = join(quarantine, '.sytui-owner');",
        "writeFileSync(ownerPath, ownerBytes);",
        "chmodSync(ownerPath, 0o600);",
        "const directoryStats = lstatSync(quarantine);",
        "const lockStats = lstatSync(ownerPath);",
        "const owner = { directoryDevice: directoryStats.dev, directoryInode: directoryStats.ino, lockDevice: lockStats.dev, lockInode: lockStats.ino };",
        "const trash = join(quarantine, '.sytui-trash');",
        `const { closePrivateRuntimeQuarantine, createCleanupBudget } = await import(${JSON.stringify(cleanupUrl)});`,
        `const { finishPrivateRuntimeQuarantine, openPrivateRuntimeQuarantine } = await import(${JSON.stringify(quarantineUrl)});`,
        `const { removeKnownTrashEntries } = await import(${JSON.stringify(treeUrl)});`,
        "const first = openPrivateRuntimeQuarantine(quarantine, owner, ownerBytes, createCleanupBudget(4096, 60_000));",
        "if (first === null) process.exit(71);",
        "const absent = first.trashState.kind === 'absent';",
        "const durable = existsSync(join(quarantine, '.sytui-trash-receipt'));",
        "closePrivateRuntimeQuarantine(first);",
        "const attacker = mkdtempSync(join(root, 'attacker-trash-'));",
        "writeFileSync(join(attacker, 'foreign-marker'), 'preserve');",
        "renameSync(attacker, trash);",
        "const reopened = openPrivateRuntimeQuarantine(quarantine, owner, ownerBytes, createCleanupBudget(4096, 60_000));",
        "if (reopened === null) process.exit(72);",
        "const reopenedAbsent = reopened.trashState.kind === 'absent';",
        "let rejected = false;",
        "try { removeKnownTrashEntries(reopened, new Map(), createCleanupBudget(4096, 60_000)); } catch { rejected = true; }",
        "const finished = finishPrivateRuntimeQuarantine(reopened, createCleanupBudget(4096, 60_000));",
        "const preserved = existsSync(join(trash, 'foreign-marker'));",
        "closePrivateRuntimeQuarantine(reopened);",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ absent, durable, reopenedAbsent, rejected, finished, preserved }));",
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
            absent: true,
            durable: true,
            reopenedAbsent: true,
            rejected: true,
            finished: false,
            preserved: true,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "completes attested missing trash and rejects a mismatched replacement",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-missing-trash-completion-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const quarantineUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-quarantine.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const ownerBytes = Buffer.from(`sytui-node-worker-owner-v1\\npid=${String(process.pid)}\\nstart=cleanup\\n`);",
        `const { closePrivateRuntimeQuarantine, createCleanupBudget } = await import(${JSON.stringify(cleanupUrl)});`,
        `const { createPrivateRuntimeQuarantine, finishPrivateRuntimeQuarantine, openPrivateRuntimeQuarantine } = await import(${JSON.stringify(quarantineUrl)});`,
        "const results = [];",
        "for (const reopen of [false, true]) {",
        "  let quarantine = createPrivateRuntimeQuarantine(ownerBytes, false);",
        "  if (quarantine === null) process.exit(71);",
        "  const parent = quarantine.parent;",
        "  const owner = quarantine.parentOwnership;",
        "  const firstBudget = createCleanupBudget(26, 60_000);",
        "  const first = finishPrivateRuntimeQuarantine(quarantine, firstBudget);",
        "  const trashMissing = !existsSync(quarantine.trash);",
        "  const receiptRetained = existsSync(`${parent}/.sytui-trash-receipt`);",
        "  if (reopen) {",
        "    closePrivateRuntimeQuarantine(quarantine);",
        "    quarantine = openPrivateRuntimeQuarantine(parent, owner, ownerBytes, createCleanupBudget(4096, 60_000));",
        "    if (quarantine === null) process.exit(72);",
        "  }",
        "  const presentAuthority = quarantine.trashState.kind === 'present';",
        "  const second = finishPrivateRuntimeQuarantine(quarantine, createCleanupBudget(4096, 60_000));",
        "  results.push({ reopen, first, exhausted: firstBudget.work === firstBudget.maxWork, trashMissing, receiptRetained, presentAuthority, second, parentMissing: !existsSync(parent) });",
        "  closePrivateRuntimeQuarantine(quarantine);",
        "  rmSync(parent, { recursive: true, force: true });",
        "}",
        "const mismatched = createPrivateRuntimeQuarantine(ownerBytes, false);",
        "if (mismatched === null) process.exit(73);",
        "renameSync(mismatched.trash, `${mismatched.trash}-retained`);",
        "const replacement = mkdtempSync(join(root, 'replacement-trash-'));",
        "writeFileSync(join(replacement, 'foreign-marker'), 'preserve');",
        "renameSync(replacement, mismatched.trash);",
        "const mismatchRejected = !finishPrivateRuntimeQuarantine(mismatched, createCleanupBudget(4096, 60_000));",
        "const mismatchPreserved = existsSync(join(mismatched.trash, 'foreign-marker'));",
        "closePrivateRuntimeQuarantine(mismatched);",
        "rmSync(mismatched.parent, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ results, mismatchRejected, mismatchPreserved }));",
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
            results: [
              {
                reopen: false,
                first: false,
                exhausted: true,
                trashMissing: true,
                receiptRetained: true,
                presentAuthority: true,
                second: true,
                parentMissing: true,
              },
              {
                reopen: true,
                first: false,
                exhausted: true,
                trashMissing: true,
                receiptRetained: true,
                presentAuthority: true,
                second: true,
                parentMissing: true,
              },
            ],
            mismatchRejected: true,
            mismatchPreserved: true,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "preserves a receipt swapped after descriptor attestation",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-receipt-retirement-race-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const quarantineUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-quarantine.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { chmodSync, existsSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        "const originalRename = fs.renameSync;",
        "let receipt = '';",
        "let retained = '';",
        "let armed = false;",
        "fs.renameSync = (source, destination, ...arguments_) => {",
        "  if (armed && source === receipt) {",
        "    armed = false;",
        "    originalRename(source, retained);",
        "    writeFileSync(source, 'foreign-receipt');",
        "    chmodSync(source, 0o600);",
        "  }",
        "  return originalRename(source, destination, ...arguments_);",
        "};",
        "syncBuiltinESMExports();",
        `const { closePrivateRuntimeQuarantine, createCleanupBudget } = await import(${JSON.stringify(cleanupUrl)});`,
        `const { createPrivateRuntimeQuarantine, finishPrivateRuntimeQuarantine } = await import(${JSON.stringify(quarantineUrl)});`,
        "const ownerBytes = Buffer.from(`sytui-node-worker-owner-v1\\npid=${String(process.pid)}\\nstart=retirement\\n`);",
        "const quarantine = createPrivateRuntimeQuarantine(ownerBytes, false);",
        "if (quarantine === null) process.exit(71);",
        "receipt = join(quarantine.parent, '.sytui-trash-receipt');",
        "retained = join(quarantine.parent, '.sytui-trash-receipt-authorized');",
        "armed = true;",
        "const finished = finishPrivateRuntimeQuarantine(quarantine, createCleanupBudget(4096, 60_000));",
        "const stages = readdirSync(quarantine.parent).filter((name) => name.startsWith('.sytui-trash-receipt-retired-'));",
        "const replacementPreserved = stages.some((name) => { const path = join(quarantine.parent, name, '.sytui-trash-receipt'); return existsSync(path) && readFileSync(path, 'utf8') === 'foreign-receipt'; });",
        "const result = { finished, swapped: !armed, authorizedPreserved: existsSync(retained), replacementPreserved, canonicalMissing: !existsSync(receipt) };",
        "closePrivateRuntimeQuarantine(quarantine);",
        "rmSync(quarantine.parent, { recursive: true, force: true });",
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
            finished: false,
            swapped: true,
            authorizedPreserved: true,
            replacementPreserved: true,
            canonicalMissing: true,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "recovers receipt publication interrupted before and after atomic publish",
    async () => {
      const quarantineUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-quarantine.ts", import.meta.url)),
      ).href;
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      for (const interruption of ["temporary", "published"] as const) {
        const runtimeRoot = mkdtempSync(join(tmpdir(), `sytui-receipt-${interruption}-`));
        const source = [
          'import fs, { openSync, linkSync, writeSync } from "node:fs";',
          'import { syncBuiltinESMExports } from "node:module";',
          'import { dirname } from "node:path";',
          `const interruption = ${JSON.stringify(interruption)};`,
          "const originalOpen = fs.openSync;",
          "const originalLink = fs.linkSync;",
          "const interrupt = (path) => { writeSync(1, `${dirname(path)}\\n`); process.kill(process.pid, 'SIGKILL'); };",
          "fs.openSync = (path, ...arguments_) => { const descriptor = originalOpen(path, ...arguments_); if (interruption === 'temporary' && typeof path === 'string' && path.includes('.sytui-trash-receipt-init-')) interrupt(path); return descriptor; };",
          "fs.linkSync = (source, destination, ...arguments_) => { const result = originalLink(source, destination, ...arguments_); if (interruption === 'published' && typeof destination === 'string' && destination.endsWith('/.sytui-trash-receipt')) interrupt(destination); return result; };",
          "syncBuiltinESMExports();",
          `const { createPrivateRuntimeQuarantine } = await import(${JSON.stringify(quarantineUrl)});`,
          "const ownerBytes = Buffer.from(`sytui-node-worker-owner-v1\\npid=${String(process.pid)}\\nstart=interruption\\n`);",
          "createPrivateRuntimeQuarantine(ownerBytes, false);",
          "process.exit(72);",
        ].join("\n");
        try {
          const interrupted = await runProbe(source, {
            ...process.env,
            NODE_ENV: "test",
            SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
            TMPDIR: runtimeRoot,
          });
          const quarantine = interrupted.stdout.trim();
          expect(interrupted.status).not.toBe(0);
          expect(interrupted.stderr).toBe("");
          expect(quarantine).not.toBe("");

          const recovery = await runProbe(
            [
              'import { existsSync } from "node:fs";',
              `const quarantine = ${JSON.stringify(quarantine)};`,
              `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
              "initializePrivateRuntime();",
              "process.stdout.write(JSON.stringify({ removed: !existsSync(quarantine) }));",
            ].join("\n"),
            {
              ...process.env,
              NODE_ENV: "test",
              SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
              TMPDIR: runtimeRoot,
            },
          );
          expect(recovery.status).toBe(0);
          expect(recovery.stderr).toBe("");
          expect(recovery.stdout).toBe(JSON.stringify({ removed: true }));
        } finally {
          rmSync(runtimeRoot, { recursive: true, force: true });
        }
      }
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "does not migrate a nonempty pre-receipt trash tree",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-pre-receipt-trash-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const quarantineUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-quarantine.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const ownerBytes = Buffer.from('sytui-node-worker-owner-v1\\npid=2000000000\\nstart=dead\\n');",
        "const createLegacy = (marker) => {",
        "  const quarantine = mkdtempSync(join(root, 'sytui-node-worker-quarantine-2000000000-dead-'));",
        "  const ownerPath = join(quarantine, '.sytui-owner');",
        "  writeFileSync(ownerPath, ownerBytes);",
        "  chmodSync(ownerPath, 0o600);",
        "  const trash = join(quarantine, '.sytui-trash');",
        "  mkdirSync(trash, 0o700);",
        "  if (marker) writeFileSync(join(trash, 'foreign-marker'), 'preserve');",
        "  const directoryStats = lstatSync(quarantine);",
        "  const lockStats = lstatSync(ownerPath);",
        "  return { quarantine, trash, owner: { directoryDevice: directoryStats.dev, directoryInode: directoryStats.ino, lockDevice: lockStats.dev, lockInode: lockStats.ino } };",
        "};",
        "const foreign = createLegacy(true);",
        "const empty = createLegacy(false);",
        `const { closePrivateRuntimeQuarantine, createCleanupBudget } = await import(${JSON.stringify(cleanupUrl)});`,
        `const { finishPrivateRuntimeQuarantine, openPrivateRuntimeQuarantine } = await import(${JSON.stringify(quarantineUrl)});`,
        "const opened = openPrivateRuntimeQuarantine(foreign.quarantine, foreign.owner, ownerBytes, createCleanupBudget(4096, 60_000));",
        "const emptyOpened = openPrivateRuntimeQuarantine(empty.quarantine, empty.owner, ownerBytes, createCleanupBudget(4096, 60_000));",
        "const emptyRemoved = emptyOpened !== null && finishPrivateRuntimeQuarantine(emptyOpened, createCleanupBudget(4096, 60_000));",
        "if (emptyOpened !== null) closePrivateRuntimeQuarantine(emptyOpened);",
        "const result = { opened: opened !== null, marker: existsSync(join(foreign.trash, 'foreign-marker')), receipt: existsSync(join(foreign.quarantine, '.sytui-trash-receipt')), emptyRemoved, emptyMissing: !existsSync(empty.quarantine) };",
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
            opened: false,
            marker: true,
            receipt: false,
            emptyRemoved: true,
            emptyMissing: true,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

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

  it.skipIf(process.platform !== "darwin")(
    "stages an attested macOS removal before invoking rmdir",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-ownerless-darwin-race-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { existsSync, lstatSync, mkdtempSync, readdirSync, renameSync, rmSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const ownerless = mkdtempSync(join(root, 'ownerless-'));",
        "const replacement = mkdtempSync(join(root, 'replacement-'));",
        "const retained = `${ownerless}-retained`;",
        "const originalRmdir = fs.rmdirSync;",
        "let sourceRmdirCalls = 0;",
        "let replacementDeleted = false;",
        "fs.rmdirSync = (path, ...arguments_) => { if (path === ownerless) { sourceRmdirCalls += 1; renameSync(ownerless, retained); renameSync(replacement, ownerless); } const result = originalRmdir(path, ...arguments_); if (path === ownerless) replacementDeleted = !existsSync(ownerless); return result; };",
        "syncBuiltinESMExports();",
        `const { createCleanupBudget, reclaimPrivateRuntimeOwnerlessQuarantine } = await import(${JSON.stringify(cleanupUrl)});`,
        "const stats = lstatSync(ownerless);",
        "const removed = reclaimPrivateRuntimeOwnerlessQuarantine(ownerless, { directoryDevice: stats.dev, directoryInode: stats.ino }, createCleanupBudget(128, 60_000));",
        "const result = { removed, sourceRmdirCalls, replacementDeleted, original: existsSync(ownerless), replacement: existsSync(replacement), stages: readdirSync(root).filter((name) => name.startsWith('.sytui-remove-')).length };",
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
            removed: true,
            sourceRmdirCalls: 0,
            replacementDeleted: false,
            original: false,
            replacement: true,
            stages: 0,
          }),
        );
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

  it.skipIf(process.platform === "win32")(
    "requires two stable observations before confirming a matching owner",
    () => {
      const startToken = requireProcessStartToken();
      const budget = createCleanupBudget(1, 60_000);
      expect(ownerlessProcessStatus({ pid: process.pid, startToken }, budget)).toBe("unknown");
      expect(budget.work).toBe(1);
      const stableBudget = createCleanupBudget(2, 60_000);
      expect(ownerlessProcessStatus({ pid: process.pid, startToken }, stableBudget)).toBe("live");
      expect(stableBudget.work).toBe(2);
    },
  );

  it.skipIf(process.platform === "win32")(
    "confirms stable PID reuse only after matching foreign observations",
    () => {
      const budget = createCleanupBudget(2, 60_000);
      expect(
        ownerlessProcessStatus({ pid: process.pid, startToken: "foreign-token" }, budget),
      ).toBe("reused");
      expect(budget.work).toBe(2);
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
          TMPDIR: tmpdir(),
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
    "reports removal success while retaining a durable stage after finalization failure",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-removal-finalization-"));
      const runtimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { existsSync, readFileSync, readlinkSync, readdirSync, rmSync, writeFileSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const originalRmdir = fs.rmdirSync;",
        "let injected = false;",
        "fs.rmdirSync = (path, ...arguments_) => { let stageParent = ''; if (typeof path === 'string' && path.startsWith('/proc/self/fd/')) { const slash = path.indexOf('/', '/proc/self/fd/'.length); if (slash > 0) { try { stageParent = readlinkSync(path.slice(0, slash)); } catch {} } } if (!injected && typeof path === 'string' && path.includes('/.sytui-remove-') && !path.endsWith('/entry') && stageParent === root) { injected = true; const cause = new Error('forced stage finalization failure'); Object.defineProperty(cause, 'code', { value: 'EIO' }); throw cause; } return originalRmdir(path, ...arguments_); };",
        "syncBuiltinESMExports();",
        `const { createPrivateRuntimeLease } = await import(${JSON.stringify(runtimeUrl)});`,
        `const { closePrivateRuntimeQuarantine, createCleanupBudget, removePrivateRuntimeDirectory } = await import(${JSON.stringify(cleanupUrl)});`,
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "writeFileSync(`${lease.directory}/entry`, 'x');",
        "const ownerBytes = readFileSync(`${lease.directory}/.sytui-owner`);",
        "const result = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(4096, 60_000), null, ownerBytes);",
        "const stages = readdirSync(root).filter((name) => name.startsWith('.sytui-remove-'));",
        "const stageEntries = stages.length === 1 ? readdirSync(`${root}/${stages[0]}`) : [];",
        "const snapshot = { removed: result.removed, quarantine: result.quarantine !== null, source: existsSync(lease.directory), stages: stages.length, stageEntries };",
        "if (result.quarantine !== null) closePrivateRuntimeQuarantine(result.quarantine);",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(snapshot));",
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
        expect(result.stdout).toMatch(
          /^\{"removed":true,"quarantine":false,"source":false,"stages":1,"stageEntries":\["\.sytui-remove-record"\]\}$/u,
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "linux")(
    "retains an attested owner backup when no-replace restoration becomes uncertain",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-owner-restore-race-"));
      const runtimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { existsSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const originalFsync = fs.fsyncSync;",
        "const originalLink = fs.linkSync;",
        "let payloadFsyncFailed = false;",
        "let linkCalls = 0;",
        "fs.fsyncSync = (descriptor) => { let target = ''; try { target = readlinkSync(`/proc/self/fd/${String(descriptor)}`); } catch {} if (!payloadFsyncFailed && target.endsWith('/payload')) { payloadFsyncFailed = true; const cause = new Error('forced owner restore uncertainty'); Object.defineProperty(cause, 'code', { value: 'EIO' }); throw cause; } return originalFsync(descriptor); };",
        "fs.linkSync = (sourcePath, destinationPath, ...arguments_) => { linkCalls += 1; if (linkCalls === 3) { writeFileSync(destinationPath, 'foreign'); const cause = new Error('forced no-replace uncertainty'); Object.defineProperty(cause, 'code', { value: 'EIO' }); throw cause; } return originalLink(sourcePath, destinationPath, ...arguments_); };",
        "syncBuiltinESMExports();",
        `const { createPrivateRuntimeLease } = await import(${JSON.stringify(runtimeUrl)});`,
        `const { closePrivateRuntimeQuarantine, createCleanupBudget, removePrivateRuntimeDirectory } = await import(${JSON.stringify(cleanupUrl)});`,
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "writeFileSync(`${lease.directory}/entry`, 'x');",
        "const ownerBytes = readFileSync(`${lease.directory}/.sytui-owner`);",
        "const result = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(4096, 60_000), null, ownerBytes);",
        "const quarantine = result.quarantine;",
        "const ownerPath = quarantine === null ? '' : `${quarantine.payload}/.sytui-owner`;",
        "const backupPath = quarantine === null ? '' : quarantine.ownerBackup;",
        "const snapshot = { removed: result.removed, quarantine: quarantine !== null, source: existsSync(lease.directory), foreignOwner: ownerPath.length > 0 && existsSync(ownerPath) ? readFileSync(ownerPath, 'utf8') : null, backup: backupPath.length > 0 && existsSync(backupPath) };",
        "if (quarantine !== null) closePrivateRuntimeQuarantine(quarantine);",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(snapshot));",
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
            removed: false,
            quarantine: true,
            source: false,
            foreignOwner: "foreign",
            backup: true,
          }),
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
            replacement: false,
            stage: true,
            stages: 2,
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
