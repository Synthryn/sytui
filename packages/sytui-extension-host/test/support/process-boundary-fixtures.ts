import type { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import {
  cleanupTestOwnedProbes,
  PROCESS_PROBE_REAP_TIMEOUT_MS,
  PROCESS_PROBE_TIMEOUT_MS,
} from "./process-probe.ts";

const testOwnedRoots = new Set<string>();

export function createTestOwnedRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  testOwnedRoots.add(root);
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
  for (const root of testOwnedRoots) {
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

export function readProbePath(
  child: ReturnType<typeof spawn>,
  timeoutMessage: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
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
    child.stdout?.once("data", (chunk: string) => finish(() => resolve(chunk.trim())));
    child.once("error", (cause) => finish(() => reject(cause)));
    child.once("close", (status, signal) =>
      finish(() =>
        reject(
          new Error(
            `${timeoutMessage} exited before publishing a path (status=${String(status)}, signal=${String(signal)}, stderr=${JSON.stringify(stderr.slice(-4_096))})`,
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

export function cleanupOversizedOrphan(directory: string | null, runtimeRoot: string): void {
  if (directory === null) return;
  rmSync(directory, { recursive: true, force: true });
  const ownerPid = requirePrivateRuntimeOwnerPid(directory);
  for (const name of readdirSync(runtimeRoot)) {
    if (name.startsWith(`sytui-node-worker-quarantine-${ownerPid}-`))
      rmSync(join(runtimeRoot, name), { recursive: true, force: true });
  }
}
