import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { supportsCanonicalNodeVersion } from "../../../scripts/release-package-contract.mjs";

import { PRIVATE_RUNTIME_SCAVENGE_MAX_WORK } from "../src/private-runtime-cleanup.ts";
import { resolvePreservedOwnerBackupStages } from "./support/scavenger-probes.ts";
import {
  PRIVATE_RUNTIME_CURSOR_PARTITIONS,
  partitionForName,
} from "../src/private-runtime-scavenge-cursor.ts";
import {
  createCanonicalTemporaryDirectory,
  createPrivateRuntimeTestRoot,
} from "./support/process-boundary-fixtures.ts";
import { COLD_START_TEST_TIMEOUT_MS } from "./support/process-probe.ts";
import { privateRuntimeTestEnvironment } from "./support/private-runtime-environment.ts";

interface ChildResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const supportedRuntime =
  typeof process.versions.bun !== "string" &&
  (process.platform === "darwin" || process.platform === "linux") &&
  supportsCanonicalNodeVersion(process.versions.node);

// Progress assertions exhaust work, not wall time; the child still has its 30s watchdog.
const SCAVENGE_BUDGET_SOURCE = [
  "const { createCleanupBudget, PRIVATE_RUNTIME_SCAVENGE_MAX_WORK } = await import(new URL('./private-runtime-cleanup.ts', scavengeUrl));",
  "const scanBudget = () => createCleanupBudget(PRIVATE_RUNTIME_SCAVENGE_MAX_WORK, 60_000);",
].join("\n");

function runProbe(source: string, environment: NodeJS.ProcessEnv): Promise<ChildResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "--input-type=module", "-e", source],
      {
        cwd: fileURLToPath(new URL("../../..", import.meta.url)),
        env: { ...privateRuntimeTestEnvironment(environment), NODE_OPTIONS: "" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("private runtime scavenger probe timed out"));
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

function testEnvironment(runtimeRoot: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    NODE_ENV: "test",
    SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
    TMPDIR: runtimeRoot,
  };
}

// Each probe child keeps its own 30s deadline; the test must outlive it plus reaping.
describe("private runtime scavenger progress", { timeout: COLD_START_TEST_TIMEOUT_MS }, () => {
  it("keeps the 64-way partition mapping deterministic", () => {
    expect(PRIVATE_RUNTIME_CURSOR_PARTITIONS).toBe(64);
    expect(partitionForName("sytui-node-worker-2000000000-v20")).toBe(
      PRIVATE_RUNTIME_CURSOR_PARTITIONS - 1,
    );
    expect(partitionForName("sytui-node-worker-quarantine-2000000000-dead-token0")).toBe(62);
  });

  it.skipIf(!supportedRuntime)(
    "retries a partition-63 survivor instead of retaining a skipped anchor",
    async () => {
      const runtimeRoot = createPrivateRuntimeTestRoot("sytui-partition-63-retry-");
      const scavengeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge.ts", import.meta.url)),
      ).href;
      const cursorUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge-cursor.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        `const scavengeUrl = ${JSON.stringify(scavengeUrl)};`,
        SCAVENGE_BUDGET_SOURCE,
        `const cursorUrl = ${JSON.stringify(cursorUrl)};`,
        "const { partitionForName } = await import(cursorUrl);",
        "let candidate = null; for (let index = 0; index < 100_000; index += 1) { const name = `sytui-node-worker-2000000000-tail${String(index)}`; if (partitionForName(name) === 63) { candidate = name; break; } }",
        "if (candidate === null) process.exit(71);",
        "const candidatePath = join(root, candidate); mkdirSync(candidatePath, 0o700);",
        "const stats = lstatSync(candidatePath); const cursorPath = join(root, '..', '.sytui', '.sytui-scavenge-cursor'); writeFileSync(cursorPath, `sytui-scavenge-cursor-v3\\npartition=63\\nstart\\n`); chmodSync(cursorPath, 0o600);",
        "let remove = false; const { scavengePrivateRuntimeDirectories } = await import(scavengeUrl); const run = () => scavengePrivateRuntimeDirectories((directory) => { if (remove && directory.endsWith(candidate)) rmSync(directory, { recursive: true, force: true }); }, () => {}, undefined, scanBudget()); run();",
        "const firstCursor = readFileSync(join(root, '..', '.sytui', '.sytui-scavenge-cursor'), 'utf8'); remove = true; run();",
        "process.stdout.write(JSON.stringify({ candidate, stats: stats.ino > 0, firstRetry: firstCursor.includes('restarts=1'), removed: !existsSync(candidatePath), cursor: existsSync(join(root, '..', '.sytui', '.sytui-scavenge-cursor')) }));",
      ].join("\n");
      try {
        const result = await runProbe(source, testEnvironment(runtimeRoot));
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toMatch(
          /^\{"candidate":"[A-Za-z0-9._-]+","stats":true,"firstRetry":true,"removed":true,"cursor":false\}$/u,
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!supportedRuntime)(
    "publishes v3 before an EOF removal failure migrates v2",
    async () => {
      const runtimeRoot = createPrivateRuntimeTestRoot("sytui-cursor-v2-eof-");
      const scavengeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        `const scavengeUrl = ${JSON.stringify(scavengeUrl)};`,
        SCAVENGE_BUDGET_SOURCE,
        `const anchorName = ${JSON.stringify("sytui-node-worker-2000000000-v20")};`,
        "const anchor = join(root, anchorName);",
        "mkdirSync(anchor, 0o700);",
        "const stats = lstatSync(anchor);",
        "const cursorPath = join(realpathSync(root), '..', '.sytui', '.sytui-scavenge-cursor');",
        "writeFileSync(cursorPath, `sytui-scavenge-cursor-v2\\nname=${anchorName}\\ndev=${String(stats.dev)}\\nino=${String(stats.ino)}\\n`);",
        "rmSync(anchor, { recursive: true, force: true });",
        "chmodSync(cursorPath, 0o600);",
        // Model a loaded native retirement crossing the production deadline after moving v2.
        "let now = 1n; let clockAdvanced = false; process.hrtime.bigint = () => now;",
        "const originalFstat = fs.fstatSync;",
        "fs.fstatSync = (...arguments_) => { const stats = originalFstat(...arguments_); if (!clockAdvanced && !existsSync(cursorPath)) { clockAdvanced = true; now += 3_000_000_000n; } return stats; };",
        "const originalUnlink = fs.unlinkSync;",
        "let blocked = false;",
        "fs.unlinkSync = (path, ...arguments_) => { if (!blocked && (path === cursorPath || (typeof path === 'string' && path.startsWith('/proc/self/fd/') && realpathSync(path) === cursorPath))) { blocked = true; const cause = new Error('forced cursor removal failure'); cause.code = 'EIO'; throw cause; } return originalUnlink(path, ...arguments_); };",
        "syncBuiltinESMExports();",
        "const { scavengePrivateRuntimeDirectories } = await import(scavengeUrl);",
        "scavengePrivateRuntimeDirectories(() => {}, () => {}, undefined, scanBudget());",
        "const cursor = existsSync(cursorPath) ? readFileSync(cursorPath, 'utf8') : null;",
        "process.stdout.write(JSON.stringify({ blocked, header: cursor?.split('\\n', 1)[0] ?? null, clockAdvanced }));",
      ].join("\n");
      try {
        const result = await runProbe(source, testEnvironment(runtimeRoot));
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({
            blocked: true,
            header: "sytui-scavenge-cursor-v3",
            clockAdvanced: true,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!supportedRuntime)(
    "bounds cross-partition priority work before scanning the active partition",
    async () => {
      const runtimeRoot = createPrivateRuntimeTestRoot("sytui-priority-scavenger-");
      const scavengeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge.ts", import.meta.url)),
      ).href;
      const cursorUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge-cursor.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { lstatSync, mkdirSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        `const cursorUrl = ${JSON.stringify(cursorUrl)};`,
        `const scavengeUrl = ${JSON.stringify(scavengeUrl)};`,
        SCAVENGE_BUDGET_SOURCE,
        "const originalOpendir = fs.opendirSync;",
        "fs.opendirSync = (path, ...arguments_) => { const directory = originalOpendir(path, ...arguments_); const entries = []; for (;;) { const entry = directory.readSync(); if (entry === null) break; entries.push(entry); } directory.closeSync(); entries.sort((left, right) => Number(right.name.startsWith('sytui-node-worker-quarantine-')) - Number(left.name.startsWith('sytui-node-worker-quarantine-'))); let index = 0; return { readSync: () => entries[index++] ?? null, closeSync: () => {} }; };",
        "syncBuiltinESMExports();",
        "const { partitionForName } = await import(cursorUrl);",
        "let activeName = null;",
        "for (let index = 0; index < 100_000; index += 1) { const candidate = `sytui-node-worker-2000000000-active${String(index)}`; if (partitionForName(candidate) === 0) { activeName = candidate; break; } }",
        "if (activeName === null) process.exit(71);",
        `let priorityCount = 0; for (let index = 0; priorityCount < ${String(PRIVATE_RUNTIME_SCAVENGE_MAX_WORK + 128)}; index += 1) { const candidate = 'sytui-node-worker-quarantine-2000000000-dead-token' + String(index); if (partitionForName(candidate) !== 0) { mkdirSync(join(root, candidate), 0o700); priorityCount += 1; } }`,
        "mkdirSync(join(root, activeName), 0o700);",
        "let priorityCalls = 0; let runtimeCalls = 0;",
        "const { scavengePrivateRuntimeDirectories } = await import(scavengeUrl);",
        "scavengePrivateRuntimeDirectories((directory) => { if (directory.endsWith(activeName)) runtimeCalls += 1; }, () => { priorityCalls += 1; }, undefined, scanBudget());",
        "process.stdout.write(JSON.stringify({ priorityCalls, runtimeCalls, active: lstatSync(join(root, activeName)).isDirectory() }));",
      ].join("\n");
      try {
        const result = await runProbe(source, testEnvironment(runtimeRoot));
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({ priorityCalls: 64, runtimeCalls: 1, active: true }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!supportedRuntime)(
    "keeps active partition progress when a priority retry consumes its budget",
    async () => {
      const runtimeRoot = createPrivateRuntimeTestRoot("sytui-priority-budget-");
      const scavengeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge.ts", import.meta.url)),
      ).href;
      const cursorUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge-cursor.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        `const cursorUrl = ${JSON.stringify(cursorUrl)};`,
        `const scavengeUrl = ${JSON.stringify(scavengeUrl)};`,
        SCAVENGE_BUDGET_SOURCE,
        "const { partitionForName } = await import(cursorUrl);",
        "let activeName = null; for (let index = 0; index < 100_000; index += 1) { const candidate = `sytui-node-worker-2000000000-active${String(index)}`; if (partitionForName(candidate) === 0) { activeName = candidate; break; } }",
        "let priorityName = null; for (let index = 0; index < 100_000; index += 1) { const candidate = `sytui-node-worker-quarantine-2000000000-priority-token${String(index)}`; if (partitionForName(candidate) !== 0) { priorityName = candidate; break; } }",
        "if (activeName === null || priorityName === null) process.exit(71);",
        "mkdirSync(join(root, activeName), 0o700); mkdirSync(join(root, priorityName), 0o700);",
        "const originalOpendir = fs.opendirSync; fs.opendirSync = (path, ...arguments_) => { const directory = originalOpendir(path, ...arguments_); const entries = []; for (;;) { const entry = directory.readSync(); if (entry === null) break; entries.push(entry); } directory.closeSync(); entries.sort((left, right) => Number(right.name === priorityName) - Number(left.name === priorityName)); let index = 0; return { readSync: () => entries[index++] ?? null, closeSync: () => {} }; };",
        "syncBuiltinESMExports();",
        `const { scavengePrivateRuntimeDirectories } = await import(scavengeUrl);`,
        "scavengePrivateRuntimeDirectories((directory) => { if (directory.endsWith(activeName)) rmSync(directory, { recursive: true, force: true }); }, (_directory, _pid, budget) => { while (budget.work < budget.maxWork) budget.work += 1; }, undefined, scanBudget());",
        "process.stdout.write(JSON.stringify({ active: existsSync(join(root, activeName)), priority: existsSync(join(root, priorityName)), activeIdentity: existsSync(join(root, activeName)) ? lstatSync(join(root, activeName)).isDirectory() : false }));",
      ].join("\n");
      try {
        const result = await runProbe(source, testEnvironment(runtimeRoot));
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({ active: false, priority: true, activeIdentity: false }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!supportedRuntime)(
    "continues a root-specific legacy scan past more than 64 noise entries",
    async () => {
      const runtimeRoot = createPrivateRuntimeTestRoot("sytui-legacy-noise-root-");
      const home = createCanonicalTemporaryDirectory("sytui-legacy-noise-home-");
      const scavengeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge.ts", import.meta.url)),
      ).href;
      const cursorUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge-cursor.ts", import.meta.url)),
      ).href;
      const source = [
        'import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        `const scavengeUrl = ${JSON.stringify(scavengeUrl)};`,
        SCAVENGE_BUDGET_SOURCE,
        `const cursorUrl = ${JSON.stringify(cursorUrl)};`,
        "const { partitionForName } = await import(cursorUrl);",
        "const currentRoot = join(root, `sytui-private-runtime-${String(process.getuid())}`); mkdirSync(currentRoot, 0o700);",
        "for (let index = 0; index < 80; index += 1) writeFileSync(join(root, `noise-${String(index)}`), 'x');",
        "let candidate = null; for (let index = 0; index < 100_000; index += 1) { const name = `sytui-node-worker-2000000000-legacy${String(index)}`; if (partitionForName(name) === 0) { candidate = name; break; } }",
        "if (candidate === null) process.exit(71);",
        "mkdirSync(join(root, candidate), 0o700);",
        "let remove = false; const { scavengePrivateRuntimeDirectories } = await import(scavengeUrl); const run = () => scavengePrivateRuntimeDirectories((directory) => { if (remove && directory.endsWith(candidate)) rmSync(directory, { recursive: true, force: true }); }, () => {}, undefined, scanBudget()); run(); remove = true; run();",
        "process.stdout.write(JSON.stringify({ removed: !existsSync(join(root, candidate)), currentRoot: existsSync(currentRoot) }));",
      ].join("\n");
      const environment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "production",
        HOME: home,
        TMPDIR: runtimeRoot,
      };
      delete environment.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;
      try {
        const result = await runProbe(source, environment);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(JSON.stringify({ removed: true, currentRoot: true }));
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!supportedRuntime)(
    "recovers cursor retirement stages from the distinct cursor directory",
    async () => {
      const runtimeRoot = createPrivateRuntimeTestRoot("sytui-cursor-runtime-root-");
      const home = createCanonicalTemporaryDirectory("sytui-cursor-home-");
      const scavengeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge.ts", import.meta.url)),
      ).href;
      const source = [
        'import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        `const home = ${JSON.stringify(home)};`,
        `const scavengeUrl = ${JSON.stringify(scavengeUrl)};`,
        SCAVENGE_BUDGET_SOURCE,
        "const cursorRoot = join(home, '.sytui');",
        "mkdirSync(cursorRoot, 0o700);",
        "const stage = mkdtempSync(join(cursorRoot, `.sytui-scavenge-cursor-retired-${String(process.pid)}-`));",
        "const stagedCursor = join(stage, '.sytui-scavenge-cursor');",
        "writeFileSync(stagedCursor, 'sytui-scavenge-cursor-v3\\npartition=0\\nstart\\n');",
        "chmodSync(stagedCursor, 0o600);",
        "const { scavengePrivateRuntimeDirectories } = await import(scavengeUrl);",
        "scavengePrivateRuntimeDirectories(() => {}, () => {}, undefined, scanBudget());",
        "const cursorPath = join(cursorRoot, '.sytui-scavenge-cursor');",
        "const cursor = existsSync(cursorPath) ? readFileSync(cursorPath, 'utf8').split('\\n', 1)[0] : null;",
        "process.stdout.write(JSON.stringify({ distinct: cursorRoot !== root, stage: existsSync(stage), cursor, runtimeEntries: readdirSync(root).filter((name) => name.startsWith('sytui-node-worker')).length }));",
      ].join("\n");
      const environment: NodeJS.ProcessEnv = {
        ...process.env,
        NODE_ENV: "production",
        HOME: home,
        TMPDIR: runtimeRoot,
      };
      delete environment.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;
      try {
        const result = await runProbe(source, environment);
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({
            distinct: true,
            stage: false,
            cursor: "sytui-scavenge-cursor-v3",
            runtimeEntries: 0,
          }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!supportedRuntime)("recovers an empty cursor retirement stage", async () => {
    const runtimeRoot = createPrivateRuntimeTestRoot("sytui-empty-cursor-runtime-root-");
    const home = createCanonicalTemporaryDirectory("sytui-empty-cursor-home-");
    const scavengeUrl = pathToFileURL(
      fileURLToPath(new URL("../src/private-runtime-scavenge.ts", import.meta.url)),
    ).href;
    const source = [
      'import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      `const root = ${JSON.stringify(runtimeRoot)};`,
      `const home = ${JSON.stringify(home)};`,
      `const scavengeUrl = ${JSON.stringify(scavengeUrl)};`,
      SCAVENGE_BUDGET_SOURCE,
      "const cursorRoot = join(home, '.sytui');",
      "mkdirSync(cursorRoot, 0o700);",
      "const stage = mkdtempSync(join(cursorRoot, `.sytui-scavenge-cursor-retired-${String(process.pid)}-`));",
      "const { scavengePrivateRuntimeDirectories } = await import(scavengeUrl);",
      "scavengePrivateRuntimeDirectories(() => {}, () => {}, undefined, scanBudget());",
      "const cursorPath = join(cursorRoot, '.sytui-scavenge-cursor');",
      "const cursor = existsSync(cursorPath) ? readFileSync(cursorPath, 'utf8').split('\\n', 1)[0] : null;",
      "process.stdout.write(JSON.stringify({ stage: existsSync(stage), cursor }));",
    ].join("\n");
    const environment: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: "production",
      HOME: home,
      TMPDIR: runtimeRoot,
    };
    delete environment.SYTUI_TEST_PRIVATE_RUNTIME_ROOT;
    try {
      const result = await runProbe(source, environment);
      expect(result.status).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(
        JSON.stringify({ stage: false, cursor: "sytui-scavenge-cursor-v3" }),
      );
    } finally {
      rmSync(runtimeRoot, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  it.skipIf(!supportedRuntime)(
    "preserves quarantine authority across a forced resumed failure and retry",
    async () => {
      const runtimeRoot = createPrivateRuntimeTestRoot("sytui-quarantine-retry-");
      const runtimeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime.ts", import.meta.url)),
      ).href;
      const cleanupUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup.ts", import.meta.url)),
      ).href;
      const cleanupJournalUrl = pathToFileURL(
        fileURLToPath(
          new URL("../../sytui-host-node/src/native-cleanup-journal-private.ts", import.meta.url),
        ),
      ).href;
      const cleanupProgressUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-cleanup-journal.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { existsSync, readFileSync, writeFileSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        `const runtimeUrl = ${JSON.stringify(runtimeUrl)};`,
        `const cleanupUrl = ${JSON.stringify(cleanupUrl)};`,
        `const cleanupJournalUrl = ${JSON.stringify(cleanupJournalUrl)};`,
        `const cleanupProgressUrl = ${JSON.stringify(cleanupProgressUrl)};`,
        "const originalFsync = fs.fsyncSync;",
        "let allowFailure = false; let forced = false;",
        "fs.fsyncSync = (descriptor) => { if (allowFailure) { forced = true; const cause = new Error('forced resumed cleanup failure'); cause.code = 'EIO'; throw cause; } return originalFsync(descriptor); };",
        "syncBuiltinESMExports();",
        "const { createPrivateRuntimeLease, initializePrivateRuntime } = await import(runtimeUrl);",
        "const { closePrivateRuntimeQuarantine, createCleanupBudget, reclaimPrivateRuntimeQuarantine, removePrivateRuntimeDirectory } = await import(cleanupUrl);",
        "const { reconcilePrivateRuntimeCleanupJournal } = await import(cleanupProgressUrl);",
        "const lease = createPrivateRuntimeLease();",
        "if (lease === null) process.exit(71);",
        "writeFileSync(`${lease.directory}/entry`, 'x');",
        "const ownerBytes = readFileSync(`${lease.directory}/.sytui-owner`);",
        "const first = removePrivateRuntimeDirectory(lease.directory, lease, lease.lockDescriptor, createCleanupBudget(20, 60_000), null, ownerBytes);",
        "if (first.quarantine === null || !first.quarantine.payloadMoved) process.exit(72);",
        "const owner = { directoryDevice: first.quarantine.parentOwnership.directoryDevice, directoryInode: first.quarantine.parentOwnership.directoryInode, lockDevice: first.quarantine.parentOwnership.lockDevice, lockInode: first.quarantine.parentOwnership.lockInode };",
        "const quarantinePath = first.quarantine.parent;",
        "closePrivateRuntimeQuarantine(first.quarantine);",
        "allowFailure = true;",
        "const failed = reclaimPrivateRuntimeQuarantine(quarantinePath, owner, ownerBytes, createCleanupBudget(4096, 60_000));",
        "const retainedAuthority = failed.quarantine !== null && failed.quarantine.parentDirectoryDescriptor !== null && failed.quarantine.parentLockDescriptor !== null;",
        "if (failed.quarantine !== null) closePrivateRuntimeQuarantine(failed.quarantine);",
        "const authority = retainedAuthority && failed.quarantine?.parentDirectoryDescriptor === null && failed.quarantine.parentLockDescriptor === null;",
        "allowFailure = false;",
        "const afterFailure = reconcilePrivateRuntimeCleanupJournal();",
        "const retried = reclaimPrivateRuntimeQuarantine(quarantinePath, owner, ownerBytes, createCleanupBudget(4096, 60_000));",
        "const retriedRemoved = retried.removed; const retriedQuarantine = retried.quarantine !== null; const parent = existsSync(quarantinePath);",
        "if (retried.quarantine !== null) closePrivateRuntimeQuarantine(retried.quarantine);",
        "const retryJournalOutcome = reconcilePrivateRuntimeCleanupJournal();",
        "initializePrivateRuntime();",
        "const result = { firstMoved: first.quarantine.payloadMoved, forced, failedRemoved: failed.removed, failedQuarantine: failed.quarantine !== null, authority, afterFailure, retriedRemoved, retriedQuarantine, retryJournalOutcome, startupAccepted: true, attempts: 1, parent };",
        "process.stdout.write(JSON.stringify(result));",
      ].join("\n");
      try {
        const result = await runProbe(source, testEnvironment(runtimeRoot));
        expect(result.status, result.stderr).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({
            firstMoved: true,
            forced: true,
            failedRemoved: false,
            failedQuarantine: true,
            authority: true,
            afterFailure: "disposed",
            retriedRemoved: false,
            retriedQuarantine: true,
            retryJournalOutcome: "preserved",
            startupAccepted: true,
            attempts: 1,
            parent: true,
          }),
        );
        const resolution = await resolvePreservedOwnerBackupStages(
          runtimeRoot,
          runtimeUrl,
          cleanupJournalUrl,
          testEnvironment(runtimeRoot),
        );
        expect(resolution).toEqual({ resolved: 1, remaining: 0 });
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );
});
