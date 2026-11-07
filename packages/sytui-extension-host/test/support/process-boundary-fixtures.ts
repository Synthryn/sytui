import { spawnSync, type spawn } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  realpathSync,
  rmSync,
  type Stats,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll } from "vitest";
import {
  cleanupTestOwnedProbes,
  PROCESS_PROBE_REAP_TIMEOUT_MS,
  PROCESS_PROBE_TIMEOUT_MS,
} from "./process-probe.ts";

interface TestOwnedRootIdentity {
  readonly device: number;
  readonly inode: number;
}

const CLEANUP_SCRIPT = fileURLToPath(
  new URL("../private-runtime-test-cleanup.py", import.meta.url),
);
const TEST_ROOT_OPEN_FLAGS =
  constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | (constants.O_NOFOLLOW ?? 0);
const testOwnedRoots = new Map<string, TestOwnedRootIdentity>();
const temporaryParents = new Set<string>();
afterAll(() => {
  for (const parent of temporaryParents) rmSync(parent, { recursive: true, force: true });
  temporaryParents.clear();
});

export function createCanonicalTemporaryDirectory(prefix: string): string {
  return realpathSync(mkdtempSync(join(tmpdir(), prefix)));
}

export function createPrivateRuntimeTestRoot(prefix: string): string {
  const parent = createCanonicalTemporaryDirectory(prefix);
  temporaryParents.add(parent);
  const root = join(parent, `sytui-private-runtime-${String(process.getuid?.())}`);
  mkdirSync(root, { mode: 0o700 });
  return root;
}

export function createTestOwnedRoot(prefix: string): string {
  const root = createPrivateRuntimeTestRoot(prefix);
  const stats = lstatSync(root);
  testOwnedRoots.set(root, { device: stats.dev, inode: stats.ino });
  return root;
}

export function createTestOwnedProbeEnvironment(prefix: string): {
  readonly runtimeRoot: string;
  readonly probeEnvironment: NodeJS.ProcessEnv;
} {
  const runtimeRoot = createTestOwnedRoot(prefix);
  return {
    runtimeRoot,
    probeEnvironment: {
      ...process.env,
      NODE_ENV: "test",
      SYTUI_TEST_PRIVATE_RUNTIME_ROOT: runtimeRoot,
      TMPDIR: runtimeRoot,
    },
  };
}

function makeTestRootRemovable(root: string): void {
  chmodSync(root, 0o700);
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    makeTestRootRemovable(join(root, entry.name));
  }
}

function cleanupTestOwnedRoots(): void {
  for (const root of testOwnedRoots.keys()) {
    if (existsSync(root)) makeTestRootRemovable(root);
    rmSync(root, { recursive: true, force: true });
    if (existsSync(root)) throw new Error(`test-owned temporary root remains: ${root}`);
    testOwnedRoots.delete(root);
  }
}

export async function cleanupTestOwnedResources(): Promise<void> {
  try {
    await cleanupTestOwnedProbes();
  } finally {
    cleanupTestOwnedRoots();
  }
}

export async function runWithTestOwnedDeadline<T>(
  run: () => Promise<T>,
  label: string,
  timeoutMs: number,
): Promise<T> {
  let timedOut = false;
  let timeout: NodeJS.Timeout | undefined;
  const operation = Promise.resolve().then(run);
  void operation.catch(() => undefined);
  const deadline = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      timedOut = true;
      reject(new Error(`${label} exceeded its ${String(timeoutMs)}ms test-owned deadline`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([operation, deadline]);
  } catch (cause: unknown) {
    if (!timedOut) throw cause;
    try {
      await cleanupTestOwnedProbes();
      await Promise.race([
        operation.then(
          () => undefined,
          () => undefined,
        ),
        new Promise<void>((resolve) => setTimeout(resolve, PROCESS_PROBE_REAP_TIMEOUT_MS)),
      ]);
    } finally {
      cleanupTestOwnedRoots();
    }
    throw cause;
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

export function privateRuntimeProbeSource(runtimeUrl: string): string {
  return [
    `const { initializePrivateRuntime, createPrivateRuntimeLease } = await import(${JSON.stringify(runtimeUrl)});`,
    // Admission errors must escape before lease creation converts them to null.
    "initializePrivateRuntime();",
    "const lease = createPrivateRuntimeLease();",
    "if (lease === null) throw new Error('private runtime probe could not create an attested lease');",
    "process.stdout.write(`${lease.directory}\\n`);",
    "setInterval(() => undefined, 1_000);",
  ].join("\n");
}

export function readProbePath(
  child: ReturnType<typeof spawn>,
  timeoutMessage: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let stdout = "";
    let stderr = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    const finish = (callback: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      callback();
    };
    const timeout = setTimeout(
      () => finish(() => reject(new Error(`${timeoutMessage} timed out`))),
      PROCESS_PROBE_TIMEOUT_MS,
    );
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
      const lineEnd = stdout.indexOf("\n");
      if (lineEnd === -1) return;
      const line = stdout.slice(0, lineEnd).replace(/\r$/u, "");
      finish(() => {
        if (line.length === 0) reject(new Error(`${timeoutMessage} published an empty path`));
        else resolve(line);
      });
    });
    child.once("error", (cause) => finish(() => reject(cause)));
    child.once("close", (status, signal) =>
      finish(() =>
        reject(
          new Error(
            `${timeoutMessage} exited before publishing a complete path (status=${String(status)}, signal=${String(signal)}, stderr=${JSON.stringify(stderr.slice(-4_096))})`,
          ),
        ),
      ),
    );
  });
}

export function requirePrivateRuntimeOwnerPid(directory: string): string {
  const match = /^sytui-node-worker-(\d+)-[A-Za-z0-9]+$/u.exec(basename(directory));
  if (match?.[1] === undefined) throw new Error("private runtime path was invalid");
  return match[1];
}

export function cleanupOversizedOrphan(
  directory: string | null,
  runtimeRoot: string,
  expectedOwnerPid: number | undefined,
  afterRootOpen?: () => void,
): void {
  if (
    directory === null ||
    expectedOwnerPid === undefined ||
    !Number.isSafeInteger(expectedOwnerPid) ||
    expectedOwnerPid < 1
  ) {
    return;
  }
  const ownerPid = String(expectedOwnerPid);
  const name = basename(directory);
  const match = /^sytui-node-worker-(\d+)-[A-Za-z0-9]+$/u.exec(name);
  if (match?.[1] !== ownerPid || !isAbsolute(directory) || directory !== join(runtimeRoot, name)) {
    return;
  }
  const root = openTestOwnedRuntimeRoot(runtimeRoot);
  if (root === null) return;
  try {
    afterRootOpen?.();
    const result = spawnSync(
      "python3",
      [
        CLEANUP_SCRIPT,
        "remove-owned-orphan",
        name,
        ownerPid,
        String(root.device),
        String(root.inode),
      ],
      {
        encoding: "utf8",
        stdio: ["ignore", "ignore", "pipe", root.descriptor],
      },
    );
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) {
      throw new Error(
        `test-owned probe cleanup failed: ${result.stderr.trim() || String(result.status)}`,
      );
    }
  } finally {
    closeSync(root.descriptor);
  }
}

function openTestOwnedRuntimeRoot(
  runtimeRoot: string,
): (TestOwnedRootIdentity & { readonly descriptor: number }) | null {
  const expected = testOwnedRoots.get(runtimeRoot);
  if (
    expected === undefined ||
    typeof constants.O_DIRECTORY !== "number" ||
    typeof constants.O_NOFOLLOW !== "number"
  ) {
    return null;
  }
  let descriptor: number | undefined;
  try {
    const pathStats = lstatSync(runtimeRoot);
    if (
      !sameTestOwnedRoot(pathStats, expected) ||
      pathStats.isSymbolicLink() ||
      realpathSync(runtimeRoot) !== runtimeRoot
    ) {
      return null;
    }
    descriptor = openSync(runtimeRoot, TEST_ROOT_OPEN_FLAGS);
    if (!sameTestOwnedRoot(fstatSync(descriptor), expected)) {
      closeSync(descriptor);
      return null;
    }
    return { ...expected, descriptor };
  } catch {
    if (descriptor !== undefined) closeSync(descriptor);
    return null;
  }
}

function sameTestOwnedRoot(stats: Stats, expected: TestOwnedRootIdentity): boolean {
  return stats.isDirectory() && stats.dev === expected.device && stats.ino === expected.inode;
}
