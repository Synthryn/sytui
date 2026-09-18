import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

import { PRIVATE_RUNTIME_SCAVENGE_MAX_WORK } from "../src/private-runtime-cleanup.ts";

interface ChildResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const nodeMajorVersion = Number.parseInt(process.versions.node, 10);
const supportedRuntime =
  typeof process.versions.bun !== "string" &&
  (process.platform === "darwin" || process.platform === "linux") &&
  nodeMajorVersion >= 22 &&
  nodeMajorVersion < 25;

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

describe("private runtime scavenger progress", () => {
  it.skipIf(!supportedRuntime)(
    "publishes v3 before an EOF removal failure migrates v2",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-cursor-v2-eof-"));
      const scavengeUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge.ts", import.meta.url)),
      ).href;
      const cursorUrl = pathToFileURL(
        fileURLToPath(new URL("../src/private-runtime-scavenge-cursor.ts", import.meta.url)),
      ).href;
      const source = [
        'import fs, { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";',
        'import { syncBuiltinESMExports } from "node:module";',
        'import { join } from "node:path";',
        `const root = ${JSON.stringify(runtimeRoot)};`,
        `const cursorUrl = ${JSON.stringify(cursorUrl)};`,
        `const scavengeUrl = ${JSON.stringify(scavengeUrl)};`,
        "const { partitionForName } = await import(cursorUrl);",
        "let anchorName = null;",
        "for (let index = 0; index < 100_000; index += 1) { const candidate = `sytui-node-worker-2000000000-v2${String(index)}`; if (partitionForName(candidate) === 15) { anchorName = candidate; break; } }",
        "if (anchorName === null) process.exit(71);",
        "const anchor = join(root, anchorName);",
        "mkdirSync(anchor, 0o700);",
        "const stats = lstatSync(anchor);",
        "const cursorPath = join(root, '.sytui-scavenge-cursor');",
        "writeFileSync(cursorPath, `sytui-scavenge-cursor-v2\\nname=${anchorName}\\ndev=${String(stats.dev)}\\nino=${String(stats.ino)}\\n`);",
        "chmodSync(cursorPath, 0o600);",
        "const originalUnlink = fs.unlinkSync;",
        "let blocked = false;",
        "fs.unlinkSync = (path, ...arguments_) => { if (!blocked && path === cursorPath) { blocked = true; const cause = new Error('forced cursor removal failure'); cause.code = 'EIO'; throw cause; } return originalUnlink(path, ...arguments_); };",
        "syncBuiltinESMExports();",
        "const { scavengePrivateRuntimeDirectories } = await import(scavengeUrl);",
        "scavengePrivateRuntimeDirectories(() => {}, () => {});",
        "const cursor = existsSync(cursorPath) ? readFileSync(cursorPath, 'utf8') : null;",
        "process.stdout.write(JSON.stringify({ blocked, header: cursor?.split('\\n', 1)[0] ?? null }));",
      ].join("\n");
      try {
        const result = await runProbe(source, testEnvironment(runtimeRoot));
        expect(result.status).toBe(0);
        expect(result.stderr).toBe("");
        expect(result.stdout).toBe(
          JSON.stringify({ blocked: true, header: "sytui-scavenge-cursor-v3" }),
        );
      } finally {
        rmSync(runtimeRoot, { recursive: true, force: true });
      }
    },
  );

  it.skipIf(!supportedRuntime)(
    "bounds cross-partition priority work before scanning the active partition",
    async () => {
      const runtimeRoot = mkdtempSync(join(tmpdir(), "sytui-priority-scavenger-"));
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
        "scavengePrivateRuntimeDirectories((directory) => { if (directory.endsWith(activeName)) runtimeCalls += 1; }, () => { priorityCalls += 1; });",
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
});
