import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { supportsCanonicalNodeVersion } from "../../../scripts/release-package-contract.mjs";

import { createCleanupBudget } from "../src/private-runtime-cleanup.ts";
import { privateRuntimeProcessStartToken } from "../src/private-runtime-process.ts";
import { ownerlessProcessStatus } from "../src/private-runtime.ts";

interface ChildResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const supportedNodeWorkerRuntime =
  typeof process.versions.bun !== "string" &&
  (process.platform === "darwin" || process.platform === "linux") &&
  supportsCanonicalNodeVersion(process.versions.node);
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

function rootAttestationProbeSource(sharedUrl: string, before = false): string {
  return [
    'import { lstatSync } from "node:fs";',
    `const { ensurePrivateRuntimeRoot, isPrivateRuntimeRootAttested } = await import(${JSON.stringify(sharedUrl)});`,
    `const before = ${String(before)};`,
    "let result = false; try { result = ensurePrivateRuntimeRoot(); } catch {}",
    "let mode = null; let symbolic = false; try { const stats = lstatSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? ''); symbolic = stats.isSymbolicLink(); mode = symbolic ? null : stats.mode & 0o7777; } catch {}",
    "process.stdout.write(JSON.stringify({ before, result, attested: isPrivateRuntimeRootAttested(), mode, symbolic }));",
  ].join("\n");
}

describe("private runtime cleanup boundary", () => {
  it("creates an absent explicit root below the approved /tmp alias", async () => {
    const parent = mkdtempSync(join(tmpdir(), "sytui-root-parent-"));
    const root = join("/tmp", basename(parent), "runtime");
    const sharedUrl = pathToFileURL(
      fileURLToPath(new URL("../src/private-runtime-shared.ts", import.meta.url)),
    ).href;
    try {
      const result = await runProbe(rootAttestationProbeSource(sharedUrl), {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: root,
        TMPDIR: "/tmp",
      });
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(
        JSON.stringify({
          before: false,
          result: true,
          attested: true,
          mode: 0o700,
          symbolic: false,
        }),
      );
      expect(existsSync(root)).toBe(true);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("rejects an explicit root with the wrong mode", async () => {
    const root = mkdtempSync(join("/tmp", "sytui-root-mode-"));
    const sharedUrl = pathToFileURL(
      fileURLToPath(new URL("../src/private-runtime-shared.ts", import.meta.url)),
    ).href;
    chmodSync(root, 0o755);
    try {
      const result = await runProbe(rootAttestationProbeSource(sharedUrl, true), {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: root,
        TMPDIR: "/tmp",
      });
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(
        JSON.stringify({
          before: true,
          result: false,
          attested: false,
          mode: 0o755,
          symbolic: false,
        }),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects an explicit root with the wrong owner", async () => {
    const root = mkdtempSync(join("/tmp", "sytui-root-owner-"));
    const sharedUrl = pathToFileURL(
      fileURLToPath(new URL("../src/private-runtime-shared.ts", import.meta.url)),
    ).href;
    const source = rootAttestationProbeSource(sharedUrl, true).replace(
      'import { lstatSync } from "node:fs";',
      'import { lstatSync } from "node:fs";\nconst getuid = process.getuid; Object.defineProperty(process, "getuid", { value: () => (getuid?.() ?? 0) + 1 });',
    );
    try {
      const result = await runProbe(source, {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: root,
        TMPDIR: "/tmp",
      });
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(
        JSON.stringify({
          before: true,
          result: false,
          attested: false,
          mode: 0o700,
          symbolic: false,
        }),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("rejects a final root symlink without touching its target", async () => {
    const parent = mkdtempSync(join(tmpdir(), "sytui-root-symlink-"));
    const target = mkdtempSync(join(parent, "target-"));
    const root = join(parent, "runtime");
    const sharedUrl = pathToFileURL(
      fileURLToPath(new URL("../src/private-runtime-shared.ts", import.meta.url)),
    ).href;
    symlinkSync(target, root, "dir");
    try {
      const result = await runProbe(rootAttestationProbeSource(sharedUrl, true), {
        ...process.env,
        NODE_ENV: "test",
        SYTUI_TEST_PRIVATE_RUNTIME_ROOT: root,
        TMPDIR: parent,
      });
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(
        JSON.stringify({
          before: true,
          result: false,
          attested: false,
          mode: null,
          symbolic: true,
        }),
      );
      expect(lstatSync(target).isDirectory()).toBe(true);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it.skipIf(!supportedNodeWorkerRuntime)(
    "publishes the source receipt before the first payload move",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-source-receipt-publish-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const runtimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const sourceUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-source.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";',
        `const { createPrivateRuntimeLease } = await import(${JSON.stringify(runtimeUrl)});`,
        `const { closePrivateRuntimeQuarantine, createCleanupBudget, removePrivateRuntimeDirectory } = await import(${JSON.stringify(cleanupUrl)});`,
        `const { readPrivateRuntimeSourceIdentity } = await import(${JSON.stringify(sourceUrl)});`,
        "const lease = createPrivateRuntimeLease(); if (lease === null) process.exit(71);",
        "writeFileSync(`${lease.directory}/entry`, 'x');",
        "const ownerBytes = readFileSync(`${lease.directory}/.sytui-owner`);",
        "const budget = createCleanupBudget(20, 60_000);",
        "const result = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, budget, null, ownerBytes);",
        "const quarantine = result.quarantine; if (quarantine === null) process.exit(72);",
        "const names = readdirSync(quarantine.parent);",
        "const identity = readPrivateRuntimeSourceIdentity(quarantine.parent, true, createCleanupBudget(256, 60_000), quarantine.parentDirectoryDescriptor);",
        "const receipt = readFileSync(`${quarantine.parent}/.sytui-source-receipt`, 'utf8');",
        "const snapshot = { moved: quarantine.payloadMoved, quarantined: true, withinBudget: budget.work <= budget.maxWork, canonical: names.includes('.sytui-source-receipt'), temporary: names.some((name) => name.startsWith('.sytui-source-receipt-init-')), receiptHeader: receipt.split('\\n', 1)[0], receiptType: receipt.split('\\n', 2)[1], identityMatches: identity?.directoryDevice === quarantine.sourceIdentity?.directoryDevice && identity?.directoryInode === quarantine.sourceIdentity?.directoryInode, payload: existsSync(quarantine.payload) };",
        "closePrivateRuntimeQuarantine(quarantine); rmSync(process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT ?? '', { recursive: true, force: true }); process.stdout.write(JSON.stringify(snapshot));",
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
            moved: true,
            quarantined: true,
            withinBudget: true,
            canonical: true,
            temporary: false,
            receiptHeader: "sytui-node-worker-source-v2",
            receiptType: "type=directory",
            identityMatches: true,
            payload: true,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!supportedNodeWorkerRuntime)(
    "decodes a legacy v1 source receipt without a type field",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-source-receipt-legacy-"));
      const sourceUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-source.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, lstatSync, mkdirSync, rmSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        `const sourceUrl = ${JSON.stringify(sourceUrl)};`,
        "const parent = join(root, 'parent'); mkdirSync(parent, 0o700);",
        "const stats = lstatSync(parent);",
        "writeFileSync(join(parent, '.sytui-source-receipt'), `sytui-node-worker-source-v1\\ndirectory-dev=${String(stats.dev)}\\ndirectory-ino=${String(stats.ino)}\\nlock-dev=none\\nlock-ino=none\\n`);",
        "chmodSync(join(parent, '.sytui-source-receipt'), 0o600);",
        `const { readPrivateRuntimeSourceIdentity } = await import(${JSON.stringify(sourceUrl)});`,
        "const identity = readPrivateRuntimeSourceIdentity(parent, true, { deadline: process.hrtime.bigint() + 60_000_000_000n, maxWork: 256, work: 0 });",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(identity));",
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
          /^\{"directoryDevice":\d+,"directoryInode":\d+,"lockDevice":null,"lockInode":null\}$/u,
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "leaves same-uid legacy candidates in shared temporary storage untouched",
    async () => {
      const privateParent = mkdtempSync(join(tmpdir(), "sytui-root-private-parent-"));
      const scavengeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        "const ambient = mkdtempSync(join('/private/tmp', 'sytui-node-worker-2000000000-'));",
        "const owner = join(ambient, '.sytui-owner');",
        "writeFileSync(owner, 'sytui-node-worker-owner-v1\\npid=2000000000\\nstart=legacy\\n');",
        "chmodSync(owner, 0o600);",
        `const { scavengePrivateRuntimeDirectories } = await import(${JSON.stringify(scavengeUrl)});`,
        "scavengePrivateRuntimeDirectories((directory) => rmSync(directory, { recursive: true, force: true }), (directory) => rmSync(directory, { recursive: true, force: true }));",
        "const preserved = existsSync(ambient);",
        "rmSync(ambient, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify({ preserved }));",
      ].join("\n");
      try {
        const environment: NodeJS.ProcessEnv = {
          ...process.env,
          NODE_ENV: "production",
          TMPDIR: privateParent,
          NODE_OPTIONS: "",
        };
        delete environment.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;
        const result = await runProbe(source, environment);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(JSON.stringify({ preserved: true }));
      } finally {
        rmSync(privateParent, { recursive: true, force: true });
      }
    },
  );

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
    "creates a sealed worker image with all mutation seals",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-sealed-image-"));
      const processPermissionUrl = pathToFileURL(
        fileURLToPath(new URL("../src/process-permission.ts", import.meta.url)),
      ).href;
      const source = [
        'import { createHash } from "node:crypto";',
        'import { closeSync, fstatSync, ftruncateSync, readFileSync, readlinkSync, writeSync } from "node:fs";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        `process.env.NODE_ENV = "test";`,
        `process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT = ${JSON.stringify(runtimeRoot)};`,
        `process.env.TMPDIR = ${JSON.stringify(runtimeRoot)};`,
        'const { createLinuxSealedExecutable } = await import("@sytui/host-node");',
        'import { syncBuiltinESMExports } from "node:module";',
        "syncBuiltinESMExports();",
        `const { resolveTrustedNodeWorkerRuntime } = await import(${JSON.stringify(processPermissionUrl)});`,
        "const runtime = resolveTrustedNodeWorkerRuntime();",
        "const image = createLinuxSealedExecutable(readFileSync(process.execPath));",
        "if (runtime === null || image === null) process.exitCode = 71; else {",
        "  const target = readlinkSync(`/proc/self/fd/${String(image.fd)}`);",
        "  let writeDenied = false; try { writeSync(image.fd, Buffer.from('x'), 0, 1, 0); } catch { writeDenied = true; }",
        "  let truncateDenied = false; try { ftruncateSync(image.fd, 0); } catch { truncateDenied = true; }",
        "  const bytes = readFileSync(`/proc/self/fd/${String(image.fd)}`);",
        "  const result = { runtimePath: runtime.executable.startsWith('/proc/self/fd/'), memfd: target.startsWith('/memfd:'), seals: image.seals, writeDenied, truncateDenied, exactDigest: image.sha256 === createHash('sha256').update(bytes).digest('hex'), exactSize: image.size === fstatSync(image.fd).size };",
        "  closeSync(image.fd); process.stdout.write(JSON.stringify(result));",
        "}",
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
            runtimePath: true,
            memfd: true,
            seals: 15,
            writeDenied: true,
            truncateDenied: true,
            exactDigest: true,
            exactSize: true,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!supportedLinuxNodeWorkerRuntime)(
    "executes through a sealed descriptor after a pathname mutation attempt",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-exec-substitution-"));
      const processPermissionUrl = pathToFileURL(
        fileURLToPath(new URL("../src/process-permission.ts", import.meta.url)),
      ).href;
      const source = [
        'import childProcess from "node:child_process";',
        'import { existsSync, rmSync, writeFileSync } from "node:fs";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const originalSpawnSync = childProcess.spawnSync;",
        "let swapped = false;",
        "let observedExecutable = '';",
        "let mutationDenied = false;",
        "const marker = `${root}/replacement-ran`;",
        "childProcess.spawnSync = (executable, argumentsList, options) => { if (!swapped && typeof executable === 'string' && argumentsList?.[0] === '--version') { swapped = true; observedExecutable = executable; try { writeFileSync(executable, 'replacement'); } catch { mutationDenied = true; } return originalSpawnSync(executable, argumentsList, options); } return originalSpawnSync(executable, argumentsList, options); };",
        'process.env.NODE_ENV = "test";',
        `process.env.SYTUI_TEST_PRIVATE_RUNTIME_ROOT = ${JSON.stringify(runtimeRoot)};`,
        `process.env.TMPDIR = ${JSON.stringify(runtimeRoot)};`,
        'const { syncBuiltinESMExports } = await import("node:module");',
        "syncBuiltinESMExports();",
        `const { resolveTrustedNodeWorkerRuntime } = await import(${JSON.stringify(processPermissionUrl)});`,
        "const runtime = resolveTrustedNodeWorkerRuntime();",
        "const result = { runtime: runtime !== null, replacementRan: existsSync(marker), descriptorPath: observedExecutable.startsWith('/proc/self/fd/'), mutationDenied };",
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
            runtime: true,
            replacementRan: false,
            descriptorPath: true,
            mutationDenied: true,
          }),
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
        'import fs, { chmodSync, existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        "const originalFstat = fs.fstatSync;",
        "const originalRename = fs.renameSync;",
        "let receipt = '';",
        "let retained = '';",
        "let receiptDevice = 0;",
        "let receiptInode = 0;",
        "let armed = false;",
        "fs.fstatSync = (descriptor, ...arguments_) => {",
        "  const stats = originalFstat(descriptor, ...arguments_);",
        "  if (armed && stats.dev === receiptDevice && stats.ino === receiptInode) {",
        "    armed = false;",
        "    originalRename(receipt, retained);",
        "    writeFileSync(receipt, 'foreign-receipt');",
        "    chmodSync(receipt, 0o600);",
        "  }",
        "  return stats;",
        "};",
        "syncBuiltinESMExports();",
        `const { closePrivateRuntimeQuarantine, createCleanupBudget } = await import(${JSON.stringify(cleanupUrl)});`,
        `const { createPrivateRuntimeQuarantine, finishPrivateRuntimeQuarantine } = await import(${JSON.stringify(quarantineUrl)});`,
        "const ownerBytes = Buffer.from(`sytui-node-worker-owner-v1\\npid=${String(process.pid)}\\nstart=retirement\\n`);",
        "const quarantine = createPrivateRuntimeQuarantine(ownerBytes, false);",
        "if (quarantine === null) process.exit(71);",
        "receipt = join(quarantine.parent, '.sytui-trash-receipt');",
        "retained = join(quarantine.parent, '.sytui-trash-receipt-authorized');",
        "const receiptStats = lstatSync(receipt); receiptDevice = receiptStats.dev; receiptInode = receiptStats.ino;",
        "armed = true;",
        "const finished = finishPrivateRuntimeQuarantine(quarantine, createCleanupBudget(4096, 60_000));",
        "const replacementPreserved = existsSync(receipt) && readFileSync(receipt, 'utf8') === 'foreign-receipt';",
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
            canonicalMissing: false,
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

  it.skipIf(!supportedNodeWorkerRuntime)(
    "rolls back receipt initialization under bounded work budgets",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-receipt-budget-"));
      const trashUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-quarantine-trash.ts", import.meta.url)),
      ).href;
      const sharedUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-shared.ts", import.meta.url)),
      ).href;
      const journalUrl = pathToFileURL(
        fileURLToPath(
          new URL("../../sytui-host-node/src/native-cleanup-journal-private.ts", import.meta.url),
        ),
      ).href;
      const source = [
        'import { closeSync, constants, mkdtempSync, openSync, readdirSync, rmSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        `const trashUrl = ${JSON.stringify(trashUrl)};`,
        `const sharedUrl = ${JSON.stringify(sharedUrl)};`,
        `const journalUrl = ${JSON.stringify(journalUrl)};`,
        "const { createPrivateRuntimeTrash } = await import(trashUrl);",
        "const { closePrivateRuntimeDescriptor, createCleanupBudget } = await import(sharedUrl);",
        "const { openNativeCleanupJournal } = await import(journalUrl);",
        "const results = [];",
        "for (const maxWork of [4, 6, 8, 10, 12]) {",
        "  const parent = mkdtempSync(join(root, `sytui-node-worker-quarantine-2000000000-dead-${String(maxWork)}-`));",
        "  const descriptor = openSync(parent, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | constants.O_NOFOLLOW);",
        "  let created = false;",
        "  try { created = createPrivateRuntimeTrash(parent, descriptor, createCleanupBudget(maxWork, 60_000)) !== null; } catch {}",
        "  const entries = readdirSync(parent);",
        "  const journal = openNativeCleanupJournal();",
        "  const reconciled = journal.outcome === 'retained' ? journal.reconcile() : { outcome: journal.outcome, reserved: -1, live: -1 };",
        "  journal.close();",
        "  results.push({ maxWork, created, residue: entries.filter((entry) => entry.startsWith('.sytui-trash-') || entry.startsWith('.sytui-remove-')), journal: reconciled });",
        "  closePrivateRuntimeDescriptor(descriptor);",
        "  rmSync(parent, { recursive: true, force: true });",
        "}",
        "process.stdout.write(JSON.stringify(results));",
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
        expect(JSON.parse(result.stdout)).toEqual(
          [4, 6, 8, 10, 12].map((maxWork) => ({
            maxWork,
            created: false,
            residue: [],
            journal: { outcome: "disposed", reserved: 0, live: 0 },
          })),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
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

  it.skipIf(!supportedLinuxNodeWorkerRuntime)(
    "uses the reserved rollback budget after a post-retirement failure",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-post-retirement-budget-"));
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { constants, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, rmSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const parent = mkdtempSync(join(root, 'parent-'));",
        "const child = join(parent, 'entry'); mkdirSync(child, 0o700);",
        "const parentDescriptor = openSync(parent, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);",
        "const childStats = lstatSync(child);",
        "const childPath = `/proc/self/fd/${String(parentDescriptor)}/entry`;",
        "const originalRmdir = fs.rmdirSync; let injected = false;",
        "fs.rmdirSync = (path, ...arguments_) => { if (!injected && path === childPath) { injected = true; const cause = new Error('post-retirement failure'); Object.defineProperty(cause, 'code', { value: 'EIO' }); throw cause; } return originalRmdir(path, ...arguments_); };",
        "syncBuiltinESMExports();",
        `const { createCleanupBudget, removePrivateRuntimeDirectoryEntry } = await import(${JSON.stringify(cleanupUrl)});`,
        "const budget = createCleanupBudget(64, 60_000); budget.work = 16;",
        "const removed = removePrivateRuntimeDirectoryEntry(parentDescriptor, 'entry', { directoryDevice: childStats.dev, directoryInode: childStats.ino }, budget, child, null);",
        "const stageEntries = readdirSync(parent).filter((name) => name.startsWith('.sytui-remove-')).length;",
        "const result = { removed, injected, source: existsSync(child), stageEntries, withinBudget: budget.work <= budget.maxWork, work: budget.work };",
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
        expect(result.stdout).toMatch(
          /^\{"removed":false,"injected":true,"source":true,"stageEntries":0,"withinBudget":true,"work":(?:1[6-9]|[2-5][0-9]|6[0-4])\}$/u,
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

  for (const phase of ["cleanup", "retry"] as const) {
    for (const replacement of ["regular", "symlink", "hardlink"] as const) {
      it.skipIf(!supportedNodeWorkerRuntime)(
        `preserves a ${replacement} replacement raced into owner-backup ${phase} retirement`,
        async () => {
          const runtimeRoot = mkdtempSync(
            join(tmpdir(), `sytui-owner-backup-${phase}-${replacement}-`),
          );
          const runtimeUrl = pathToFileURL(
            fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
          ).href;
          const cleanupJournalUrl = pathToFileURL(
            fileURLToPath(new URL("../src/private-runtime-cleanup-journal.ts", import.meta.url)),
          ).href;
          const cleanupUrl = pathToFileURL(
            fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
          ).href;
          const quarantineUrl = pathToFileURL(
            fileURLToPath(new URL("../src/private-runtime-quarantine.ts", import.meta.url)),
          ).href;
          const source = [
            'import fs, { existsSync, linkSync, lstatSync, readFileSync, readlinkSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";',
            'import { syncBuiltinESMExports } from "node:module";',
            'import { dirname, join } from "node:path";',
            `const root = ${JSON.stringify(runtimeRoot)};`,
            `const phase = ${JSON.stringify(phase)};`,
            `const replacementKind = ${JSON.stringify(replacement)};`,
            `const { createPrivateRuntimeLease } = await import(${JSON.stringify(runtimeUrl)});`,
            `const { reconcilePrivateRuntimeCleanupJournal } = await import(${JSON.stringify(cleanupJournalUrl)});`,
            `const { closePrivateRuntimeQuarantine, createCleanupBudget, removePrivateRuntimeDirectory } = await import(${JSON.stringify(cleanupUrl)});`,
            `const { finishPrivateRuntimeQuarantine, unlinkQuarantineOwnerBackup } = await import(${JSON.stringify(quarantineUrl)});`,
            "const lease = createPrivateRuntimeLease(); if (lease === null) process.exit(71);",
            "writeFileSync(`${lease.directory}/entry`, 'x'); const ownerBytes = readFileSync(`${lease.directory}/.sytui-owner`); const ownerIdentity = lstatSync(`${lease.directory}/.sytui-owner`); const findStageEntry = () => { const parentName = readdirSync(root).find((name) => name.startsWith('sytui-node-worker-quarantine-')); if (parentName === undefined) return null; const parent = join(root, parentName); const stageName = readdirSync(parent).find((name) => name.startsWith('.sytui-owner-backup-remove-')); return stageName === undefined ? null : join(parent, stageName, 'entry'); };",
            "let quarantine; let removal; let retryFinish = false;",
            "if (phase === 'retry') { const originalFstat = fs.fstatSync; let interrupted = false; fs.fstatSync = (fd, ...args) => { const stats = originalFstat(fd, ...args); const stageEntry = findStageEntry(); if (!interrupted && stageEntry !== null && stats.dev === ownerIdentity.dev && stats.ino === ownerIdentity.ino) { interrupted = true; const cause = new Error('forced retirement interruption'); Object.defineProperty(cause, 'code', { value: 'EIO' }); throw cause; } return stats; }; syncBuiltinESMExports(); const initial = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(4096, 60_000), null, ownerBytes); fs.fstatSync = originalFstat; syncBuiltinESMExports(); if (initial.quarantine === null || !interrupted) process.exit(72); quarantine = initial.quarantine; if (reconcilePrivateRuntimeCleanupJournal() !== 'retained') process.exit(75); }",
            "const originalFstat = fs.fstatSync; let injected = false; let backupPath = ''; let retainedPath = ''; const sentinelPath = join(root, 'sentinel'); const hardlinkSource = join(root, 'hardlink-source'); writeFileSync(sentinelPath, 'sentinel-preserved'); writeFileSync(hardlinkSource, 'hardlink-preserved', { mode: 0o600 });",
            "fs.fstatSync = (fd, ...args) => { const stats = originalFstat(fd, ...args); const stageEntry = findStageEntry(); if (!injected && stageEntry !== null && stats.dev === ownerIdentity.dev && stats.ino === ownerIdentity.ino) { injected = true; const parent = dirname(dirname(stageEntry)); backupPath = join(parent, '.sytui-owner-backup'); retainedPath = join(parent, 'owner-backup-raced-original'); if (replacementKind === 'regular') writeFileSync(backupPath, 'regular-replacement', { mode: 0o600 }); else if (replacementKind === 'symlink') symlinkSync(sentinelPath, backupPath); else linkSync(hardlinkSource, backupPath); } return stats; }; syncBuiltinESMExports();",
            "if (phase === 'cleanup') { removal = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(4096, 60_000), null, ownerBytes); quarantine = removal.quarantine; } else { retryFinish = unlinkQuarantineOwnerBackup(quarantine, createCleanupBudget(4096, 60_000)); }",
            "if (quarantine === null) process.exit(74);",
            "const replacementSurvives = !injected ? false : replacementKind === 'regular' ? readFileSync(backupPath, 'utf8') === 'regular-replacement' : replacementKind === 'symlink' ? lstatSync(backupPath).isSymbolicLink() && readlinkSync(backupPath) === sentinelPath && readFileSync(sentinelPath, 'utf8') === 'sentinel-preserved' : lstatSync(backupPath).ino === lstatSync(hardlinkSource).ino && lstatSync(hardlinkSource).nlink === 2;",
            "const stagedOriginal = findStageEntry(); const originalSurvives = (existsSync(retainedPath) && Buffer.compare(readFileSync(retainedPath), ownerBytes) === 0) || (stagedOriginal !== null && Buffer.compare(readFileSync(stagedOriginal), ownerBytes) === 0);",
            "const terminalReported = phase === 'cleanup' ? !removal.removed : !retryFinish; const pendingJournalOutcome = reconcilePrivateRuntimeCleanupJournal();",
            "const stageEntriesAfterRace = readdirSync(quarantine.parent).filter((name) => name.startsWith('.sytui-owner-backup-remove-')).length;",
            "fs.fstatSync = originalFstat; syncBuiltinESMExports();",
            "unlinkSync(backupPath); if (existsSync(retainedPath)) renameSync(retainedPath, quarantine.ownerBackup); const stageToResolve = findStageEntry(); if (stageToResolve !== null) unlinkSync(stageToResolve); const backupFinished = unlinkQuarantineOwnerBackup(quarantine, createCleanupBudget(4096, 60_000)); const recoveredJournalOutcome = reconcilePrivateRuntimeCleanupJournal(); const finished = phase === 'cleanup' ? finishPrivateRuntimeQuarantine(quarantine, createCleanupBudget(4096, 60_000)) : backupFinished;",
            "const snapshot = { injected, terminalReported, pendingJournalOutcome, replacementSurvives, originalSurvives, stageEntriesAfterRace, backupFinished, recoveredJournalOutcome, finished, parentMissing: !existsSync(quarantine.parent), sentinel: readFileSync(sentinelPath, 'utf8'), hardlinkSourceExists: existsSync(hardlinkSource) };",
            "closePrivateRuntimeQuarantine(quarantine); rmSync(root, { recursive: true, force: true }); process.stdout.write(JSON.stringify(snapshot));",
          ].join("\n");
          try {
            const result = await runProbe(source, {
              ...process.env,
              NODE_ENV: "test",
              SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
              TMPDIR: tmpdir(),
            });
            expect(
              result.status,
              JSON.stringify({ stdout: result.stdout, stderr: result.stderr }),
            ).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toBe(
              JSON.stringify({
                injected: true,
                terminalReported: true,
                pendingJournalOutcome: "preserved",
                replacementSurvives: true,
                originalSurvives: true,
                stageEntriesAfterRace: 1,
                backupFinished: true,
                recoveredJournalOutcome: "disposed",
                finished: true,
                parentMissing: phase === "cleanup",
                sentinel: "sentinel-preserved",
                hardlinkSourceExists: true,
              }),
            );
          } finally {
            rmSync(runtimeRoot, { recursive: true, force: true });
          }
        },
      );
    }
  }

  for (const phase of ["cleanup", "retry"] as const) {
    for (const replacement of ["regular", "symlink", "hardlink"] as const) {
      it.skipIf(!supportedNodeWorkerRuntime)(
        `preserves a ${replacement} stage-entry replacement before native owner-backup removal during ${phase}`,
        async () => {
          const runtimeRoot = mkdtempSync(
            join(tmpdir(), `sytui-owner-backup-stage-${phase}-${replacement}-`),
          );
          const runtimeUrl = pathToFileURL(
            fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
          ).href;
          const cleanupJournalUrl = pathToFileURL(
            fileURLToPath(new URL("../src/private-runtime-cleanup-journal.ts", import.meta.url)),
          ).href;
          const cleanupUrl = pathToFileURL(
            fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
          ).href;
          const quarantineUrl = pathToFileURL(
            fileURLToPath(new URL("../src/private-runtime-quarantine.ts", import.meta.url)),
          ).href;
          const source = [
            'import fs, { existsSync, linkSync, lstatSync, readFileSync, readlinkSync, readdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";',
            'import { syncBuiltinESMExports } from "node:module";',
            'import { join } from "node:path";',
            `const root = ${JSON.stringify(runtimeRoot)};`,
            `const phase = ${JSON.stringify(phase)};`,
            `const replacementKind = ${JSON.stringify(replacement)};`,
            `const { createPrivateRuntimeLease } = await import(${JSON.stringify(runtimeUrl)});`,
            `const { reconcilePrivateRuntimeCleanupJournal } = await import(${JSON.stringify(cleanupJournalUrl)});`,
            `const { closePrivateRuntimeQuarantine, createCleanupBudget, removePrivateRuntimeDirectory } = await import(${JSON.stringify(cleanupUrl)});`,
            `const { unlinkQuarantineOwnerBackup } = await import(${JSON.stringify(quarantineUrl)});`,
            "const lease = createPrivateRuntimeLease(); if (lease === null) process.exit(71);",
            "writeFileSync(`${lease.directory}/entry`, 'x'); const ownerBytes = readFileSync(`${lease.directory}/.sytui-owner`); const ownerIdentity = lstatSync(`${lease.directory}/.sytui-owner`);",
            "const findStageEntry = () => { const parentName = readdirSync(root).find((name) => name.startsWith('sytui-node-worker-quarantine-')); if (parentName === undefined) return null; const parent = join(root, parentName); const stageName = readdirSync(parent).find((name) => name.startsWith('.sytui-owner-backup-remove-')); return stageName === undefined ? null : join(parent, stageName, 'entry'); };",
            "let quarantine; let removal; let retryFinish = false;",
            "if (phase === 'retry') { const originalFstat = fs.fstatSync; let interrupted = false; fs.fstatSync = (fd, ...args) => { const stats = originalFstat(fd, ...args); const stageEntry = findStageEntry(); if (!interrupted && stageEntry !== null && stats.dev === ownerIdentity.dev && stats.ino === ownerIdentity.ino) { interrupted = true; const cause = new Error('forced owner-backup removal interruption'); Object.defineProperty(cause, 'code', { value: 'EIO' }); throw cause; } return stats; }; syncBuiltinESMExports(); const initial = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(4096, 60_000), null, ownerBytes); fs.fstatSync = originalFstat; syncBuiltinESMExports(); if (initial.quarantine === null || !interrupted) process.exit(72); quarantine = initial.quarantine; if (reconcilePrivateRuntimeCleanupJournal() !== 'retained') process.exit(75); }",
            "const originalFstat = fs.fstatSync; let injected = false; let stageEntryPath = ''; const savedOriginal = join(root, 'attested-owner-backup'); const sentinelPath = join(root, 'sentinel'); const hardlinkSource = join(root, 'hardlink-source'); writeFileSync(sentinelPath, 'sentinel-preserved'); writeFileSync(hardlinkSource, 'hardlink-preserved', { mode: 0o600 });",
            "fs.fstatSync = (fd, ...args) => { const stats = originalFstat(fd, ...args); const stageEntry = findStageEntry(); if (!injected && stageEntry !== null && stats.dev === ownerIdentity.dev && stats.ino === ownerIdentity.ino) { injected = true; stageEntryPath = stageEntry; renameSync(stageEntryPath, savedOriginal); if (replacementKind === 'regular') writeFileSync(stageEntryPath, 'regular-replacement', { mode: 0o600 }); else if (replacementKind === 'symlink') symlinkSync(sentinelPath, stageEntryPath); else linkSync(hardlinkSource, stageEntryPath); } return stats; }; syncBuiltinESMExports();",
            "if (phase === 'cleanup') { removal = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(4096, 60_000), null, ownerBytes); quarantine = removal.quarantine; } else { retryFinish = unlinkQuarantineOwnerBackup(quarantine, createCleanupBudget(4096, 60_000)); }",
            "if (quarantine === null) process.exit(73);",
            "const terminalReported = phase === 'cleanup' ? !removal.removed : retryFinish; const replacementSurvives = replacementKind === 'regular' ? readFileSync(stageEntryPath, 'utf8') === 'regular-replacement' : replacementKind === 'symlink' ? lstatSync(stageEntryPath).isSymbolicLink() && readlinkSync(stageEntryPath) === sentinelPath && readFileSync(sentinelPath, 'utf8') === 'sentinel-preserved' : lstatSync(stageEntryPath).ino === lstatSync(hardlinkSource).ino && lstatSync(hardlinkSource).nlink === 2; const originalSurvives = existsSync(savedOriginal) && Buffer.compare(readFileSync(savedOriginal), ownerBytes) === 0; const pendingJournalOutcome = reconcilePrivateRuntimeCleanupJournal();",
            "fs.fstatSync = originalFstat; syncBuiltinESMExports(); unlinkSync(stageEntryPath);",
            "unlinkSync(savedOriginal); const backupRecovered = unlinkQuarantineOwnerBackup(quarantine, createCleanupBudget(4096, 60_000)); const recoveredJournalOutcome = reconcilePrivateRuntimeCleanupJournal(); const resumed = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(4096, 60_000), quarantine, ownerBytes); const recovered = backupRecovered && resumed.removed && resumed.quarantine === null;",
            "const snapshot = { injected, terminalReported, pendingJournalOutcome, replacementSurvives, originalSurvives, backupRecovered, recoveredJournalOutcome, recovered, stageEntryRemains: existsSync(stageEntryPath), parentMissing: !existsSync(quarantine.parent), sentinel: readFileSync(sentinelPath, 'utf8'), hardlinkSourceExists: existsSync(hardlinkSource) };",
            "closePrivateRuntimeQuarantine(quarantine); rmSync(root, { recursive: true, force: true }); process.stdout.write(JSON.stringify(snapshot));",
          ].join("\n");
          try {
            const result = await runProbe(source, {
              ...process.env,
              NODE_ENV: "test",
              SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
              TMPDIR: tmpdir(),
            });
            expect(
              result.status,
              JSON.stringify({ stdout: result.stdout, stderr: result.stderr }),
            ).toBe(0);
            expect(result.stderr).toBe("");
            expect(result.stdout).toBe(
              JSON.stringify({
                injected: true,
                terminalReported: phase === "cleanup",
                pendingJournalOutcome: "conflict",
                replacementSurvives: true,
                originalSurvives: true,
                backupRecovered: true,
                recoveredJournalOutcome: "disposed",
                recovered: true,
                stageEntryRemains: false,
                parentMissing: true,
                sentinel: "sentinel-preserved",
                hardlinkSourceExists: true,
              }),
            );
          } finally {
            rmSync(runtimeRoot, { recursive: true, force: true });
          }
        },
      );
    }
  }

  it.skipIf(!supportedNodeWorkerRuntime)(
    "keeps a journaled owner-backup stage pending when POSIX cannot safely unlink it",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-owner-backup-retirement-"));
      const runtimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const quarantineUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-quarantine.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { existsSync, linkSync, lstatSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        `const { createPrivateRuntimeLease } = await import(${JSON.stringify(runtimeUrl)});`,
        `const { closePrivateRuntimeQuarantine, createCleanupBudget, removePrivateRuntimeDirectory } = await import(${JSON.stringify(cleanupUrl)});`,
        `const { finishPrivateRuntimeQuarantine } = await import(${JSON.stringify(quarantineUrl)});`,
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "writeFileSync(`${lease.directory}/entry`, 'x');",
        "const ownerBytes = readFileSync(`${lease.directory}/.sytui-owner`);",
        "const ownerIdentity = lstatSync(`${lease.directory}/.sytui-owner`); const findStageEntry = () => { const parentName = readdirSync(root).find((name) => name.startsWith('sytui-node-worker-quarantine-')); if (parentName === undefined) return null; const parent = join(root, parentName); const stageName = readdirSync(parent).find((name) => name.startsWith('.sytui-owner-backup-remove-')); return stageName === undefined ? null : join(parent, stageName, 'entry'); };",
        "const originalFstat = fs.fstatSync; let failedBackupRemoval = false; fs.fstatSync = (fd, ...arguments_) => { const stats = originalFstat(fd, ...arguments_); const stageEntry = findStageEntry(); if (!failedBackupRemoval && stageEntry !== null && stats.dev === ownerIdentity.dev && stats.ino === ownerIdentity.ino) { failedBackupRemoval = true; const cause = new Error('forced owner backup retirement interruption'); Object.defineProperty(cause, 'code', { value: 'EIO' }); throw cause; } return stats; }; syncBuiltinESMExports();",
        "const removal = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(4096, 60_000), null, ownerBytes);",
        "fs.fstatSync = originalFstat; syncBuiltinESMExports();",
        "const quarantine = removal.quarantine; if (quarantine === null) process.exit(72);",
        "const backupPath = quarantine.ownerBackup;",
        "const sentinelPath = join(root, 'sentinel'); writeFileSync(sentinelPath, 'preserve');",
        "const stageNames = readdirSync(quarantine.parent).filter((name) => name.startsWith('.sytui-owner-backup-remove-'));",
        "const retirementStagedAfterFailure = failedBackupRemoval && !existsSync(backupPath) && stageNames.length === 1 && readdirSync(join(quarantine.parent, stageNames[0])).includes('entry');",
        "writeFileSync(backupPath, 'foreign', { mode: 0o600 });",
        "const identityRejected = !finishPrivateRuntimeQuarantine(quarantine, createCleanupBudget(4096, 60_000));",
        "const identityPreserved = readFileSync(backupPath, 'utf8') === 'foreign';",
        "unlinkSync(backupPath); symlinkSync(sentinelPath, backupPath);",
        "const symlinkRejected = !finishPrivateRuntimeQuarantine(quarantine, createCleanupBudget(4096, 60_000));",
        "const symlinkPreserved = lstatSync(backupPath).isSymbolicLink() && readFileSync(sentinelPath, 'utf8') === 'preserve';",
        "unlinkSync(backupPath); const aliasPath = join(root, 'owner-backup-alias'); writeFileSync(aliasPath, 'foreign-hardlink', { mode: 0o600 }); linkSync(aliasPath, backupPath);",
        "const linkedRejected = !finishPrivateRuntimeQuarantine(quarantine, createCleanupBudget(4096, 60_000));",
        "const aliasNlink = lstatSync(aliasPath).nlink;",
        "const backupSurvivedAsAlias = existsSync(backupPath) && lstatSync(backupPath).ino === lstatSync(aliasPath).ino;",
        "unlinkSync(backupPath); unlinkSync(aliasPath);",
        "const finished = finishPrivateRuntimeQuarantine(quarantine, createCleanupBudget(4096, 60_000));",
        "const stageRetained = readdirSync(quarantine.parent).filter((name) => name.startsWith('.sytui-owner-backup-remove-')).some((name) => readFileSync(join(quarantine.parent, name, 'entry')).equals(ownerBytes));",
        "const snapshot = { removed: removal.removed, retirementStagedAfterFailure, identityRejected, identityPreserved, symlinkRejected, symlinkPreserved, linkedRejected, aliasNlink, backupSurvivedAsAlias, finished, stageRetained, parentMissing: !existsSync(quarantine.parent), sourceMissing: !existsSync(lease.directory) };",
        "closePrivateRuntimeQuarantine(quarantine);",
        "rmSync(root, { recursive: true, force: true });",
        "process.stdout.write(JSON.stringify(snapshot));",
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
          JSON.stringify({
            removed: false,
            retirementStagedAfterFailure: true,
            identityRejected: true,
            identityPreserved: true,
            symlinkRejected: true,
            symlinkPreserved: true,
            linkedRejected: true,
            aliasNlink: 2,
            backupSurvivedAsAlias: true,
            finished: false,
            stageRetained: true,
            parentMissing: false,
            sourceMissing: true,
          }),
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
  it.skipIf(process.platform !== "darwin")(
    "attests a fresh private macOS temporary root without shared residue",
    async () => {
      const home = mkdtempSync(join(tmpdir(), "sytui-production-home-"));
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-production-scavenge-"));
      const productionTmpRoot = mkdtempSync(join(tmpdir(), "sytui-production-tmp-"));
      const sharedUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-shared.ts", import.meta.url)),
      ).href;
      const privateRuntimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const productionSource = [
        'import { existsSync, lstatSync } from "node:fs";',
        'import { dirname } from "node:path";',
        `const { PRIVATE_RUNTIME_ROOT, isPrivateRuntimeRootAttested } = await import(${JSON.stringify(sharedUrl)});`,
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const beforeRoot = existsSync(PRIVATE_RUNTIME_ROOT);",
        "let scavengeCalls = 0;",
        "const noOpScavenge = () => { scavengeCalls += 1; };",
        "initializePrivateRuntime(noOpScavenge);",
        "const afterRoot = existsSync(PRIVATE_RUNTIME_ROOT);",
        "const target = lstatSync(PRIVATE_RUNTIME_ROOT);",
        "const configuredParent = lstatSync(process.env.TMPDIR ?? '');",
        "const runtimeParent = lstatSync(dirname(PRIVATE_RUNTIME_ROOT));",
        "process.stdout.write(JSON.stringify({ root: PRIVATE_RUNTIME_ROOT, attested: isPrivateRuntimeRootAttested(), beforeRoot, afterRoot, parentIdentity: configuredParent.dev === runtimeParent.dev && configuredParent.ino === runtimeParent.ino, notSharedRoot: !/^\\/private\\/tmp\\/sytui-private-runtime-\\d+$/u.test(PRIVATE_RUNTIME_ROOT), targetRoot: target.uid === process.getuid(), targetDirectory: target.isDirectory(), targetMode: (target.mode & 0o7777) === 0o700, scavengeCalls }));",
      ].join("\n");
      const isolatedSource = [
        'import { chmodSync, existsSync, mkdtempSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        "const orphan = mkdtempSync(join(root, 'sytui-node-worker-2000000000-'));",
        "writeFileSync(join(orphan, '.sytui-owner'), 'sytui-node-worker-owner-v1\\npid=2000000000\\nstart=orphan\\n');",
        "chmodSync(join(orphan, '.sytui-owner'), 0o600);",
        `const { isPrivateRuntimeRootAttested } = await import(${JSON.stringify(sharedUrl)});`,
        `const { initializePrivateRuntime } = await import(${JSON.stringify(privateRuntimeUrl)});`,
        "const attested = isPrivateRuntimeRootAttested();",
        "const before = existsSync(orphan);",
        "initializePrivateRuntime();",
        "process.stdout.write(JSON.stringify({ attested, before, removed: !existsSync(orphan) }));",
      ].join("\n");
      try {
        expect(readdirSync(productionTmpRoot)).toStrictEqual([]);
        const production = await runProbe(productionSource, {
          ...process.env,
          NODE_ENV: "production",
          TMPDIR: productionTmpRoot,
          HOME: home,
          SYTUI_TEST_PRIVATE_RUNTIME_ROOT: "",
        });
        expect(production.status).toBe(0);
        expect(production.stderr).toBe("");
        const root = /^\{"root":"([^"]+)"/u.exec(production.stdout)?.[1];
        expect(root).toMatch(/\/sytui-private-runtime-\d+$/u);
        expect(production.stdout).toBe(
          JSON.stringify({
            root,
            attested: true,
            beforeRoot: false,
            afterRoot: true,
            parentIdentity: true,
            notSharedRoot: true,
            targetRoot: true,
            targetDirectory: true,
            targetMode: true,
            scavengeCalls: 1,
          }),
        );
        const isolated = await runProbe(isolatedSource, {
          ...process.env,
          NODE_ENV: "test",
          SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
          TMPDIR: runtimeRoot,
          NODE_OPTIONS: "",
        });
        expect(isolated.status).toBe(0);
        expect(isolated.stderr).toBe("");
        expect(isolated.stdout).toBe(
          JSON.stringify({ attested: true, before: true, removed: true }),
        );
      } finally {
        rmSync(home, { recursive: true, force: true });
        rmSync(runtimeRoot, { recursive: true, force: true });
        rmSync(productionTmpRoot, { recursive: true, force: true });
      }
    },
  );
});
