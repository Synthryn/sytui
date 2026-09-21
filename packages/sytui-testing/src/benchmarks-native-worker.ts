/* eslint-disable max-lines -- This private bridge owns persistent transport and attested evidence. */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { Worker } from "node:worker_threads";
import { fileURLToPath } from "node:url";

import type { NativeAppliedCommit, NativeCommitContext } from "@sytui/host-node";
import { serializeCanonicalJson, sha256Text, type JsonObject } from "@sytui/spec";

import { BenchmarkFailure } from "./benchmarks.ts";
import type {
  NativeWorkloadCommit,
  NativeWorkloadOutputReceipt,
} from "./benchmarks-native-support.ts";

export const NATIVE_WORKER_COMPLETION_SCHEMA = "sytui.native-worker-completion:0.1" as const;

export const NATIVE_WORKER_PHASES = Object.freeze([
  "accepted-mutation",
  "style-layout",
  "composition-damage-output",
  "queue-publication",
  "ready-signaling",
] as const);

export type NativeWorkerPhase = (typeof NATIVE_WORKER_PHASES)[number];

export interface NativeWorkerPhases {
  readonly acceptedMutationMicros: number;
  readonly styleLayoutMicros: number;
  readonly compositionDamageOutputMicros: number;
  readonly queuePublicationMicros: number;
  readonly readySignalingMicros: number;
  readonly totalMicros: number;
  readonly dominantSubphase: NativeWorkerPhase;
  readonly dominantMicros: number;
}

export interface NativeWorkerReadinessCounters {
  readonly readinessReadCount: number;
  readonly firstReadyEdgeCount: number;
  readonly workerReadyPublicationCount: number;
  readonly drainBatchCount: number;
  readonly drainEventCount: number;
  readonly drainDecodeCount: number;
}

export interface NativeWorkerHashes {
  readonly artifactHash: string;
  readonly geometryHash: string;
  readonly frameHash: string | null;
  readonly semanticHash: string;
}

export interface NativeWorkerCommitEvidence {
  readonly transaction: string;
  readonly nodeCount: number;
  readonly workerPhases: NativeWorkerPhases;
  readonly counters: NativeWorkerReadinessCounters;
  readonly hashes: NativeWorkerHashes;
  readonly fingerprint: string;
}

export interface NativeWorkerEvidenceIdentity {
  readonly artifactHash: string;
  readonly buildDigest: string;
  readonly fingerprint: string;
  readonly shape: string;
}

export interface NativeWorkerScenario {
  readonly artifactHash: string;
  readonly buildDigest: string;
  readonly commits: readonly NativeWorkloadCommit[];
  readonly evidence: JsonObject;
  readonly workerEvidence: readonly NativeWorkerCommitEvidence[];
  readonly excludedMicros: number;
}

interface HelperArtifact {
  readonly path: string;
  readonly artifactHash: string;
  readonly buildDigest: string;
}

interface HelperResponse {
  readonly requestId: string;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: unknown;
}

export interface HelperRecord {
  readonly [key: string]: unknown;
}

export const WORKER_TOTAL_KEYS = [
  "acceptedMutationMicros",
  "compositionDamageOutputMicros",
  "queuePublicationMicros",
  "readySignalingMicros",
  "styleLayoutMicros",
  "totalMicros",
] as const;

export const WORKER_COUNTER_KEYS = [
  "drainBatchCount",
  "drainDecodeCount",
  "drainEventCount",
  "firstReadyEdgeCount",
  "readinessReadCount",
  "workerReadyPublicationCount",
] as const;

interface CompactGeometry {
  readonly geometryHash: string;
  readonly placementCount: number;
  readonly hitRegionCount: number;
  readonly visiblePlacementCount: number;
  readonly cellsScanned: number;
}

interface CompactAppliedCommit {
  readonly transaction: string;
  readonly sessionGeneration: string;
  readonly sceneRevision: string;
  readonly rootEpoch: string;
  readonly columns: number;
  readonly rows: number;
  readonly frame: string | null;
  readonly geometry: CompactGeometry;
  readonly nativeFrameHash: string | null;
}

interface CompactEvent {
  readonly kind: string;
  readonly transaction: string;
  readonly nodeCount: number;
  readonly applied: CompactAppliedCommit;
}

const SHA256 = /^[a-f0-9]{64}$/u;
const HELPER_PROTOCOL_REVISION = Object.freeze({ major: 0, minor: 3 });
const MAX_HELPER_OUTPUT = 128 * 1024 * 1024;
const HELPER_TIMEOUT_MS = 120_000;
const HELPER_CLOSE_TIMEOUT_MS = 5_000;
const HELPER_CLOSE_RESPONSE_MARGIN_MS = 250;
const MAX_SYNC_RESPONSE_BYTES = 8 * 1024 * 1024;
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

/** @internal Exposed for deterministic transport teardown tests only. */
export const PERSISTENT_HELPER_WORKER_SOURCE = String.raw`
import { spawn } from "node:child_process";
import { parentPort, workerData } from "node:worker_threads";
const control = new Int32Array(workerData.sharedBuffer, 0, 2);
const bytes = new Uint8Array(workerData.sharedBuffer, 8);
const iterator = { current: null };
let child = null;
let activeRequestId = null;
let stopping = false;
let stopPromise = null;
let childExit = null;
let childError = null;
let terminalStopRequestCount = 0;
let terminalStopPublications = [];
let terminalStopChild = null;
let terminalStopCloseScheduled = false;
let publishTail = Promise.resolve();
let buffer = Buffer.alloc(0);
const SIGNAL_SETTLE_NS = 50000000n;
function publish(value) {
  const responseRequestId =
    value !== null && typeof value === "object" && value.requestId !== undefined
      ? String(value.requestId)
      : activeRequestId ?? "0";
  const task = publishTail.then(async () => {
    while (Atomics.load(control, 0) !== 0) {
      const wait = Atomics.waitAsync(control, 0, 1);
      if (wait.async) await wait.value;
    }
    const encoded = Buffer.from(JSON.stringify(value), "utf8");
    if (encoded.length > bytes.length) {
      control[1] = 0;
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).fill(0);
      const error = Buffer.from(JSON.stringify({ ok: false, requestId: responseRequestId, error: { message: "persistent helper response exceeds bound" } }), "utf8");
      new Uint8Array(bytes.buffer, bytes.byteOffset, error.length).set(error);
      Atomics.store(control, 1, error.length);
    } else {
      new Uint8Array(bytes.buffer, bytes.byteOffset, encoded.length).set(encoded);
      Atomics.store(control, 1, encoded.length);
    }
    Atomics.store(control, 0, 1);
    Atomics.notify(control, 0);
  });
  publishTail = task.catch(() => undefined);
  return task;
}
function ownChild(next) {
  child = next;
  next.on("error", (cause) => {
    childError = childError ?? cause;
  });
  next.once("exit", () => {
    childExit = childExit ?? {};
  });
}
function hasExited(owned) {
  return childExit !== null || owned.exitCode !== null || owned.signalCode !== null;
}
function remainingMs(deadlineNs) {
  const remaining = BigInt(deadlineNs) - process.hrtime.bigint();
  if (remaining <= 0n) return 0;
  const milliseconds = Number((remaining + 999999n) / 1000000n);
  return Number.isSafeInteger(milliseconds) ? milliseconds : 0;
}
function waitForExit(owned, deadlineNs) {
  if (hasExited(owned)) return Promise.resolve(true);
  const timeoutMs = remainingMs(deadlineNs);
  if (timeoutMs <= 0) return Promise.resolve(hasExited(owned));
  return new Promise((resolve) => {
    let settled = false;
    let timer;
    const finish = (exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(exited || hasExited(owned));
    };
    const onExit = () => finish(true);
    owned.once("exit", onExit);
    timer = setTimeout(() => finish(false), timeoutMs);
  });
}
function waitForChildExit(owned) {
  if (hasExited(owned)) return Promise.resolve(true);
  return new Promise((resolve) => {
    owned.once("exit", () => resolve(true));
  });
}
function sendSignal(owned, signal) {
  if (hasExited(owned)) return;
  try {
    owned.kill(signal);
  } catch (cause) {
    childError = childError ?? cause;
  }
}
function releaseChild(owned) {
  if (child === owned) child = null;
  childExit = null;
  childError = null;
  buffer = Buffer.alloc(0);
}
async function runStopStateMachine(mode, deadlineNs) {
  const owned = child;
  if (owned === null) return { ok: true, exited: true, forced: false };
  if (hasExited(owned)) {
    releaseChild(owned);
    return { ok: true, exited: true, forced: false };
  }
  if (workerData.forceStopFailure === true) {
    const delayMs = Number(workerData.forceStopFailureDelayMs ?? 100);
    setTimeout(() => sendSignal(owned, "SIGKILL"), Number.isSafeInteger(delayMs) ? delayMs : 100);
    return {
      error: { message: "persistent helper stop failed before child exit confirmation" },
      exited: false,
      forced: true,
      ok: false,
    };
  }
  const finalDeadlineNs = BigInt(deadlineNs);
  // Reserve bounded signal-delivery time while retaining the parent's deadline.
  const termDeadlineNs = finalDeadlineNs - SIGNAL_SETTLE_NS;
  const eofDeadlineNs = finalDeadlineNs - SIGNAL_SETTLE_NS * 2n;
  if (mode === "shutdown") {
    try {
      owned.stdin.end();
    } catch (cause) {
      childError = childError ?? cause;
    }
    if (await waitForExit(owned, eofDeadlineNs)) {
      releaseChild(owned);
      return { ok: true, exited: true, forced: false };
    }
  }
  sendSignal(owned, "SIGTERM");
  if (await waitForExit(owned, termDeadlineNs)) {
    releaseChild(owned);
    return { ok: true, exited: true, forced: true };
  }
  sendSignal(owned, "SIGKILL");
  if (await waitForExit(owned, deadlineNs)) {
    releaseChild(owned);
    return { ok: true, exited: true, forced: true };
  }
  return {
    error: {
      message:
        "persistent helper did not exit after SIGKILL" +
        (childError instanceof Error ? " (" + childError.message + ")" : ""),
    },
    exited: false,
    forced: true,
    ok: false,
  };
}
function stopChild(mode, deadlineNs) {
  if (stopPromise === null) {
    stopping = true;
    stopPromise = runStopStateMachine(mode, deadlineNs);
  }
  return stopPromise;
}
function closeAfterTerminalStop() {
  if (terminalStopCloseScheduled) return;
  terminalStopCloseScheduled = true;
  setImmediate(async () => {
    terminalStopCloseScheduled = false;
    if (terminalStopRequestCount !== 0) {
      closeAfterTerminalStop();
      return;
    }
    const owned = terminalStopChild;
    if (owned !== null) {
      await waitForChildExit(owned);
      if (hasExited(owned)) releaseChild(owned);
    }
    await Promise.all(terminalStopPublications);
    parentPort.close();
  });
}
async function readLine(child) {
  for (;;) {
    const newline = buffer.indexOf(10);
    if (newline !== -1) {
      const line = buffer.subarray(0, newline);
      buffer = buffer.subarray(newline + 1);
      return line.toString("utf8");
    }
    const chunk = await iterator.current.next();
    if (chunk.done) throw new Error("persistent helper closed before responding");
    buffer = Buffer.concat([buffer, Buffer.from(chunk.value)]);
  }
}
async function main() {
  ownChild(spawn(workerData.artifact, [], { cwd: workerData.cwd, stdio: ["pipe", "pipe", "pipe"] }));
  iterator.current = child.stdout[Symbol.asyncIterator]();
  const handshake = JSON.parse(await readLine(child));
  publish({ ok: true, result: handshake, requestId: "0" });
  parentPort.on("message", async (request) => {
    if (request.terminate === true || request.shutdown === true) {
      terminalStopRequestCount += 1;
      const requestId = String(request.requestId);
      let stopped;
      try {
        stopped = await stopChild(
          request.terminate === true ? "terminate" : "shutdown",
          request.deadlineNs,
        );
      } catch (cause) {
        stopped = {
          error: { message: cause instanceof Error ? cause.message : "persistent helper stop failed" },
          exited: false,
          forced: request.terminate === true,
          ok: false,
        };
      }
      if (stopped.ok) {
        const delayMs = Number(workerData.delayStopResponseMs ?? 0);
        if (Number.isSafeInteger(delayMs) && delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
      const response = {
        ok: stopped.ok,
        ...(stopped.ok
          ? {
              result:
                request.terminate === true
                  ? { exited: true, forced: stopped.forced, terminated: true }
                  : { exited: true, forced: stopped.forced, shutdown: true },
            }
          : { error: stopped.error }),
        requestId,
      };
      if (!stopped.ok) terminalStopChild = terminalStopChild ?? child;
      const publication = publish(response);
      terminalStopPublications.push(publication);
      terminalStopRequestCount -= 1;
      closeAfterTerminalStop();
      return;
    }
    if (stopping) {
      if (stopPromise !== null) await stopPromise;
      publish({ ok: false, requestId: String(request.requestId), error: { message: "persistent helper is stopping" } });
      return;
    }
    if (activeRequestId !== null) {
      publish({ ok: false, requestId: request.requestId, error: { message: "persistent helper request is already in flight" } });
      return;
    }
    activeRequestId = String(request.requestId);
    try {
      child.stdin.write(JSON.stringify(request) + "\n");
      const response = JSON.parse(await readLine(child));
      if (String(response.requestId) !== activeRequestId) {
        throw new Error("persistent helper response ID mismatch (expected " + activeRequestId + ", received " + String(response.requestId) + ")");
      }
      if (!stopping) publish(response);
    } catch (cause) {
      if (!stopping) {
        publish({ ok: false, requestId: activeRequestId, error: { message: cause instanceof Error ? cause.message : "persistent helper failed" } });
      }
    } finally {
      activeRequestId = null;
    }
  });
}
main().catch(async (cause) => {
  stopping = true;
  const deadlineNs =
    process.hrtime.bigint() +
    BigInt(Math.max(0, workerData.closeTimeoutMs - (workerData.responseMarginMs ?? 0))) *
      1000000n;
  const stopped = await stopChild("terminate", deadlineNs);
  const publication = publish({ ok: false, requestId: activeRequestId ?? "0", error: { message: cause instanceof Error ? cause.message : "persistent helper startup failed" } });
  if (!stopped.ok) terminalStopChild = child;
  terminalStopPublications.push(publication);
  closeAfterTerminalStop();
});
`;

export function invalid(message: string): never {
  throw new BenchmarkFailure("SYTUI_BENCHMARK_INVALID_MEASUREMENT", message);
}

function unavailable(message: string): never {
  throw new BenchmarkFailure("SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE", message);
}

export function record(value: unknown, label: string): HelperRecord {
  if (!isRecord(value)) {
    return invalid(`native worker ${label} is malformed`);
  }
  return value;
}

function isRecord(value: unknown): value is HelperRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0)
    return invalid(`native worker ${label} is invalid`);
  return value;
}

export function requiredDigest(value: unknown, label: string): string {
  const result = requiredString(value, label);
  if (!SHA256.test(result)) return invalid(`native worker ${label} is not a SHA-256 digest`);
  return result;
}

export function requiredCount(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    return invalid(`native worker ${label} is invalid`);
  }
  return value;
}

function requiredBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") return invalid(`native worker ${label} is invalid`);
  return value;
}

function hashBytes(value: Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function helperArtifact(): HelperArtifact {
  const profile = process.env.SYTUI_NATIVE_TEST_PROFILE === "release" ? "release" : "debug";
  const target = process.env.CARGO_BUILD_TARGET?.trim();
  const targetRoot = resolve(REPOSITORY_ROOT, process.env.CARGO_TARGET_DIR?.trim() || "target");
  const executable = process.platform === "win32" ? "sytui-native-test.exe" : "sytui-native-test";
  const artifactPath = join(
    targetRoot,
    ...(target === undefined ? [] : [target]),
    profile,
    executable,
  );
  let artifact: string;
  let provenance: HelperRecord;
  try {
    artifact = realpathSync(artifactPath);
    provenance = record(
      JSON.parse(readFileSync(`${artifact}.provenance.json`, "utf8")) as unknown,
      "helper provenance",
    );
  } catch (cause: unknown) {
    return unavailable(
      `native worker helper is unavailable (${cause instanceof Error ? cause.message : "not built"})`,
    );
  }
  const metadata = statSync(artifact);
  const bytes = readFileSync(artifact);
  const artifactHash = hashBytes(bytes);
  if (
    provenance.artifact !== artifact ||
    provenance.profile !== profile ||
    provenance.bytes !== metadata.size ||
    provenance.sha256 !== artifactHash
  ) {
    return unavailable("native worker helper provenance does not attest its executable");
  }
  return Object.freeze({
    path: artifact,
    artifactHash: requiredDigest(provenance.sha256, "helper artifact hash"),
    buildDigest: requiredDigest(provenance.buildDigest, "helper build digest"),
  });
}

type NativeWorkerCampaignInput = readonly Readonly<{
  readonly bytes: Uint8Array;
  readonly context: NativeCommitContext;
}>[];

export interface NativeWorkerCampaignManager {
  runCampaign(
    campaigns: readonly NativeWorkerCampaignInput[],
    label: string,
  ): readonly NativeWorkerScenario[];
  close(): void;
}

interface PersistentWorkerState {
  readonly sharedBuffer: SharedArrayBuffer;
  readonly control: Int32Array;
  readonly bytes: Uint8Array;
  readonly worker: Worker;
  readonly lateResponseIds: Set<string>;
  readonly closeTimeoutMs: number;
  readonly closeResponseMarginMs: number;
  closed: boolean;
  workerGone: boolean;
  terminationStarted: boolean;
  terminated: boolean;
  pendingRequestId: string | undefined;
  stopIntent: { readonly deadlineNs: bigint; readonly requestId: string } | undefined;
  stopFailure: BenchmarkFailure | undefined;
  stopRequested: boolean;
  stopConfirmed: boolean;
}

interface PersistentWorkerTransport {
  readonly request: (envelope: Readonly<Record<string, unknown>>, label: string) => HelperResponse;
  readonly close: () => void;
}

/** @internal Exposed only for deterministic persistent-worker teardown tests. */
export interface PersistentWorkerTransportTestOptions {
  readonly closeTimeoutMs?: number;
  readonly closeResponseMarginMs?: number;
  readonly delayStopResponseMs?: number;
  readonly forceStopFailure?: boolean;
  readonly forceStopFailureDelayMs?: number;
}

/** @internal Exposed only for deterministic persistent-worker teardown tests. */
export interface PersistentWorkerTransportTestHandle {
  readonly bytes: Uint8Array;
  readonly control: Int32Array;
  readonly worker: Worker;
  readonly close: () => void;
}

interface PersistentWorkerTransportHandle {
  readonly state: PersistentWorkerState;
  readonly transport: PersistentWorkerTransport;
}

interface PersistentWorkerCampaignCursor {
  nextRequestId: number;
  nextSessionGeneration: number;
}

/** @internal Exposed for deterministic late-response transport tests. */
export function syncResponse(
  control: Int32Array,
  bytes: Uint8Array,
  label: string,
  expectedRequestId: string,
  timeoutMs = HELPER_TIMEOUT_MS,
  absoluteDeadlineNs?: bigint,
  ignoredRequestIds: ReadonlySet<string> = new Set<string>(),
): HelperResponse {
  const deadlineNs = absoluteDeadlineNs ?? process.hrtime.bigint() + BigInt(timeoutMs) * 1000000n;
  for (;;) {
    while (Atomics.load(control, 0) === 0) {
      const remainingNs = deadlineNs - process.hrtime.bigint();
      if (remainingNs <= 0n) return unavailable(`persistent helper timed out during ${label}`);
      const remainingMs = Number((remainingNs + 999999n) / 1000000n);
      if (!Number.isSafeInteger(remainingMs) || remainingMs <= 0) {
        return unavailable(`persistent helper timed out during ${label}`);
      }
      Atomics.wait(control, 0, 0, remainingMs);
    }
    const length = Atomics.load(control, 1);
    const payload = Buffer.from(
      bytes.subarray(0, length >= 0 && length <= bytes.byteLength ? length : 0),
    );
    Atomics.store(control, 0, 0);
    Atomics.notify(control, 0);
    if (absoluteDeadlineNs !== undefined && process.hrtime.bigint() >= absoluteDeadlineNs) {
      return unavailable(`persistent helper timed out during ${label}`);
    }
    if (length < 1 || length > bytes.byteLength) {
      return unavailable(`persistent helper returned an invalid response during ${label}`);
    }
    try {
      const response = record(JSON.parse(payload.toString("utf8")), label);
      const requestId = requiredString(response.requestId, `${label} response ID`);
      if (requestId !== expectedRequestId) {
        if (ignoredRequestIds.has(requestId)) continue;
        return unavailable(
          `persistent helper response ID mismatch during ${label} (expected ${expectedRequestId}, received ${requestId})`,
        );
      }
      return {
        error: response.error,
        ok: requiredBoolean(response.ok, `${label} status`),
        result: response.result,
        requestId,
      };
    } catch (cause: unknown) {
      if (cause instanceof BenchmarkFailure) throw cause;
      return unavailable(
        `persistent helper response was not JSON during ${label} (${cause instanceof Error ? cause.message : "parse failed"})`,
      );
    }
  }
}

function publishPersistentWorkerError(state: PersistentWorkerState, cause: unknown): void {
  if (state.terminated || state.terminationStarted) return;
  const messageText = cause instanceof Error ? cause.message : "persistent worker failed";
  const message = Buffer.from(
    JSON.stringify({
      ok: false,
      requestId: state.stopIntent?.requestId ?? state.pendingRequestId ?? "0",
      error: { message: messageText },
    }),
    "utf8",
  );
  if (message.length > state.bytes.byteLength) return;
  state.bytes.set(message.subarray(0, state.bytes.byteLength));
  Atomics.store(state.control, 1, message.length);
  Atomics.store(state.control, 0, 1);
  Atomics.notify(state.control, 0);
}

function requestWorkerStop(
  state: PersistentWorkerState,
  requestId: "shutdown" | "terminate",
  force: boolean,
): boolean {
  if (state.stopConfirmed) return true;
  if (state.stopFailure !== undefined) throw state.stopFailure;
  if (state.stopRequested) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
      `persistent helper stop is already in flight during ${requestId}`,
    );
  }
  const parentDeadlineNs = process.hrtime.bigint() + BigInt(state.closeTimeoutMs) * 1000000n;
  const responseMarginNs = BigInt(state.closeResponseMarginMs) * 1000000n;
  const childDeadlineNs = parentDeadlineNs - responseMarginNs;
  state.stopIntent = { deadlineNs: parentDeadlineNs, requestId };
  state.stopRequested = true;
  state.closed = true;
  state.pendingRequestId = requestId;
  // EOF, TERM, and KILL share one monotonic deadline; no stage gets a fresh timeout.
  try {
    state.worker.postMessage(
      {
        deadlineNs: childDeadlineNs.toString(10),
        requestId,
        ...(force ? { terminate: true } : { shutdown: true }),
      },
      [],
    );
    const response = syncResponse(
      state.control,
      state.bytes,
      requestId,
      requestId,
      state.closeTimeoutMs,
      parentDeadlineNs,
      state.lateResponseIds,
    );
    if (!response.ok) {
      const error = record(response.error, `${requestId} error`);
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
        `persistent helper stop failed during ${requestId}: ${typeof error.message === "string" ? error.message : "unknown error"}`,
      );
    }
    if (
      !isRecord(response.result) ||
      response.result.exited !== true ||
      (force ? response.result.terminated !== true : response.result.shutdown !== true)
    ) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
        `persistent helper stop did not confirm worker and child exit during ${requestId}`,
      );
    }
    state.stopConfirmed = true;
    return true;
  } catch (cause: unknown) {
    const failure =
      cause instanceof BenchmarkFailure
        ? cause
        : new BenchmarkFailure(
            "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
            `persistent helper stop failed during ${requestId} (${cause instanceof Error ? cause.message : "unknown error"})`,
          );
    state.stopFailure = failure;
    if (state.workerGone) state.terminated = true;
    throw failure;
  } finally {
    state.pendingRequestId = undefined;
  }
}

function isHelperTimeout(cause: unknown): boolean {
  return (
    cause instanceof BenchmarkFailure &&
    cause.code === "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE" &&
    cause.message.startsWith("persistent helper timed out during ")
  );
}

function finalizePersistentWorker(state: PersistentWorkerState): void {
  if (state.terminated || state.terminationStarted || !state.stopConfirmed) return;
  state.terminationStarted = true;
  void state.worker.terminate().then(
    () => {
      state.workerGone = true;
      state.terminated = true;
      return undefined;
    },
    (cause: unknown) => {
      state.stopFailure ??= new BenchmarkFailure(
        "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
        `persistent worker termination failed (${cause instanceof Error ? cause.message : "unknown error"})`,
      );
      return undefined;
    },
  );
}

function terminatePersistentWorker(state: PersistentWorkerState): BenchmarkFailure | undefined {
  if (state.terminated || state.terminationStarted) return undefined;
  let failure: BenchmarkFailure | undefined;
  try {
    requestWorkerStop(state, "terminate", true);
  } catch (cause: unknown) {
    failure =
      cause instanceof BenchmarkFailure
        ? cause
        : new BenchmarkFailure(
            "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
            `persistent helper termination failed (${cause instanceof Error ? cause.message : "unknown error"})`,
          );
  }
  if (state.stopConfirmed) finalizePersistentWorker(state);
  return failure;
}

function requestPersistentWorker(
  state: PersistentWorkerState,
  envelope: Readonly<Record<string, unknown>>,
  label: string,
): HelperResponse {
  if (state.closed) return unavailable("persistent helper campaign manager is closed");
  const requestId = requiredString(envelope.requestId, `${label} request ID`);
  state.pendingRequestId = requestId;
  try {
    state.worker.postMessage(envelope, []);
    const response = syncResponse(state.control, state.bytes, label, requestId);
    if (!response.ok) {
      const cleanupFailure = terminatePersistentWorker(state);
      if (cleanupFailure !== undefined) throw cleanupFailure;
      success(response, label);
    }
    return response;
  } catch (cause: unknown) {
    if (isHelperTimeout(cause)) state.lateResponseIds.add(requestId);
    const cleanupFailure = terminatePersistentWorker(state);
    throw cleanupFailure ?? cause;
  } finally {
    state.pendingRequestId = undefined;
  }
}

function closePersistentWorker(state: PersistentWorkerState): void {
  if (state.terminated) return;
  if (state.stopFailure !== undefined) {
    throw state.stopFailure;
  }
  try {
    requestWorkerStop(state, "shutdown", false);
  } catch (cause: unknown) {
    if (state.stopConfirmed) finalizePersistentWorker(state);
    throw cause;
  }
  finalizePersistentWorker(state);
}

function createPersistentWorkerTransport(
  artifact: HelperArtifact,
  options: PersistentWorkerTransportTestOptions = {},
): PersistentWorkerTransportHandle {
  const closeTimeoutMs = options.closeTimeoutMs ?? HELPER_CLOSE_TIMEOUT_MS;
  const closeResponseMarginMs = options.closeResponseMarginMs ?? HELPER_CLOSE_RESPONSE_MARGIN_MS;
  const sharedBuffer = new SharedArrayBuffer(8 + MAX_SYNC_RESPONSE_BYTES);
  const state: PersistentWorkerState = {
    bytes: new Uint8Array(sharedBuffer, 8),
    closed: false,
    closeResponseMarginMs,
    closeTimeoutMs,
    control: new Int32Array(sharedBuffer, 0, 2),
    lateResponseIds: new Set<string>(),
    pendingRequestId: "0",
    sharedBuffer,
    stopIntent: undefined,
    stopConfirmed: false,
    stopFailure: undefined,
    stopRequested: false,
    terminationStarted: false,
    terminated: false,
    workerGone: false,
    worker: new Worker(PERSISTENT_HELPER_WORKER_SOURCE, {
      eval: true,
      // The source is intentionally evaluated in an isolated worker.
      workerData: {
        artifact: artifact.path,
        closeTimeoutMs,
        delayStopResponseMs: options.delayStopResponseMs,
        forceStopFailure: options.forceStopFailure ?? false,
        forceStopFailureDelayMs: options.forceStopFailureDelayMs,
        responseMarginMs: closeResponseMarginMs,
        cwd: REPOSITORY_ROOT,
        sharedBuffer,
      },
    }),
  };
  state.worker.once("exit", () => {
    state.workerGone = true;
    if (state.stopFailure !== undefined) {
      Atomics.store(state.control, 0, 0);
      Atomics.notify(state.control, 0);
    }
    if (state.terminationStarted || state.stopFailure !== undefined) state.terminated = true;
  });
  state.worker.on("error", (cause) => publishPersistentWorkerError(state, cause));
  try {
    const handshake = syncResponse(state.control, state.bytes, "startup", "0");
    const handshakeResult = success(handshake, "startup");
    if (
      handshakeResult.kind !== "ready" ||
      record(handshakeResult.artifact, "persistent helper artifact").digest !==
        artifact.artifactHash ||
      handshakeResult.buildDigest !== artifact.buildDigest
    ) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
        "persistent helper handshake does not match provenance",
      );
    }
    state.pendingRequestId = undefined;
    return Object.freeze({
      state,
      transport: Object.freeze({
        close: (): void => closePersistentWorker(state),
        request: (envelope: Readonly<Record<string, unknown>>, label: string): HelperResponse =>
          requestPersistentWorker(state, envelope, label),
      }),
    });
  } catch (cause: unknown) {
    const cleanupFailure = terminatePersistentWorker(state);
    throw cleanupFailure ?? cause;
  }
}

/** @internal Exposed only for deterministic persistent-worker teardown tests. */
export function createPersistentWorkerTransportForTests(
  artifact: Readonly<{
    readonly path: string;
    readonly artifactHash: string;
    readonly buildDigest: string;
  }>,
  options: PersistentWorkerTransportTestOptions = {},
): PersistentWorkerTransportTestHandle {
  const handle = createPersistentWorkerTransport(artifact, options);
  return Object.freeze({
    bytes: handle.state.bytes,
    close: handle.transport.close,
    control: handle.state.control,
    worker: handle.state.worker,
  });
}

function runPersistentWorkerCampaign(
  request: PersistentWorkerTransport["request"],
  campaigns: readonly NativeWorkerCampaignInput[],
  label: string,
  artifact: HelperArtifact,
  cursor: PersistentWorkerCampaignCursor,
): readonly NativeWorkerScenario[] {
  const responses: HelperResponse[] = [];
  for (const batches of campaigns) {
    const sessionId = String(cursor.nextSessionGeneration++);
    responses.push(
      request(
        requestEnvelope(cursor.nextRequestId++, "create", artifact.buildDigest),
        `${label} create`,
      ),
    );
    responses.push(
      request(
        requestEnvelope(
          cursor.nextRequestId++,
          "evidence.receipt",
          artifact.buildDigest,
          {},
          sessionId,
        ),
        `${label} readiness`,
      ),
    );
    for (const batch of batches) {
      responses.push(
        request(
          requestEnvelope(
            cursor.nextRequestId++,
            "commit",
            artifact.buildDigest,
            {
              awaitCompletion: true,
              bytes: [...batch.bytes],
              compactEvidence: true,
              context: { ...batch.context, sessionGeneration: sessionId },
            },
            sessionId,
          ),
          `${label} completion`,
        ),
      );
    }
    responses.push(
      request(
        requestEnvelope(cursor.nextRequestId++, "dispose", artifact.buildDigest, {}, sessionId),
        `${label} dispose`,
      ),
    );
  }
  return buildWorkerScenarios(responses, campaigns, artifact, 0);
}

export function createNativeWorkerCampaignManager(): NativeWorkerCampaignManager {
  const artifact = helperArtifact();
  const transport = createPersistentWorkerTransport(artifact).transport;
  const cursor: PersistentWorkerCampaignCursor = {
    nextRequestId: 1,
    nextSessionGeneration: 1,
  };
  return Object.freeze({
    close: transport.close,
    runCampaign: (
      campaigns: readonly NativeWorkerCampaignInput[],
      label: string,
    ): readonly NativeWorkerScenario[] =>
      runPersistentWorkerCampaign(transport.request, campaigns, label, artifact, cursor),
  });
}

function requestLine(
  requestId: number,
  operation: string,
  buildDigest: string,
  payload: Readonly<Record<string, unknown>> = {},
  sessionId?: string,
): string {
  return JSON.stringify(requestEnvelope(requestId, operation, buildDigest, payload, sessionId));
}

function requestEnvelope(
  requestId: number | string,
  operation: string,
  buildDigest: string,
  payload: Readonly<Record<string, unknown>> = {},
  sessionId?: string,
): Readonly<Record<string, unknown>> {
  return {
    ...payload,
    requestId: String(requestId),
    op: operation,
    protocol: "sytui-native-test",
    protocolRevision: HELPER_PROTOCOL_REVISION,
    buildDigest,
    ...(sessionId === undefined ? {} : { sessionId, sessionGeneration: sessionId }),
  };
}

function runHelper(
  artifact: HelperArtifact,
  campaigns: readonly (readonly Readonly<{
    readonly bytes: Uint8Array;
    readonly context: NativeCommitContext;
  }>[])[],
  label: string,
): { readonly excludedMicros: number; readonly responses: readonly HelperResponse[] } {
  const lines: string[] = [];
  let requestId = 1;
  for (const [campaignIndex, batches] of campaigns.entries()) {
    const sessionId = String(campaignIndex + 1);
    lines.push(requestLine(requestId, "create", artifact.buildDigest));
    requestId += 1;
    lines.push(requestLine(requestId, "evidence.receipt", artifact.buildDigest, {}, sessionId));
    requestId += 1;
    for (const batch of batches) {
      lines.push(
        requestLine(
          requestId,
          "commit",
          artifact.buildDigest,
          {
            awaitCompletion: true,
            bytes: [...batch.bytes],
            compactEvidence: true,
            context: { ...batch.context, sessionGeneration: sessionId },
          },
          sessionId,
        ),
      );
      requestId += 1;
    }
    lines.push(requestLine(requestId, "dispose", artifact.buildDigest, {}, sessionId));
    requestId += 1;
  }
  const started = performance.now();
  const child = spawnSync(artifact.path, [], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
    input: `${lines.join("\n")}\n`,
    maxBuffer: MAX_HELPER_OUTPUT,
    timeout: HELPER_TIMEOUT_MS,
  });
  const excludedMicros = Math.max(0, Math.round((performance.now() - started) * 1_000));
  if (child.error !== undefined || child.status !== 0) {
    if (child.error?.message.includes("ETIMEDOUT") === true) {
      return unavailable(`native worker helper timed out during ${label}`);
    }
    const detail =
      child.error?.message ??
      (child.stderr.trim() === "" ? `exit ${String(child.status)}` : child.stderr.trim());
    return unavailable(`native worker helper failed during ${label} (${detail})`);
  }
  const output = child.stdout
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.length > 0);
  if (output.length !== lines.length + 1) {
    return unavailable("native worker helper returned an incomplete response stream");
  }
  const handshakeLine = output[0];
  if (handshakeLine === undefined) return unavailable("native worker helper handshake is missing");
  const handshake = record(JSON.parse(handshakeLine) as unknown, "helper handshake");
  if (
    handshake.kind !== "ready" ||
    record(handshake.artifact, "helper handshake artifact").digest !== artifact.artifactHash ||
    handshake.buildDigest !== artifact.buildDigest
  ) {
    return unavailable("native worker helper handshake does not match provenance");
  }
  const responses = Object.freeze(
    output.slice(1).map((line, index) => {
      const response = record(JSON.parse(line) as unknown, "helper response");
      const responseId = requiredString(response.requestId, "helper response ID");
      const expectedRequestId = String(index + 1);
      if (responseId !== expectedRequestId) {
        return invalid(
          `native worker helper response ID mismatch (expected ${expectedRequestId}, received ${responseId})`,
        );
      }
      return Object.freeze({
        error: response.error,
        ok: requiredBoolean(response.ok, "response status"),
        result: response.result,
        requestId: responseId,
      });
    }),
  );
  return Object.freeze({ excludedMicros, responses });
}

function success(response: HelperResponse, label: string): HelperRecord {
  if (!response.ok) {
    const error = record(response.error, `${label} error`);
    const detail = typeof error.message === "string" ? error.message : "unknown error";
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native worker ${label} failed: ${detail}`,
    );
  }
  return record(response.result, `${label} result`);
}

function responseAt(
  responses: readonly HelperResponse[],
  index: number,
  label: string,
): HelperResponse {
  const response = responses[index];
  if (response === undefined) return invalid(`native worker ${label} response is missing`);
  return response;
}

function compactGeometry(value: unknown): CompactGeometry {
  const geometry = record(value, "geometry");
  return Object.freeze({
    cellsScanned: requiredCount(geometry.cellsScanned, "geometry cells scanned"),
    geometryHash: requiredString(geometry.geometryHash, "geometry hash"),
    hitRegionCount: requiredCount(geometry.hitRegionCount, "geometry hit-region count"),
    placementCount: requiredCount(geometry.placementCount, "geometry placement count"),
    visiblePlacementCount: requiredCount(
      geometry.visiblePlacementCount,
      "geometry visible placement count",
    ),
  });
}

function compactApplied(value: unknown): CompactAppliedCommit {
  const applied = record(value, "applied commit");
  const frame = applied.frame;
  if (frame !== null && typeof frame !== "string") return invalid("native worker frame is invalid");
  const nativeFrameHash = applied.nativeFrameHash;
  if (nativeFrameHash !== null && typeof nativeFrameHash !== "string") {
    return invalid("native worker native frame hash is invalid");
  }
  return Object.freeze({
    columns: requiredCount(applied.columns, "applied columns"),
    frame,
    geometry: compactGeometry(applied.geometry),
    nativeFrameHash,
    rootEpoch: requiredString(applied.rootEpoch, "applied root epoch"),
    rows: requiredCount(applied.rows, "applied rows"),
    sceneRevision: requiredString(applied.sceneRevision, "applied scene revision"),
    sessionGeneration: requiredString(applied.sessionGeneration, "applied session generation"),
    transaction: requiredString(applied.transaction, "applied transaction"),
  });
}

function compactEvent(value: unknown): CompactEvent {
  const event = record(value, "event");
  return Object.freeze({
    applied: compactApplied(event.applied),
    kind: requiredString(event.kind, "event kind"),
    nodeCount: requiredCount(event.nodeCount, "event node count"),
    transaction: requiredString(event.transaction, "event transaction"),
  });
}

export function workerPhases(value: unknown): NativeWorkerPhases {
  const phases = record(value, "worker phases");
  const phaseValues = {
    acceptedMutationMicros: requiredCount(phases.acceptedMutationMicros, "accepted mutation phase"),
    compositionDamageOutputMicros: requiredCount(
      phases.compositionDamageOutputMicros,
      "composition damage output phase",
    ),
    queuePublicationMicros: requiredCount(phases.queuePublicationMicros, "queue publication phase"),
    readySignalingMicros: requiredCount(phases.readySignalingMicros, "ready signaling phase"),
    styleLayoutMicros: requiredCount(phases.styleLayoutMicros, "style layout phase"),
    totalMicros: requiredCount(phases.totalMicros, "worker phase total"),
  };
  const total =
    phaseValues.acceptedMutationMicros +
    phaseValues.styleLayoutMicros +
    phaseValues.compositionDamageOutputMicros +
    phaseValues.queuePublicationMicros +
    phaseValues.readySignalingMicros;
  if (phaseValues.totalMicros !== total)
    return invalid("native worker phase total is inconsistent");
  const candidates: readonly [NativeWorkerPhase, number][] = [
    ["accepted-mutation", phaseValues.acceptedMutationMicros],
    ["style-layout", phaseValues.styleLayoutMicros],
    ["composition-damage-output", phaseValues.compositionDamageOutputMicros],
    ["queue-publication", phaseValues.queuePublicationMicros],
    ["ready-signaling", phaseValues.readySignalingMicros],
  ];
  const dominant = candidates.reduce((current, candidate) =>
    candidate[1] > current[1] ? candidate : current,
  );
  if (phases.dominantSubphase !== dominant[0] || phases.dominantMicros !== dominant[1]) {
    return invalid("native worker dominant phase is inconsistent");
  }
  return Object.freeze({
    ...phaseValues,
    dominantMicros: dominant[1],
    dominantSubphase: dominant[0],
  });
}

export function readinessCounters(value: unknown): NativeWorkerReadinessCounters {
  const readiness = record(value, "readiness receipt");
  return Object.freeze({
    drainBatchCount: requiredCount(readiness.drainBatchCount, "drain batch count"),
    drainDecodeCount: requiredCount(readiness.drainDecodeCount, "drain decode count"),
    drainEventCount: requiredCount(readiness.drainEventCount, "drain event count"),
    firstReadyEdgeCount: requiredCount(readiness.firstReadyEdgeCount, "first-ready edge count"),
    readinessReadCount: requiredCount(readiness.readinessReadCount, "readiness read count"),
    workerReadyPublicationCount: requiredCount(
      readiness.workerReadyPublicationCount,
      "worker-ready publication count",
    ),
  });
}

function workerPhasesJson(phases: NativeWorkerPhases): JsonObject {
  return {
    acceptedMutationMicros: phases.acceptedMutationMicros,
    compositionDamageOutputMicros: phases.compositionDamageOutputMicros,
    dominantMicros: phases.dominantMicros,
    dominantSubphase: phases.dominantSubphase,
    queuePublicationMicros: phases.queuePublicationMicros,
    readySignalingMicros: phases.readySignalingMicros,
    styleLayoutMicros: phases.styleLayoutMicros,
    totalMicros: phases.totalMicros,
  };
}

function workerCountersJson(counters: NativeWorkerReadinessCounters): JsonObject {
  return {
    drainBatchCount: counters.drainBatchCount,
    drainDecodeCount: counters.drainDecodeCount,
    drainEventCount: counters.drainEventCount,
    firstReadyEdgeCount: counters.firstReadyEdgeCount,
    readinessReadCount: counters.readinessReadCount,
    workerReadyPublicationCount: counters.workerReadyPublicationCount,
  };
}

function workerHashesJson(hashes: NativeWorkerHashes): JsonObject {
  return {
    artifactHash: hashes.artifactHash,
    frameHash: hashes.frameHash,
    geometryHash: hashes.geometryHash,
    semanticHash: hashes.semanticHash,
  };
}

function workerCommitJson(commit: NativeWorkerCommitEvidence): JsonObject {
  return {
    counters: workerCountersJson(commit.counters),
    fingerprint: commit.fingerprint,
    hashes: workerHashesJson(commit.hashes),
    nodeCount: commit.nodeCount,
    transaction: commit.transaction,
    workerPhases: workerPhasesJson(commit.workerPhases),
  };
}

export function workerStreamCommitJson(commit: NativeWorkerCommitEvidence): JsonObject {
  return {
    counters: workerCountersJson(commit.counters),
    fingerprint: commit.fingerprint,
    hashes: workerHashesJson(commit.hashes),
    nodeCount: commit.nodeCount,
    transaction: commit.transaction,
  };
}

function outputReceipt(value: unknown): NativeWorkloadOutputReceipt | null {
  if (value === null) return null;
  const output = record(value, "output receipt");
  return Object.freeze({
    bytes: requiredCount(output.bytes, "output byte count"),
    chunks: requiredCount(output.chunks, "output chunk count"),
    frame: requiredString(output.frame, "output frame"),
    rootEpoch: requiredString(output.rootEpoch, "output root epoch"),
    total: requiredCount(output.total, "output total"),
    transaction: requiredString(output.transaction, "output transaction"),
  });
}

function helperCommit(
  response: HelperResponse,
  artifactHash: string,
): { readonly commit: NativeWorkloadCommit; readonly evidence: NativeWorkerCommitEvidence } {
  const result = success(response, "completion");
  const acknowledgement = record(result.acknowledgement, "acknowledgement");
  const event = compactEvent(result.event);
  const readiness = readinessCounters(result.readiness);
  const phases = workerPhases(result.workerPhases);
  const output = outputReceipt(result.output);
  const transaction = requiredString(acknowledgement.transaction, "transaction");
  if (!requiredBoolean(acknowledgement.accepted, "accepted") || event.transaction !== transaction) {
    return invalid("native worker completion acknowledgement is inconsistent");
  }
  if (event.applied.transaction !== transaction) {
    return invalid("native worker applied transaction is inconsistent");
  }
  if (readiness.firstReadyEdgeCount !== 1 || readiness.workerReadyPublicationCount !== 1) {
    return invalid("native worker readiness counts are incomplete");
  }
  if (
    readiness.drainBatchCount !== 1 ||
    readiness.drainEventCount !== 1 ||
    readiness.drainDecodeCount !== 1
  ) {
    return invalid("native worker drain counts are incomplete");
  }
  if (
    output !== null &&
    (output.transaction !== transaction || output.rootEpoch !== event.applied.rootEpoch)
  ) {
    return invalid("native worker output receipt is inconsistent");
  }
  const frameHash = event.applied.nativeFrameHash;
  const semanticHash = sha256Text(
    serializeCanonicalJson({
      frameHash,
      geometryHash: event.applied.geometry.geometryHash,
      nodeCount: event.nodeCount,
      transaction,
    }),
  );
  const fingerprint = sha256Text(
    serializeCanonicalJson({
      counters: {
        drainBatchCount: readiness.drainBatchCount,
        drainDecodeCount: readiness.drainDecodeCount,
        drainEventCount: readiness.drainEventCount,
        firstReadyEdgeCount: readiness.firstReadyEdgeCount,
        workerReadyPublicationCount: readiness.workerReadyPublicationCount,
      },
      frameHash,
      geometryHash: event.applied.geometry.geometryHash,
      nodeCount: event.nodeCount,
      transaction,
    }),
  );
  const hashes = Object.freeze({
    artifactHash,
    frameHash,
    geometryHash: event.applied.geometry.geometryHash,
    semanticHash,
  });
  const evidence = Object.freeze({
    counters: readiness,
    fingerprint,
    hashes,
    nodeCount: event.nodeCount,
    transaction,
    workerPhases: phases,
  });
  const applied: NativeAppliedCommit = {
    columns: event.applied.columns,
    frame: event.applied.frame ?? undefined,
    geometry: {
      geometryHash: event.applied.geometry.geometryHash,
      hitRegions: [],
      placements: [],
    },
    rootEpoch: event.applied.rootEpoch,
    rows: event.applied.rows,
    sceneRevision: event.applied.sceneRevision,
    sessionGeneration: event.applied.sessionGeneration,
    transaction,
  };
  const commit = Object.freeze({
    acknowledgement: {
      accepted: true,
      queued: requiredCount(acknowledgement.queued, "queued count"),
      transaction,
      woke: requiredBoolean(acknowledgement.woke, "woke flag"),
    },
    applied,
    geometrySummary: Object.freeze({
      cellsScanned: event.applied.geometry.cellsScanned,
      hitRegionCount: event.applied.geometry.hitRegionCount,
      placementCount: event.applied.geometry.placementCount,
      visiblePlacementCount: event.applied.geometry.visiblePlacementCount,
    }),
    nativeFrameHash: frameHash,
    nodeCount: event.nodeCount,
    output,
    workerEvidence: evidence,
  }) as NativeWorkloadCommit;
  return Object.freeze({ commit, evidence });
}

export function createNativeWorkerEvidence(
  artifactHash: string,
  buildDigest: string,
  commits: readonly NativeWorkerCommitEvidence[],
  campaignOverheadMicros = 0,
): JsonObject {
  const totals = {
    acceptedMutationMicros: 0,
    compositionDamageOutputMicros: 0,
    queuePublicationMicros: 0,
    readySignalingMicros: 0,
    styleLayoutMicros: 0,
    totalMicros: 0,
  };
  const counters = {
    drainBatchCount: 0,
    drainDecodeCount: 0,
    drainEventCount: 0,
    firstReadyEdgeCount: 0,
    readinessReadCount: 0,
    workerReadyPublicationCount: 0,
  };
  for (const commit of commits) {
    for (const key of WORKER_TOTAL_KEYS) {
      totals[key] += commit.workerPhases[key];
    }
    for (const key of WORKER_COUNTER_KEYS) {
      counters[key] += commit.counters[key];
    }
  }
  const candidates: readonly [NativeWorkerPhase, number][] = [
    ["accepted-mutation", totals.acceptedMutationMicros],
    ["style-layout", totals.styleLayoutMicros],
    ["composition-damage-output", totals.compositionDamageOutputMicros],
    ["queue-publication", totals.queuePublicationMicros],
    ["ready-signaling", totals.readySignalingMicros],
  ];
  const dominant = candidates.reduce((current, candidate) =>
    candidate[1] > current[1] ? candidate : current,
  );
  const fingerprint = sha256Text(
    serializeCanonicalJson(commits.map((commit) => commit.fingerprint)),
  );
  const streamHash = sha256Text(
    serializeCanonicalJson({
      artifactHash,
      commits: commits.map(workerStreamCommitJson),
    }),
  );
  return {
    artifactHash,
    buildDigest,
    campaignOverheadMicros,
    commits: commits.map(workerCommitJson),
    schema: NATIVE_WORKER_COMPLETION_SCHEMA,
    streamHash,
    summary: {
      counters: workerCountersJson(counters),
      dominantMicros: dominant[1],
      dominantSubphase: dominant[0],
      fingerprint,
      totalMicros: totals.totalMicros,
      totals: {
        acceptedMutationMicros: totals.acceptedMutationMicros,
        compositionDamageOutputMicros: totals.compositionDamageOutputMicros,
        queuePublicationMicros: totals.queuePublicationMicros,
        readySignalingMicros: totals.readySignalingMicros,
        styleLayoutMicros: totals.styleLayoutMicros,
        totalMicros: totals.totalMicros,
      },
      commitCount: commits.length,
    },
  };
}

export function runAttestedNativeWorkerCampaign(
  campaigns: readonly (readonly Readonly<{
    readonly bytes: Uint8Array;
    readonly context: NativeCommitContext;
  }>[])[],
  label = "worker",
): readonly NativeWorkerScenario[] {
  if (campaigns.length === 0) return invalid("native worker campaign requires a scenario");
  if (campaigns.some((campaign) => campaign.length === 0)) {
    return invalid("native worker campaign contains an empty scenario");
  }
  const artifact = helperArtifact();
  const helperRun = runHelper(
    artifact,
    campaigns,
    `${label} campaign (${String(campaigns.length)} scenarios)`,
  );
  return buildWorkerScenarios(helperRun.responses, campaigns, artifact, helperRun.excludedMicros);
}

function buildWorkerScenarios(
  responses: readonly HelperResponse[],
  campaigns: readonly NativeWorkerCampaignInput[],
  artifact: HelperArtifact,
  excludedMicros: number,
): readonly NativeWorkerScenario[] {
  const scenarios: NativeWorkerScenario[] = [];
  let cursor = 0;
  let campaignIndex = 0;
  for (const batches of campaigns) {
    const create = success(responseAt(responses, cursor, "create"), "create");
    cursor += 1;
    requiredString(create.sessionId, "native worker helper session identity");
    success(responseAt(responses, cursor, "readiness probe"), "readiness probe");
    cursor += 1;
    const commits: NativeWorkloadCommit[] = [];
    const evidence: NativeWorkerCommitEvidence[] = [];
    for (let index = 0; index < batches.length; index += 1) {
      const item = helperCommit(responseAt(responses, cursor, "completion"), artifact.artifactHash);
      cursor += 1;
      commits.push(item.commit);
      evidence.push(item.evidence);
    }
    success(responseAt(responses, cursor, "dispose"), "dispose");
    cursor += 1;
    scenarios.push(
      Object.freeze({
        artifactHash: artifact.artifactHash,
        buildDigest: artifact.buildDigest,
        commits: Object.freeze(commits),
        evidence: createNativeWorkerEvidence(
          artifact.artifactHash,
          artifact.buildDigest,
          evidence,
          campaignIndex === 0 ? excludedMicros : 0,
        ),
        excludedMicros: campaignIndex === 0 ? excludedMicros : 0,
        workerEvidence: Object.freeze(evidence),
      }),
    );
    campaignIndex += 1;
  }
  if (cursor !== responses.length) return invalid("native worker helper returned extra responses");
  return Object.freeze(scenarios);
}

export function runAttestedNativeWorkerScenario(
  batches: readonly Readonly<{
    readonly bytes: Uint8Array;
    readonly context: NativeCommitContext;
  }>[],
): NativeWorkerScenario {
  const scenario = runAttestedNativeWorkerCampaign([batches])[0];
  if (scenario === undefined) return invalid("native worker scenario did not complete");
  return scenario;
}

export { validateNativeWorkerEvidence } from "./benchmarks-native-worker-evidence.ts";
