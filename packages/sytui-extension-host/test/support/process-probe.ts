import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { privateRuntimeTestEnvironment } from "./private-runtime-environment.ts";

export const PROCESS_PROBE_TIMEOUT_MS = 30_000;
export const PROCESS_PROBE_REAP_TIMEOUT_MS = 5_000;
const TEST_OWNED_PROBES = new Set<ReturnType<typeof spawn>>();
const CLOSED_PROBES = new WeakSet<ReturnType<typeof spawn>>();
// Child deadline, bounded reaping, and time to clean temporary roots.
export const COLD_START_TEST_TIMEOUT_MS =
  PROCESS_PROBE_TIMEOUT_MS + PROCESS_PROBE_REAP_TIMEOUT_MS + 10_000;
const COLD_START_READY_MARKER = "SYTUI_COLD_START_READY";

export interface ChildResult {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly pid: number | null;
  readonly durationMs: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface RunningWorkerProbe {
  readonly child: ReturnType<typeof spawn>;
  readonly ready: Promise<void>;
  readonly result: Promise<ChildResult>;
  release(): void;
}

export function runConcurrentWorkerProbe(
  source: string,
  environment: NodeJS.ProcessEnv = process.env,
): Promise<ChildResult> {
  return startConcurrentWorkerProbe(source, environment).result;
}

export async function runConcurrentWorkerProbes(
  source: string,
  environment: NodeJS.ProcessEnv,
  count: number,
): Promise<readonly ChildResult[]> {
  const probes = Array.from({ length: count }, () =>
    startConcurrentWorkerProbe(source, environment, true),
  );
  const results = Promise.all(probes.map((probe) => probe.result));
  void results.catch(() => undefined);
  try {
    await Promise.all(probes.map((probe) => probe.ready));
    for (const probe of probes) probe.release();
    return await results;
  } catch (cause: unknown) {
    await Promise.all(probes.map((probe) => terminateProbe(probe.child)));
    throw cause;
  }
}

function startConcurrentWorkerProbe(
  source: string,
  environment: NodeJS.ProcessEnv,
  waitForRelease = false,
): RunningWorkerProbe {
  const startedAt = performance.now();
  const childSource = waitForRelease
    ? [
        `process.stdout.write(${JSON.stringify(`${COLD_START_READY_MARKER}\n`)});`,
        "await new Promise((resolve) => process.stdin.once('data', () => resolve()));",
        source,
      ].join("\n")
    : source;
  const child = registerTestOwnedProbe(
    spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", childSource], {
      cwd: fileURLToPath(new URL("../../../..", import.meta.url)),
      env: { ...privateRuntimeTestEnvironment(environment), NODE_OPTIONS: "" },
      stdio: [waitForRelease ? "pipe" : "ignore", "pipe", "pipe"],
    }),
  );
  let stdout = "";
  let stderr = "";
  let readinessBuffer = "";
  let readinessSettled = false;
  let childError: Error | null = null;
  let timedOut = false;

  let resolveReady: (() => void) | undefined;
  let rejectReady: ((cause: Error) => void) | undefined;
  const ready = waitForRelease
    ? new Promise<void>((resolve, reject) => {
        resolveReady = resolve;
        rejectReady = reject;
      })
    : Promise.resolve();

  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    if (!waitForRelease || readinessSettled) {
      stdout += chunk;
      return;
    }
    readinessBuffer += chunk;
    const lineEnd = readinessBuffer.indexOf("\n");
    if (lineEnd === -1) return;
    const marker = readinessBuffer.slice(0, lineEnd);
    const remainder = readinessBuffer.slice(lineEnd + 1);
    readinessSettled = true;
    if (marker !== COLD_START_READY_MARKER) {
      stdout = readinessBuffer;
      rejectReady?.(
        new Error(`concurrent worker probe published invalid readiness: ${JSON.stringify(marker)}`),
      );
      return;
    }
    stdout += remainder;
    resolveReady?.();
  });
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk;
  });

  const result = new Promise<ChildResult>((resolve, reject) => {
    let reapTimeout: NodeJS.Timeout | undefined;
    const requestKill = (): void => {
      child.kill("SIGKILL");
      reapTimeout ??= setTimeout(() => {
        reject(
          new Error(
            `concurrent worker probe was not reaped within ${PROCESS_PROBE_REAP_TIMEOUT_MS}ms (pid=${String(child.pid ?? "unknown")})`,
          ),
        );
      }, PROCESS_PROBE_REAP_TIMEOUT_MS);
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      requestKill();
    }, PROCESS_PROBE_TIMEOUT_MS);
    child.once("error", (cause) => {
      childError = cause;
      requestKill();
    });
    child.once("close", (status, signal) => {
      clearTimeout(timeout);
      if (reapTimeout !== undefined) clearTimeout(reapTimeout);
      const childResult: ChildResult = {
        status,
        signal,
        pid: child.pid ?? null,
        durationMs: performance.now() - startedAt,
        stdout,
        stderr,
      };
      if (waitForRelease && !readinessSettled) {
        readinessSettled = true;
        rejectReady?.(
          new Error(
            `concurrent worker probe exited before readiness: ${describeChildResult(childResult)}`,
          ),
        );
      }
      if (timedOut) {
        reject(
          new Error(
            `concurrent worker probe timed out after ${PROCESS_PROBE_TIMEOUT_MS}ms: ${describeChildResult(childResult)}`,
          ),
        );
      } else if (childError !== null) {
        reject(
          new Error(
            `concurrent worker probe failed to start: ${describeChildResult(childResult)}`,
            { cause: childError },
          ),
        );
      } else {
        resolve(childResult);
      }
    });
  });

  let released = false;
  return {
    child,
    ready,
    result,
    release() {
      if (released) return;
      released = true;
      child.stdin?.end("go\n");
    },
  };
}

export function describeChildResult(result: ChildResult): string {
  return [
    `pid=${String(result.pid)}`,
    `status=${String(result.status)}`,
    `signal=${String(result.signal)}`,
    `duration=${Math.round(result.durationMs)}ms`,
    `stdout=${JSON.stringify(result.stdout.slice(-4_096))}`,
    `stderr=${JSON.stringify(result.stderr.slice(-4_096))}`,
  ].join(" ");
}

export function registerTestOwnedProbe<T extends ReturnType<typeof spawn>>(child: T): T {
  TEST_OWNED_PROBES.add(child);
  child.once("close", () => {
    CLOSED_PROBES.add(child);
    TEST_OWNED_PROBES.delete(child);
  });
  return child;
}

export async function cleanupTestOwnedProbes(): Promise<void> {
  await Promise.all([...TEST_OWNED_PROBES].map((child) => terminateProbe(child)));
}

export async function terminateProbe(child: ReturnType<typeof spawn>): Promise<void> {
  if (CLOSED_PROBES.has(child) || child.exitCode !== null || child.signalCode !== null) return;
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await new Promise<void>((resolve, reject) => {
    if (CLOSED_PROBES.has(child)) {
      resolve();
      return;
    }
    const timeout = setTimeout(() => {
      child.off("close", onClose);
      reject(
        new Error(
          `test probe was not reaped within ${PROCESS_PROBE_REAP_TIMEOUT_MS}ms (pid=${String(child.pid ?? "unknown")})`,
        ),
      );
    }, PROCESS_PROBE_REAP_TIMEOUT_MS);
    const onClose = (): void => {
      clearTimeout(timeout);
      resolve();
    };
    child.once("close", onClose);
  });
}
