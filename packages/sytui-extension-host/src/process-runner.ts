import { type ChildProcess } from "node:child_process";

import {
  ComponentRunnerBoundaryError,
  MAX_COMPONENT_ARTIFACT_BYTES,
  type ComponentRunner,
  type ComponentRunnerStartRequest,
  type ComponentRunnerStopRequest,
  type ComponentRunnerTurnRequest,
} from "./contracts.ts";
import { boundedJsonFrame, encodedByteLength } from "./bounded-json.ts";
import {
  trustedProcessBoundaryAvailability,
  verifyLinuxProcessNodeWorkerIdentity,
  verifyLinuxProcessCgroupMembership,
  type ResidentMemoryAccounting,
} from "./process-boundary.ts";
import {
  ProcessLaunchError,
  killLinuxProcessGroup,
  spawnProcess,
  type ConfigurationFdOwner,
} from "./process-launcher.ts";
import {
  verifyDarwinNodeWorkerProcessIdentity,
  verifyNodeWorkerProcessIdentity,
  type NodeWorkerIdentity,
} from "./process-permission.ts";
import {
  SHARED_RESIDENT_MEMORY_MONITOR,
  type ResidentMemoryMonitorReservation,
} from "./resident-memory-monitor.ts";
import {
  concatBytes,
  copyBytes,
  decodeUtf8,
  emptyBytes,
  encodeUtf8,
  lengthPrefixedUtf8,
  readUint32Be,
} from "./trusted-bytes.ts";
import {
  createProcessCloseObservation,
  observeProcessClose,
  observeProcessExit,
  processPidExitError,
} from "./process-observation.ts";
import { aggregateErrorCauses, toError } from "./process-runner-errors.ts";

export { observeProcessClose } from "./process-observation.ts";

export { processBoundaryAvailability } from "./process-boundary.ts";
export type { ProcessBoundaryAvailability } from "./process-boundary.ts";

export interface ProcessRunnerOptions {
  readonly allowedImports: readonly string[];
  /** Total process/descendant memory ceiling enforced by the process boundary. */
  readonly memoryBytes: number;
  /** V8 stack limit, plus a POSIX process stack limit where available. */
  readonly stackBytes: number;
  readonly messageBytes: number;
  readonly outputBytes: number;
}

type ProcessOperation = "start" | "turn" | "stop";

interface ProcessRequest {
  readonly operation: ProcessOperation;
  readonly request: unknown;
}

interface PendingProcessCall {
  readonly operation: ProcessOperation;
  readonly outputLimit: number;
  readonly resolve: (value: unknown) => void;
  readonly reject: (cause: Error) => void;
}

interface ProcessResourceProfileViolation {
  readonly field: "memoryBytes" | "stackBytes";
  readonly minimumBytes: number;
}

const BYTES_PER_MEGABYTE = 1_048_576;
const BYTES_PER_KILOBYTE = 1_024;
const MIN_PROCESS_MEMORY_BYTES = 64 * BYTES_PER_MEGABYTE;
const MIN_PROCESS_STACK_BYTES = BYTES_PER_MEGABYTE;
const MAX_PROCESS_RESOURCE_MB = 4096;
const PROCESS_READY_TIMEOUT_MS = 2_000;
const PROCESS_CLOSE_OBSERVATION_MS = 500;
const PROCESS_CONFIG_BYTES = 2 * MAX_COMPONENT_ARTIFACT_BYTES;
const PROCESS_FRAME_OVERHEAD_BYTES = 4 * 1024;

export class ProcessComponentRunner implements ComponentRunner {
  readonly #process: ChildProcess;
  readonly #pending = new Map<number, PendingProcessCall>();
  readonly #messageBytes: number;
  readonly #outputBytes: number;
  readonly #memoryBytes: number;
  readonly #closePromise: Promise<void>;
  readonly #ready: Promise<void>;
  readonly #accounting: ResidentMemoryAccounting;
  readonly #nodeIdentity: NodeWorkerIdentity;
  readonly #killProcessGroup: boolean;
  readonly #cgroupPath: string | null;
  #cleanupRoot: (() => void) | null = null;
  #configurationFdOwner: ConfigurationFdOwner | null = null;
  #resolveReady: (() => void) | null = null;
  #rejectReady: ((cause: Error) => void) | null = null;
  #input = emptyBytes();
  #nextRequestId = 1;
  #terminated = false;
  #readyObserved = false;
  #terminationPromise: Promise<void> | null = null;
  #cleanupComplete = false;
  #cleanupFailure: Error | null = null;
  #startupFailure: Error | null = null;
  #startupCleanup: Promise<void> | null = null;
  #startupCleanupError: Error | null = null;
  #clearTermination = (attempt: Promise<void>): void => {
    if (this.#terminationPromise === attempt) {
      this.#terminationPromise = null;
      this.#cleanupComplete = true;
      this.#cleanupFailure = null;
      this.#releaseProcessResources();
    }
  };
  #recordCleanupFailure = (cause: unknown): void => {
    this.#terminationPromise = null;
    this.#cleanupComplete = false;
    this.#cleanupFailure = toError(cause, "Failed to clean up Component artifact process");
  };
  #readyTimer: ReturnType<typeof setTimeout> | null = null;
  #releaseMemoryMonitor: (() => void) | null = null;
  #monitorReservation: ResidentMemoryMonitorReservation | null = null;
  #releaseCgroup: (() => void) | null = null;

  constructor(artifactBytes: string, options: ProcessRunnerOptions) {
    const boundary = trustedProcessBoundaryAvailability();
    if (!boundary.ok) throw new Error(boundary.reason);
    this.#accounting = boundary.boundary.accounting;
    this.#killProcessGroup = boundary.boundary.kind === "linux-isolated-process";
    const limits = processResourceLimits(options);
    this.#messageBytes = options.messageBytes;
    this.#outputBytes = options.outputBytes;
    this.#memoryBytes = options.memoryBytes;
    this.#ready = new Promise<void>((resolve, reject) => {
      this.#resolveReady = resolve;
      this.#rejectReady = reject;
    });
    void this.#ready.catch(() => undefined);
    const config = boundedJsonFrame(
      {
        artifactBytes,
        allowedImports: options.allowedImports,
        memoryBytes: options.memoryBytes,
        stackBytes: options.stackBytes,
        messageBytes: options.messageBytes,
        outputBytes: options.outputBytes,
      },
      PROCESS_CONFIG_BYTES,
    );
    if (config === null) {
      throw new RangeError("Component artifact process configuration exceeded its frame limit");
    }
    const monitorReservation = SHARED_RESIDENT_MEMORY_MONITOR.reserve();
    if (monitorReservation === null) {
      throw new Error("Component process memory monitor capacity is exhausted");
    }
    let spawned: ReturnType<typeof spawnProcess>;
    let launchFailure: ProcessLaunchError | null = null;
    try {
      spawned = spawnProcess(
        boundary.boundary,
        limits,
        options.stackBytes,
        options.memoryBytes,
        config,
      );
    } catch (cause: unknown) {
      if (!(cause instanceof ProcessLaunchError)) {
        monitorReservation.release();
        throw cause;
      }
      launchFailure = cause;
      spawned = cause.spawned;
    }
    this.#monitorReservation = monitorReservation;
    this.#process = spawned.process;
    this.#nodeIdentity = spawned.nodeIdentity;
    this.#cgroupPath = spawned.cgroupPath;
    this.#releaseCgroup = spawned.releaseCgroup;
    this.#cleanupRoot = spawned.cleanupRoot;
    this.#configurationFdOwner = spawned.configurationFdOwner;
    const closeObservation = createProcessCloseObservation(this.#process);
    this.#closePromise = closeObservation.promise;
    try {
      closeObservation.attach();
      if (launchFailure !== null) this.#trackTermination(launchFailure.cleanup);
      attachErrorHandler(this.#process.stdin, (cause) => this.#fail(cause));
      attachErrorHandler(this.#process.stdout, (cause) => this.#fail(cause));
      attachErrorHandler(this.#process.stdio[3], (cause) => this.#fail(cause));
      attachErrorHandler(this.#process.stdio[4], (cause) => this.#fail(cause));
      this.#process.stdout?.on("data", (chunk: Uint8Array) => this.#receiveChunk(chunk));
      this.#process.stdout?.on("end", () => this.#protocolFailure());
      this.#process.stdout?.on("close", () => this.#protocolFailure());
      this.#process.on("error", (cause: Error) => this.#fail(cause));
      this.#process.on("close", (code, signal) => {
        this.#stopReadyTimer();
        if (!this.#terminated) {
          this.#fail(
            new Error(
              `Component artifact process exited unexpectedly (${String(code ?? signal ?? "unknown")})`,
            ),
          );
        }
      });
      if (launchFailure !== null) {
        this.#ownStartupFailure(launchFailure);
        return;
      }
      if (!spawned.configurationReady) {
        const configStream = spawned.configurationStream;
        if (configStream === null || !isWritable(configStream)) {
          this.#ownStartupFailure(
            new Error("Component artifact process configuration channel is unavailable"),
          );
          return;
        }
        configStream.end(encodeUtf8(config));
      }
      const pid = this.#process.pid;
      if (pid === undefined) {
        this.#ownStartupFailure(new Error("Component artifact process has no process identifier"));
        return;
      }
      this.#releaseMemoryMonitor = monitorReservation.attach(
        pid,
        this.#accounting,
        this.#memoryBytes,
        this.#cgroupPath,
        () => this.#fail(new Error("Component artifact process exceeded its memory limit")),
        (cause) => this.#fail(cause),
      );
      if (this.#releaseMemoryMonitor === null) {
        this.#ownStartupFailure(
          new Error("Component process memory monitor capacity is exhausted"),
        );
        return;
      }
      this.#monitorReservation = null;
      this.#armReadyTimer();
    } catch (cause: unknown) {
      this.#ownStartupFailure(cause);
    }
  }

  start(request: ComponentRunnerStartRequest): Promise<unknown> {
    return this.#call({ operation: "start", request });
  }

  turn(request: ComponentRunnerTurnRequest): Promise<unknown> {
    return this.#call({ operation: "turn", request });
  }

  async stop(request: ComponentRunnerStopRequest): Promise<void> {
    const alreadyTerminated = this.#terminated;
    let callFailure: Error | undefined;
    try {
      await this.#call({ operation: "stop", request });
    } catch (cause: unknown) {
      callFailure = cause instanceof Error ? cause : new Error("Component stop failed");
    }
    await this.#terminate();
    // A stale stop call cannot turn an already-acknowledged teardown into failure.
    if (callFailure !== undefined && !(alreadyTerminated && this.#cleanupComplete)) {
      throw callFailure;
    }
  }

  forceDispose(_request: ComponentRunnerStopRequest): Promise<void> {
    return this.#terminate();
  }

  #ownStartupFailure(cause: unknown): void {
    if (this.#startupFailure !== null) return;
    const failure = toError(cause, "Component artifact process failed during startup");
    this.#startupFailure = failure;
    this.#terminated = true;
    this.#stopReadyTimer();
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    const cleanup = this.#terminateProcess();
    this.#startupCleanup = cleanup;
    void cleanup.then(
      () => {
        if (this.#startupCleanup === cleanup) this.#startupCleanup = null;
        this.#startupCleanupError = null;
        this.#settleStartupFailure(failure, pending);
        return undefined;
      },
      (cleanupCause: unknown) => {
        if (this.#startupCleanup === cleanup) this.#startupCleanup = null;
        const cleanupError = this.#startupCleanupErrorFor(failure, cleanupCause);
        this.#settleStartupFailure(cleanupError, pending);
        return undefined;
      },
    );
  }

  async #awaitStartupFailure(): Promise<never> {
    const failure = this.#startupFailure;
    if (failure === null) {
      throw new Error("Component artifact process is closed", { cause: this.#cleanupFailure });
    }
    const cleanup = this.#startupCleanup;
    if (cleanup !== null) {
      try {
        await cleanup;
      } catch (cause: unknown) {
        throw this.#startupCleanupErrorFor(failure, cause);
      }
    }
    if (this.#startupCleanupError !== null) {
      throw this.#startupCleanupError;
    }
    throw failure;
  }

  #settleStartupFailure(failure: Error, pending: readonly PendingProcessCall[]): void {
    this.#rejectReady?.(failure);
    this.#resolveReady = null;
    this.#rejectReady = null;
    for (const call of pending) call.reject(failure);
  }

  #startupCleanupErrorFor(failure: Error, cause: unknown): Error {
    const cleanupCause = toError(cause, "Failed to clean up Component artifact process");
    const cleanupErrors =
      cleanupCause instanceof AggregateError ? aggregateErrorCauses(cleanupCause) : [cleanupCause];
    this.#startupCleanupError = new AggregateError(
      [failure, ...cleanupErrors],
      "Component process startup and cleanup failed",
      { cause: failure },
    );
    return this.#startupCleanupError;
  }

  async #call(request: ProcessRequest): Promise<unknown> {
    if (this.#terminated) {
      await this.#awaitStartupFailure();
      throw new Error("Component artifact process is closed", { cause: this.#startupFailure });
    }
    const frame = boundedJsonFrame(request.request, this.#messageBytes);
    if (frame === null) {
      throw new ComponentRunnerBoundaryError("input-limit", request.operation, this.#messageBytes);
    }
    await this.#ready;
    if (this.#terminated) throw new Error("Component artifact process is closed");
    const id = this.#nextRequestId;
    this.#nextRequestId += 1;
    return new Promise<unknown>((resolve, reject) => {
      this.#pending.set(id, {
        operation: request.operation,
        outputLimit: this.#outputBytes,
        resolve,
        reject,
      });
      try {
        this.#writeFrame({ id, operation: request.operation, requestFrame: frame });
      } catch (cause: unknown) {
        this.#pending.delete(id);
        reject(cause instanceof Error ? cause : new Error("Component request failed"));
      }
    });
  }

  #writeFrame(value: unknown): void {
    const frame = boundedJsonFrame(value, this.#ipcLimit());
    if (frame === null) throw new Error("Component artifact process frame exceeded its limit");
    const packet = lengthPrefixedUtf8(frame, this.#ipcLimit());
    if (packet === null) {
      throw new Error("Component artifact process frame exceeded its limit");
    }
    const input = this.#process.stdin;
    if (input === null || input.destroyed || !input.writable) {
      throw new Error("Component artifact process input is closed");
    }
    if (!input.write(packet)) {
      input.once("error", (cause: Error) => this.#fail(cause));
    }
  }

  #receiveChunk(chunk: Uint8Array): void {
    if (this.#terminated) return;
    if (this.#input.byteLength + chunk.byteLength > this.#ipcLimit() + 4) {
      this.#protocolFailure();
      return;
    }
    this.#input = concatBytes(this.#input, chunk);
    while (this.#input.byteLength >= 4) {
      const payloadBytes = readUint32Be(this.#input, 0);
      if (payloadBytes > this.#ipcLimit()) {
        this.#protocolFailure();
        return;
      }
      if (this.#input.byteLength < payloadBytes + 4) return;
      try {
        const payload = decodeUtf8(copyBytes(this.#input, 4, payloadBytes + 4));
        this.#input = copyBytes(this.#input, payloadBytes + 4);
        this.#receive(JSON.parse(payload) as unknown);
      } catch {
        this.#protocolFailure();
        return;
      }
    }
  }

  #receive(value: unknown): void {
    if (isObject(value) && value.kind === "ready") {
      if (this.#readyObserved || !hasExactKeys(value, ["kind"])) {
        this.#protocolFailure();
        return;
      }
      if (!this.#readyBoundaryIsContained()) {
        this.#protocolFailure();
        return;
      }
      this.#readyObserved = true;
      this.#stopReadyTimer();
      this.#resolveReady?.();
      this.#resolveReady = null;
      this.#rejectReady = null;
      return;
    }
    if (isObject(value) && value.kind === "resource-limit" && hasExactKeys(value, ["kind"])) {
      this.#fail(new Error("Component artifact process exceeded its memory limit"));
      return;
    }
    if (isObject(value) && value.kind === "fatal" && hasExactKeys(value, ["kind"])) {
      this.#fail(new Error("Component artifact process failed during startup"));
      return;
    }
    if (!isObject(value) || typeof value.id !== "number" || !Number.isSafeInteger(value.id)) {
      this.#protocolFailure();
      return;
    }
    const id = value.id;
    const pending = this.#pending.get(id);
    if (pending === undefined || typeof value.ok !== "boolean") {
      this.#protocolFailure();
      return;
    }
    this.#pending.delete(id);
    if (value.ok) {
      if (!hasExactKeys(value, ["frame", "id", "ok"]) || typeof value.frame !== "string") {
        pending.reject(new Error("Component artifact process protocol violation"));
        this.#protocolFailure();
        return;
      }
      if (encodedByteLength(value.frame) > pending.outputLimit) {
        pending.reject(
          new ComponentRunnerBoundaryError("output-limit", pending.operation, pending.outputLimit),
        );
        this.#protocolFailure();
        return;
      }
      try {
        pending.resolve(JSON.parse(value.frame) as unknown);
      } catch {
        pending.reject(new Error("Component artifact process protocol violation"));
        this.#protocolFailure();
      }
      return;
    }
    if (
      !hasExactKeys(value, ["id", "ok", "reason"]) ||
      (value.reason !== "output-limit" && value.reason !== "protocol" && value.reason !== "runner")
    ) {
      pending.reject(new Error("Component artifact process protocol violation"));
      this.#protocolFailure();
      return;
    }
    pending.reject(
      value.reason === "output-limit"
        ? new ComponentRunnerBoundaryError("output-limit", pending.operation, pending.outputLimit)
        : new Error("Component artifact runner failed"),
    );
    if (value.reason === "protocol") this.#protocolFailure();
  }

  #fail(cause: unknown): void {
    if (this.#terminated) return;
    if (!this.#readyObserved) {
      this.#ownStartupFailure(cause);
      return;
    }
    this.#terminated = true;
    this.#releaseMemoryMonitor?.();
    this.#releaseMemoryMonitor = null;
    this.#monitorReservation?.release();
    this.#monitorReservation = null;
    this.#stopReadyTimer();
    const failure = toError(cause, "Component artifact process failed");
    this.#rejectReady?.(failure);
    this.#resolveReady = null;
    this.#rejectReady = null;
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const call of pending) call.reject(failure);
    void this.#terminateProcess().catch(this.#recordCleanupFailure);
  }

  async #terminate(): Promise<void> {
    if (this.#startupFailure !== null) {
      const cleanup = this.#startupCleanup;
      if (cleanup !== null) {
        try {
          await cleanup;
        } catch (cause: unknown) {
          throw this.#startupCleanupErrorFor(this.#startupFailure, cause);
        }
      }
      if (this.#cleanupComplete) return;
      const retry = this.#terminateProcess();
      this.#startupCleanup = retry;
      try {
        await retry;
      } catch (cause: unknown) {
        if (this.#startupCleanup === retry) this.#startupCleanup = null;
        throw this.#startupCleanupErrorFor(this.#startupFailure, cause);
      }
      this.#startupCleanup = null;
      this.#startupCleanupError = null;
      return;
    }
    this.#terminated = true;
    this.#stopReadyTimer();
    const closed = new Error("Component artifact process is closed");
    this.#rejectReady?.(closed);
    this.#resolveReady = null;
    this.#rejectReady = null;
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const call of pending) call.reject(closed);
    try {
      await this.#terminateProcess();
    } catch (cause: unknown) {
      this.#recordCleanupFailure(cause);
      throw this.#cleanupFailure ?? new Error("Failed to clean up Component artifact process");
    }
  }

  #protocolFailure(): void {
    this.#fail(new Error("Component artifact process protocol violation"));
  }

  #readyBoundaryIsContained(): boolean {
    const pid = this.#process.pid;
    if (pid === undefined) return false;
    if (this.#cgroupPath === null) {
      return process.platform === "darwin"
        ? verifyDarwinNodeWorkerProcessIdentity(pid, this.#nodeIdentity)
        : process.platform !== "linux" || verifyNodeWorkerProcessIdentity(pid, this.#nodeIdentity);
    }
    try {
      verifyLinuxProcessCgroupMembership(this.#cgroupPath, pid, true);
      return verifyLinuxProcessNodeWorkerIdentity(this.#cgroupPath, this.#nodeIdentity);
    } catch {
      return false;
    }
  }

  #terminateProcess(): Promise<void> {
    if (this.#cleanupComplete) return Promise.resolve();
    if (this.#terminationPromise !== null) return this.#terminationPromise;
    const attempt = (async () => {
      const cleanupErrors: Error[] = [];
      this.#closeConfigurationFd(cleanupErrors);
      this.#destroyProcessStreams(cleanupErrors);
      this.#signalProcess(cleanupErrors);

      let closeObserved = await observeProcessClose(
        this.#closePromise,
        PROCESS_CLOSE_OBSERVATION_MS,
      );
      let pidExited = await observeProcessExit(this.#process.pid, 0);
      if (!closeObserved || !pidExited) {
        this.#releaseProcessCgroup(cleanupErrors);
        this.#signalProcess(cleanupErrors);
        closeObserved = await observeProcessClose(this.#closePromise, PROCESS_CLOSE_OBSERVATION_MS);
        pidExited = await observeProcessExit(this.#process.pid, PROCESS_CLOSE_OBSERVATION_MS);
      } else {
        this.#releaseProcessCgroup(cleanupErrors);
      }
      if (!closeObserved || !pidExited) {
        this.#signalProcess(cleanupErrors);
        closeObserved = await observeProcessClose(this.#closePromise, PROCESS_CLOSE_OBSERVATION_MS);
        pidExited = await observeProcessExit(this.#process.pid, PROCESS_CLOSE_OBSERVATION_MS);
      }
      if (!closeObserved) {
        cleanupErrors.push(
          new Error(
            "Component artifact process close was not observed within the cleanup deadline",
          ),
        );
      }
      if (!pidExited) cleanupErrors.push(processPidExitError());
      this.#releaseProcessCgroup(cleanupErrors);
      if (this.#cleanupRoot !== null) {
        try {
          this.#cleanupRoot();
          this.#cleanupRoot = null;
        } catch (cause: unknown) {
          cleanupErrors.push(toError(cause, "Failed to remove Component process mountpoint"));
        }
      }
      this.#releaseProcessResources(cleanupErrors);
      if (cleanupErrors.length > 0) {
        throw new AggregateError(cleanupErrors, "Component artifact process cleanup failed");
      }
    })();
    this.#trackTermination(attempt);
    return attempt;
  }

  #closeConfigurationFd(cleanupErrors: Error[]): void {
    const owner = this.#configurationFdOwner;
    if (owner === null) return;
    try {
      owner.close();
      this.#configurationFdOwner = null;
    } catch (cause: unknown) {
      cleanupErrors.push(toError(cause, "Component process configuration close failed"));
    }
  }

  #armReadyTimer(): void {
    this.#readyTimer = setTimeout(() => {
      if (!this.#readyObserved) {
        this.#fail(new Error("Component artifact process did not reach its ready boundary"));
      }
    }, PROCESS_READY_TIMEOUT_MS);
    this.#readyTimer.unref();
  }

  #trackTermination(attempt: Promise<void>): void {
    this.#terminationPromise = attempt;
    void attempt.then(() => this.#clearTermination(attempt), this.#recordCleanupFailure);
  }

  #destroyProcessStreams(cleanupErrors: Error[]): void {
    const streams = [
      this.#process.stdin,
      this.#process.stdout,
      this.#process.stderr,
      this.#process.stdio[3],
      this.#process.stdio[4],
      ...(this.#process.stdio as readonly unknown[]).slice(5, 6),
    ];
    for (const stream of streams) {
      if (!isDestroyable(stream)) continue;
      try {
        stream.destroy();
      } catch (cause: unknown) {
        if (!isErrno(cause, "ENOENT")) {
          cleanupErrors.push(toError(cause, "Failed to close Component process stream"));
        }
      }
    }
  }

  #signalProcess(cleanupErrors: Error[]): void {
    try {
      if (this.#killProcessGroup) {
        killLinuxProcessGroup(this.#process);
      } else if (
        !this.#process.killed &&
        this.#process.exitCode === null &&
        this.#process.signalCode === null &&
        !this.#process.kill("SIGKILL")
      ) {
        throw new Error("Component artifact process termination was not observed");
      }
    } catch (cause: unknown) {
      if (!isErrno(cause, "ESRCH") && !isErrno(cause, "ENOENT")) {
        cleanupErrors.push(toError(cause, "Failed to terminate Component artifact process"));
      }
    }
  }

  #releaseProcessCgroup(cleanupErrors: Error[]): void {
    if (this.#releaseCgroup === null) return;
    try {
      this.#releaseCgroup();
      this.#releaseCgroup = null;
    } catch (cause: unknown) {
      cleanupErrors.push(toError(cause, "Failed to release Component process cgroup"));
    }
  }

  #releaseProcessResources(cleanupErrors: Error[] = []): void {
    const releaseMemoryMonitor = this.#releaseMemoryMonitor;
    this.#releaseMemoryMonitor = null;
    if (releaseMemoryMonitor !== null) {
      try {
        releaseMemoryMonitor();
      } catch (cause: unknown) {
        cleanupErrors.push(toError(cause, "Failed to release Component process memory monitor"));
      }
    }
    const monitorReservation = this.#monitorReservation;
    this.#monitorReservation = null;
    if (monitorReservation !== null) {
      try {
        monitorReservation.release();
      } catch (cause: unknown) {
        cleanupErrors.push(
          toError(cause, "Failed to release Component process memory reservation"),
        );
      }
    }
  }

  #ipcLimit(): number {
    return Math.max(this.#messageBytes, this.#outputBytes) * 2 + PROCESS_FRAME_OVERHEAD_BYTES;
  }

  #stopReadyTimer(): void {
    if (this.#readyTimer !== null) {
      clearTimeout(this.#readyTimer);
      this.#readyTimer = null;
    }
  }
}

const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const REFLECT_APPLY = Reflect.apply;
type ProcessRunnerForceDispose = (
  this: ComponentRunner,
  request: ComponentRunnerStopRequest,
) => Promise<void>;
const PROCESS_RUNNER_FORCE_DISPOSE: ProcessRunnerForceDispose = (() => {
  const method: unknown = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(
    ProcessComponentRunner.prototype,
    "forceDispose",
  )?.value;
  if (!isProcessRunnerForceDispose(method)) {
    throw new TypeError("the process runner force disposer is unavailable");
  }
  return method;
})();

/** Dispose a process runner through the defining module's captured operation. */
export function disposeProcessComponentRunner(
  runner: ComponentRunner,
  request: ComponentRunnerStopRequest,
): Promise<void> {
  return REFLECT_APPLY(PROCESS_RUNNER_FORCE_DISPOSE, runner, [request]);
}

function isProcessRunnerForceDispose(value: unknown): value is ProcessRunnerForceDispose {
  return typeof value === "function";
}

function processResourceLimits(options: ProcessRunnerOptions): {
  readonly maxOldGenerationMb: number;
  readonly maxYoungGenerationMb: number;
  readonly stackKilobytes: number;
} {
  const violation = processResourceProfileViolation(options);
  if (violation !== null) {
    throw new RangeError(`process profile ${violation.field} is below the host minimum`);
  }
  const totalMemoryMb = Math.min(
    MAX_PROCESS_RESOURCE_MB,
    Math.floor(options.memoryBytes / BYTES_PER_MEGABYTE),
  );
  // Node's --max-semi-space-size applies to each of V8's three young
  // generation semi-spaces. Keep the worst-case heap below the admitted
  // process budget rather than treating one semi-space as the whole young
  // generation.
  const maxOldGenerationMb = Math.floor((totalMemoryMb * 3) / 4);
  const maxYoungGenerationMb = Math.max(1, Math.floor((totalMemoryMb - maxOldGenerationMb) / 3));
  return {
    maxOldGenerationMb,
    maxYoungGenerationMb,
    stackKilobytes: Math.min(
      MAX_PROCESS_RESOURCE_MB * 1024,
      Math.floor(options.stackBytes / BYTES_PER_KILOBYTE),
    ),
  };
}

export function processResourceProfileViolation(
  options: Pick<ProcessRunnerOptions, "memoryBytes" | "stackBytes">,
): ProcessResourceProfileViolation | null {
  if (options.memoryBytes < MIN_PROCESS_MEMORY_BYTES) {
    return { field: "memoryBytes", minimumBytes: MIN_PROCESS_MEMORY_BYTES };
  }
  if (options.stackBytes < MIN_PROCESS_STACK_BYTES) {
    return { field: "stackBytes", minimumBytes: MIN_PROCESS_STACK_BYTES };
  }
  return null;
}

function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}

interface ErrorEventEmitter {
  on(event: "error", listener: (cause: Error) => void): unknown;
}

function attachErrorHandler(value: unknown, handler: (cause: Error) => void): void {
  if (isErrorEventEmitter(value)) value.on("error", handler);
}

function isErrorEventEmitter(value: unknown): value is ErrorEventEmitter {
  return (
    typeof value === "object" && value !== null && "on" in value && typeof value.on === "function"
  );
}

function isWritable(value: unknown): value is NodeJS.WritableStream {
  return (
    typeof value === "object" && value !== null && "end" in value && typeof value.end === "function"
  );
}

interface Destroyable {
  destroy(): unknown;
}

function isDestroyable(value: unknown): value is Destroyable {
  return (
    typeof value === "object" &&
    value !== null &&
    "destroy" in value &&
    typeof value.destroy === "function"
  );
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(
  object: Readonly<Record<string, unknown>>,
  expected: readonly string[],
): boolean {
  return (
    Object.keys(object).length === expected.length &&
    expected.every((key) => Object.hasOwn(object, key))
  );
}
