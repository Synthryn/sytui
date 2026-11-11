/* eslint-disable max-lines -- persistent transport protocol is isolated test support. */
import { Worker } from "node:worker_threads";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export class HelperFailure extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "HelperFailure";
    this.code = code;
  }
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

interface PersistentWorkerTransportHandle {
  readonly state: PersistentWorkerState;
  readonly transport: {
    readonly request: (
      envelope: Readonly<Record<string, unknown>>,
      label: string,
    ) => HelperResponse;
    readonly close: () => void;
  };
}

export interface HelperRecord {
  readonly [key: string]: unknown;
}

const SHA256 = /^[a-f0-9]{64}$/u;
const HELPER_TIMEOUT_MS = 120_000;
const HELPER_CLOSE_TIMEOUT_MS = 5_000;
const HELPER_CLOSE_RESPONSE_MARGIN_MS = 250;
const MAX_SYNC_RESPONSE_BYTES = 8 * 1024 * 1024;
const REPOSITORY_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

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
const SIGNAL_SETTLE_NS = BigInt(workerData.signalSettleMs ?? 50) * 1000000n;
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
  throw new HelperFailure("SYTUI_NATIVE_HELPER_INVALID", message);
}

function unavailable(message: string): never {
  throw new HelperFailure("SYTUI_NATIVE_HELPER_UNAVAILABLE", message);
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

function success(response: HelperResponse, label: string): HelperRecord {
  if (!response.ok) {
    const error = record(response.error, `${label} error`);
    throw new HelperFailure(
      "SYTUI_NATIVE_HELPER_UNAVAILABLE",
      `persistent helper ${label} failed: ${typeof error.message === "string" ? error.message : "unknown error"}`,
    );
  }
  return record(response.result, `${label} result`);
}

function requiredBoolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") return invalid(`native worker ${label} is invalid`);
  return value;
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
  stopFailure: HelperFailure | undefined;
  stopRequested: boolean;
  stopConfirmed: boolean;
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
      if (cause instanceof HelperFailure) throw cause;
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
    throw new HelperFailure(
      "SYTUI_NATIVE_HELPER_UNAVAILABLE",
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
      throw new HelperFailure(
        "SYTUI_NATIVE_HELPER_UNAVAILABLE",
        `persistent helper stop failed during ${requestId}: ${typeof error.message === "string" ? error.message : "unknown error"}`,
      );
    }
    if (
      !isRecord(response.result) ||
      response.result.exited !== true ||
      (force ? response.result.terminated !== true : response.result.shutdown !== true)
    ) {
      throw new HelperFailure(
        "SYTUI_NATIVE_HELPER_UNAVAILABLE",
        `persistent helper stop did not confirm worker and child exit during ${requestId}`,
      );
    }
    state.stopConfirmed = true;
    return true;
  } catch (cause: unknown) {
    const failure =
      cause instanceof HelperFailure
        ? cause
        : new HelperFailure(
            "SYTUI_NATIVE_HELPER_UNAVAILABLE",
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
    cause instanceof HelperFailure &&
    cause.code === "SYTUI_NATIVE_HELPER_UNAVAILABLE" &&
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
      state.stopFailure ??= new HelperFailure(
        "SYTUI_NATIVE_HELPER_UNAVAILABLE",
        `persistent worker termination failed (${cause instanceof Error ? cause.message : "unknown error"})`,
      );
      return undefined;
    },
  );
}

function terminatePersistentWorker(state: PersistentWorkerState): HelperFailure | undefined {
  if (state.terminated || state.terminationStarted) return undefined;
  let failure: HelperFailure | undefined;
  try {
    requestWorkerStop(state, "terminate", true);
  } catch (cause: unknown) {
    failure =
      cause instanceof HelperFailure
        ? cause
        : new HelperFailure(
            "SYTUI_NATIVE_HELPER_UNAVAILABLE",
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
      throw new HelperFailure(
        "SYTUI_NATIVE_HELPER_UNAVAILABLE",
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
