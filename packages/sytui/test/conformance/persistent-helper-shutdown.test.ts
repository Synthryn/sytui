import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

import { describe, expect, it } from "vitest";

import {
  createPersistentWorkerTransportForTests,
  PERSISTENT_HELPER_WORKER_SOURCE,
  syncResponse,
} from "./support/persistent-worker.ts";

// Mirrors SIGNAL_SETTLE_NS in support/persistent-worker.ts.
const SIGNAL_SETTLE_MS = 50;

interface WorkerResponse {
  readonly error?: unknown;
  readonly ok: boolean;
  readonly requestId: string;
  readonly result?: unknown;
}

interface HelperHarness {
  readonly directory: string;
  readonly worker: Worker;
  readonly control: Int32Array;
  readonly bytes: Uint8Array;
  receive(expectedRequestId: string, timeoutMs?: number): WorkerResponse;
  receiveAny(expectedRequestIds: readonly string[], timeoutMs?: number): WorkerResponse;
  stop(requestId: string, mode: "shutdown" | "terminate", timeoutMs?: number): WorkerResponse;
  close(): void;
}

function parseResponse(value: unknown): WorkerResponse {
  if (!isWorkerResponse(value)) throw new Error("invalid helper response");
  return value;
}

function errorMessage(value: unknown): string {
  if (!isRecord(value)) return "";
  if (!("message" in value) || typeof value.message !== "string") return "";
  return value.message;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isWorkerResponse(value: unknown): value is WorkerResponse {
  return isRecord(value) && typeof value.requestId === "string" && typeof value.ok === "boolean";
}

function helperHarness(body: string, closeTimeoutMs = 150, signalSettleMs?: number): HelperHarness {
  const directory = mkdtempSync(join(tmpdir(), "sytui-native-helper-"));
  const artifact = join(directory, "helper");
  writeFileSync(
    artifact,
    `#!/usr/bin/env node\nconst { writeFileSync } = require("node:fs");\nwriteFileSync("helper.pid", String(process.pid));\nprocess.stdout.write(JSON.stringify({ kind: "ready" }) + "\\n");\n${body}\nwriteFileSync("handlers.ready", "1");\n`,
    "utf8",
  );
  chmodSync(artifact, 0o755);
  const sharedBuffer = new SharedArrayBuffer(8 + 1024 * 1024);
  const control = new Int32Array(sharedBuffer, 0, 2);
  const bytes = new Uint8Array(sharedBuffer, 8);
  const worker = new Worker(PERSISTENT_HELPER_WORKER_SOURCE, {
    eval: true,
    workerData: { artifact, closeTimeoutMs, cwd: directory, sharedBuffer, signalSettleMs },
  });
  worker.on("error", () => undefined);
  const send = (message: Readonly<Record<string, unknown>>): void => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node Worker uses a transfer list, not a browser origin.
    worker.postMessage(message, []);
  };
  const receive = (expectedRequestId: string, timeoutMs = closeTimeoutMs + 500): WorkerResponse => {
    const deadline = Date.now() + timeoutMs;
    while (Atomics.load(control, 0) === 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`timed out waiting for ${expectedRequestId}`);
      Atomics.wait(control, 0, 0, remaining);
    }
    const length = Atomics.load(control, 1);
    const payload = Buffer.from(bytes.subarray(0, length));
    Atomics.store(control, 0, 0);
    Atomics.notify(control, 0);
    if (length < 1 || length > bytes.byteLength) throw new Error("invalid helper response length");
    const parsed: unknown = JSON.parse(payload.toString("utf8"));
    const response = parseResponse(parsed);
    expect(response.requestId).toBe(expectedRequestId);
    return response;
  };
  const receiveAny = (
    expectedRequestIds: readonly string[],
    timeoutMs = closeTimeoutMs + 500,
  ): WorkerResponse => {
    const deadline = Date.now() + timeoutMs;
    while (Atomics.load(control, 0) === 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new Error(`timed out waiting for ${expectedRequestIds.join(", ")}`);
      Atomics.wait(control, 0, 0, remaining);
    }
    const length = Atomics.load(control, 1);
    const payload = Buffer.from(bytes.subarray(0, length));
    Atomics.store(control, 0, 0);
    Atomics.notify(control, 0);
    if (length < 1 || length > bytes.byteLength) throw new Error("invalid helper response length");
    const parsed: unknown = JSON.parse(payload.toString("utf8"));
    const response = parseResponse(parsed);
    expect(expectedRequestIds).toContain(response.requestId);
    return response;
  };
  const handshake = receive("0", 5_000);
  expect(handshake).toMatchObject({ ok: true, result: { kind: "ready" }, requestId: "0" });
  // The ready line precedes the body's signal handlers; wait for the explicit marker so a
  // signal can never race handler installation.
  waitForFile(join(directory, "handlers.ready"));
  return {
    bytes,
    close: (): void => {
      void worker.terminate();
      rmSync(directory, { force: true, recursive: true });
    },
    control,
    directory,
    receive,
    receiveAny,
    stop: (requestId, mode, timeoutMs = closeTimeoutMs + 500): WorkerResponse => {
      const deadlineNs = process.hrtime.bigint() + BigInt(closeTimeoutMs) * 1000000n;
      send({ deadlineNs: deadlineNs.toString(10), [mode]: true, requestId });
      return receive(requestId, timeoutMs);
    },
    worker,
  };
}

function waitForFile(path: string, timeoutMs = 10_000): void {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(path)) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${path}`);
    Atomics.wait(pause, 0, 0, 5);
  }
}

function pidIsAlive(directory: string): boolean {
  const pid = Number(readFileSync(join(directory, "helper.pid"), "utf8"));
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function waitForPidExit(directory: string, timeoutMs = 10_000): void {
  const pause = new Int32Array(new SharedArrayBuffer(4));
  const deadline = Date.now() + timeoutMs;
  while (pidIsAlive(directory)) {
    if (Date.now() >= deadline) throw new Error("helper did not exit on its own");
    Atomics.wait(pause, 0, 0, 5);
  }
}

interface TestArtifact {
  readonly artifact: string;
  readonly artifactHash: string;
  readonly buildDigest: string;
  readonly directory: string;
}

function testArtifact(): TestArtifact {
  const directory = mkdtempSync(join(tmpdir(), "sytui-native-helper-failure-"));
  const artifact = join(directory, "helper");
  const buildDigest = "b".repeat(64);
  writeFileSync(
    artifact,
    `#!/usr/bin/env node
const { createHash } = require("node:crypto");
const { readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
const bytes = readFileSync(__filename);
writeFileSync(join(__dirname, "helper.pid"), String(process.pid));
process.stdout.write(JSON.stringify({ kind: "ready", artifact: { digest: createHash("sha256").update(bytes).digest("hex") }, buildDigest: "${buildDigest}" }) + "\\n");
process.stdin.resume();
setInterval(() => undefined, 1000);
`,
    "utf8",
  );
  chmodSync(artifact, 0o755);
  return {
    artifact,
    artifactHash: createHash("sha256").update(readFileSync(artifact)).digest("hex"),
    buildDigest,
    directory,
  };
}

function writeResponseAfterDrain(
  sharedBuffer: SharedArrayBuffer,
  response: Readonly<Record<string, unknown>>,
): Worker {
  return new Worker(
    `const { parentPort, workerData } = require("node:worker_threads");\nconst control = new Int32Array(workerData.sharedBuffer, 0, 2);\nconst bytes = new Uint8Array(workerData.sharedBuffer, 8);\nAtomics.wait(control, 0, 1);\nconst encoded = Buffer.from(JSON.stringify(workerData.response), "utf8");\nbytes.set(encoded);\nAtomics.store(control, 1, encoded.length);\nAtomics.store(control, 0, 1);\nAtomics.notify(control, 0);\nparentPort.close();`,
    { eval: true, workerData: { response, sharedBuffer } },
  );
}

describe("persistent helper shutdown", () => {
  it("serializes concurrent stop requests and preserves exact response IDs", () => {
    const harness = helperHarness(
      `process.stdin.resume(); process.on("SIGTERM", () => { writeFileSync("term.signal", "seen"); }); process.stdin.on("end", () => { setInterval(() => undefined, 1000); });`,
      1500,
      // TERM and KILL each get a wide confirmation window so scheduler load cannot turn a
      // slow exit into a failed stop; only the serialization contract is under test.
      400,
    );
    try {
      const deadlineNs = process.hrtime.bigint() + 1500000000n;
      sendWorkerMessage(harness.worker, {
        deadlineNs: deadlineNs.toString(10),
        requestId: "shutdown-1",
        shutdown: true,
      });
      sendWorkerMessage(harness.worker, {
        deadlineNs: deadlineNs.toString(10),
        requestId: "terminate-2",
        terminate: true,
      });
      const first = harness.receiveAny(["shutdown-1", "terminate-2"]);
      const second = harness.receiveAny(["shutdown-1", "terminate-2"]);
      expect(new Set([first.requestId, second.requestId])).toEqual(
        new Set(["shutdown-1", "terminate-2"]),
      );
      expect(first).toMatchObject({ ok: true, result: { exited: true, forced: true } });
      expect(second).toMatchObject({ ok: true, result: { exited: true, forced: true } });
      expect(readFileSync(join(harness.directory, "term.signal"), "utf8")).toBe("seen");
      expect(pidIsAlive(harness.directory)).toBe(false);
    } finally {
      harness.close();
    }
  });

  it("falls through ignored EOF to TERM and KILL under one deadline", () => {
    const harness = helperHarness(
      `process.stdin.resume(); process.on("SIGTERM", () => { writeFileSync("term.signal", String(Date.now())); }); process.stdin.on("end", () => { setInterval(() => undefined, 1000); });`,
      500,
    );
    try {
      // The deadline is enforced by the worker's monotonic clock. The assertions are
      // load-tolerant: TERM must not arrive before the EOF window (deadline minus two
      // settle margins) has elapsed, and TERM-to-forced-exit must stay within a generous
      // bound, so a stalled escalation cannot pass.
      const started = Date.now();
      const response = harness.stop("shutdown", "shutdown", 30_000);
      const finished = Date.now();
      expect(response).toMatchObject({
        ok: true,
        result: { exited: true, forced: true, shutdown: true },
      });
      const termAt = Number(readFileSync(join(harness.directory, "term.signal"), "utf8"));
      expect(termAt - started).toBeGreaterThanOrEqual(500 - 2 * SIGNAL_SETTLE_MS);
      expect(finished - termAt).toBeLessThan(10_000);
      expect(pidIsAlive(harness.directory)).toBe(false);
    } finally {
      harness.close();
    }
  });

  it("accepts a delayed EOF exit without escalating", () => {
    // The exit lands 20 ms after EOF, far inside a 5 s budget, so only an escalation bug
    // (not scheduler load) can make the stop forced.
    const harness = helperHarness(
      `process.stdin.on("end", () => { setTimeout(() => process.exit(0), 20); });`,
      5_000,
    );
    try {
      const response = harness.stop("shutdown", "shutdown");
      expect(response).toMatchObject({
        ok: true,
        result: { exited: true, forced: false, shutdown: true },
      });
      expect(pidIsAlive(harness.directory)).toBe(false);
    } finally {
      harness.close();
    }
  });

  it("treats an early helper exit as a confirmed stop", () => {
    const harness = helperHarness(`setTimeout(() => process.exit(0), 10);`, 150);
    try {
      waitForPidExit(harness.directory);
      const response = harness.stop("shutdown", "shutdown");
      expect(response).toMatchObject({
        ok: true,
        result: { exited: true, forced: false, shutdown: true },
      });
    } finally {
      harness.close();
    }
  });

  it("returns the active request ID when the helper responds with a stale ID", () => {
    const harness = helperHarness(
      `process.stdin.on("data", (chunk) => { for (const line of chunk.toString().split("\\n").filter(Boolean)) process.stdout.write(JSON.stringify({ requestId: "stale", ok: true, result: {} }) + "\\n"); });`,
      150,
    );
    try {
      sendWorkerMessage(harness.worker, { op: "probe", requestId: "request-1" });
      const response = harness.receive("request-1");
      expect(response).toMatchObject({ ok: false, requestId: "request-1" });
      expect(errorMessage(response.error)).toContain("response ID mismatch");
      const stopped = harness.stop("terminate", "terminate");
      expect(stopped).toMatchObject({ ok: true, result: { exited: true, terminated: true } });
    } finally {
      harness.close();
    }
  });

  it("keeps the queued oversized-response error bound to its request ID", () => {
    const harness = helperHarness(
      `process.stdin.on("data", (chunk) => { for (const line of chunk.toString().split("\\n").filter(Boolean)) { const request = JSON.parse(line); process.stdout.write(JSON.stringify({ requestId: request.requestId, ok: true, result: "x".repeat(2 * 1024 * 1024) }) + "\\n"); } });`,
      500,
    );
    try {
      sendWorkerMessage(harness.worker, { op: "oversized", requestId: "oversized-request" });
      const response = harness.receive("oversized-request", 5_000);
      expect(response).toMatchObject({ ok: false, requestId: "oversized-request" });
      expect(errorMessage(response.error)).toBe("persistent helper response exceeds bound");
      const stopped = harness.stop("terminate", "terminate");
      expect(stopped).toMatchObject({ ok: true, result: { exited: true, terminated: true } });
    } finally {
      harness.close();
    }
  });

  it("drains a known late response before accepting the exact stop ID", () => {
    const sharedBuffer = new SharedArrayBuffer(8 + 1024);
    const control = new Int32Array(sharedBuffer, 0, 2);
    const bytes = new Uint8Array(sharedBuffer, 8);
    const late = { ok: true, requestId: "timed-out", result: { value: "late" } };
    const stop = { ok: true, requestId: "terminate", result: { exited: true } };
    const first = Buffer.from(JSON.stringify(late), "utf8");
    bytes.set(first);
    Atomics.store(control, 1, first.length);
    Atomics.store(control, 0, 1);
    const writer = writeResponseAfterDrain(sharedBuffer, stop);
    try {
      const response = syncResponse(
        control,
        bytes,
        "terminate",
        "terminate",
        500,
        process.hrtime.bigint() + 500000000n,
        new Set(["timed-out"]),
      );
      expect(response).toEqual(stop);
    } finally {
      void writer.terminate();
    }
  });

  it("drains an occupied terminal slot before enforcing its deadline", () => {
    const sharedBuffer = new SharedArrayBuffer(8 + 1024);
    const control = new Int32Array(sharedBuffer, 0, 2);
    const bytes = new Uint8Array(sharedBuffer, 8);
    const terminal = { ok: true, requestId: "terminate", result: { exited: true } };
    const encoded = Buffer.from(JSON.stringify(terminal), "utf8");
    bytes.set(encoded);
    Atomics.store(control, 1, encoded.length);
    Atomics.store(control, 0, 1);

    expect(() =>
      syncResponse(control, bytes, "terminate", "terminate", 500, process.hrtime.bigint() - 1n),
    ).toThrow("persistent helper timed out during terminate");
    expect(Atomics.load(control, 0)).toBe(0);
  });

  it("keeps child and worker teardown confirmable after a terminal deadline", async () => {
    const harness = helperHarness(
      `process.stdin.resume(); process.on("SIGTERM", () => { writeFileSync("term.signal", "seen"); }); process.stdin.on("end", () => { setInterval(() => undefined, 1000); });`,
      500,
    );
    let workerExited = false;
    harness.worker.once("exit", () => {
      workerExited = true;
    });
    try {
      const late = { ok: true, requestId: "timed-out", result: { value: "late" } };
      const encoded = Buffer.from(JSON.stringify(late), "utf8");
      harness.bytes.set(encoded);
      Atomics.store(harness.control, 1, encoded.length);
      Atomics.store(harness.control, 0, 1);
      sendWorkerMessage(harness.worker, {
        deadlineNs: (process.hrtime.bigint() + 500000000n).toString(10),
        requestId: "terminate",
        terminate: true,
      });

      expect(() =>
        syncResponse(
          harness.control,
          harness.bytes,
          "terminate",
          "terminate",
          500,
          process.hrtime.bigint() - 1n,
        ),
      ).toThrow("persistent helper timed out during terminate");
      expect(Atomics.load(harness.control, 0)).toBe(0);

      const response = syncResponse(
        harness.control,
        harness.bytes,
        "terminate",
        "terminate",
        500,
        process.hrtime.bigint() + 500000000n,
      );
      expect(response).toMatchObject({
        ok: true,
        result: { exited: true, terminated: true },
      });
      expect(pidIsAlive(harness.directory)).toBe(false);
      await harness.worker.terminate();
      expect(workerExited).toBe(true);
    } finally {
      harness.close();
    }
  });

  it("keeps the owner worker until a failed stop child exits", async () => {
    const { artifact, artifactHash, buildDigest, directory } = testArtifact();
    const handle = createPersistentWorkerTransportForTests(
      { path: artifact, artifactHash, buildDigest },
      {
        closeResponseMarginMs: 50,
        closeTimeoutMs: 1_000,
        forceStopFailure: true,
        forceStopFailureDelayMs: 500,
      },
    );
    let workerExited = false;
    const workerExit = new Promise<void>((resolve) => {
      handle.worker.once("exit", () => {
        workerExited = true;
        resolve();
      });
    });
    try {
      expect(() => handle.close()).toThrow("persistent helper stop failed during shutdown");
      expect(Atomics.load(handle.control, 0)).toBe(0);
      expect(pidIsAlive(directory)).toBe(true);

      const repeatedStart = Date.now();
      expect(() => handle.close()).toThrow("persistent helper stop failed during shutdown");
      expect(Date.now() - repeatedStart).toBeLessThan(100);

      await workerExit;
      expect(workerExited).toBe(true);
      expect(pidIsAlive(directory)).toBe(false);
      expect(Atomics.load(handle.control, 0)).toBe(0);
      expect(() => handle.close()).not.toThrow();
    } finally {
      await handle.worker.terminate();
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("self-closes after a successful stop response misses the parent deadline", async () => {
    const { artifact, artifactHash, buildDigest, directory } = testArtifact();
    const handle = createPersistentWorkerTransportForTests(
      { path: artifact, artifactHash, buildDigest },
      {
        closeResponseMarginMs: 50,
        closeTimeoutMs: 100,
        // Far beyond the close deadline: the assertions right after close() read a slot the late
        // response has not reached, even when a loaded machine stalls this thread for hundreds of ms.
        delayStopResponseMs: 1500,
      },
    );
    let workerExited = false;
    const workerExit = new Promise<void>((resolve) => {
      handle.worker.once("exit", () => {
        workerExited = true;
        resolve();
      });
    });
    try {
      expect(() => handle.close()).toThrow("persistent helper timed out during shutdown");
      expect(Atomics.load(handle.control, 0)).toBe(0);
      expect(pidIsAlive(directory)).toBe(false);

      const repeatedStart = Date.now();
      expect(() => handle.close()).toThrow("persistent helper timed out during shutdown");
      expect(Date.now() - repeatedStart).toBeLessThan(100);

      await workerExit;
      expect(workerExited).toBe(true);
      expect(pidIsAlive(directory)).toBe(false);
      expect(Atomics.load(handle.control, 0)).toBe(0);
      expect(() => handle.close()).not.toThrow();
    } finally {
      await handle.worker.terminate();
      rmSync(directory, { force: true, recursive: true });
    }
  });

  it("parses a private copy before a drained response can tear the shared bytes", () => {
    const sharedBuffer = new SharedArrayBuffer(8 + 1024);
    const control = new Int32Array(sharedBuffer, 0, 2);
    const bytes = new Uint8Array(sharedBuffer, 8);
    const original = { ok: true, requestId: "request", result: { value: "original" } };
    const replacement = { ok: true, requestId: "request", result: { value: "replacement" } };
    const first = Buffer.from(JSON.stringify(original), "utf8");
    bytes.set(first);
    Atomics.store(control, 1, first.length);
    Atomics.store(control, 0, 1);
    const writer = writeResponseAfterDrain(sharedBuffer, replacement);
    try {
      const response = syncResponse(control, bytes, "request", "request");
      expect(response).toEqual(original);
    } finally {
      void writer.terminate();
    }
  });
});

function sendWorkerMessage(worker: Worker, message: Readonly<Record<string, unknown>>): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Node Worker uses a transfer list, not a browser origin.
  worker.postMessage(message, []);
}
