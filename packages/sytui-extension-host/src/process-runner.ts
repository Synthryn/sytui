import { spawn, type ChildProcess } from "node:child_process";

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
  createLinuxProcessCgroup,
  assignLinuxProcessCgroup,
  cleanupLinuxComponentRoot,
  createLinuxComponentRoot,
  darwinProcessEnvironment,
  nodePermissionArguments,
  processBoundaryAvailability,
  verifyLinuxProcessCgroupMembership,
  linuxMountIsolationCommand,
  linuxRuntimePaths,
  type ResidentMemoryAccounting,
  type ProcessBoundary,
} from "./process-boundary.ts";
import { COMPONENT_PROCESS_SOURCE } from "./process-source.ts";
import { SHARED_RESIDENT_MEMORY_MONITOR } from "./resident-memory-monitor.ts";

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
const IGNORE_PROCESS_ERROR = (): void => undefined;

export function observeProcessClose(
  closePromise: Promise<void>,
  timeoutMs: number,
): Promise<boolean> {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new RangeError("process close observation timeout must be non-negative");
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const settle = (observed: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(observed);
    };
    const timer = setTimeout(() => settle(false), timeoutMs);
    void closePromise.then(
      () => settle(true),
      () => settle(false),
    );
  });
}

export class ProcessComponentRunner implements ComponentRunner {
  readonly #process: ChildProcess;
  readonly #pending = new Map<number, PendingProcessCall>();
  readonly #messageBytes: number;
  readonly #outputBytes: number;
  readonly #memoryBytes: number;
  readonly #closePromise: Promise<void>;
  readonly #ready: Promise<void>;
  readonly #accounting: ResidentMemoryAccounting;
  readonly #killProcessGroup: boolean;
  readonly #cgroupPath: string | null;
  #cleanupRoot: (() => void) | null = null;
  #resolveReady: (() => void) | null = null;
  #rejectReady: ((cause: Error) => void) | null = null;
  #input = Buffer.alloc(0);
  #nextRequestId = 1;
  #terminated = false;
  #readyObserved = false;
  #terminationPromise: Promise<void> | null = null;
  #cleanupComplete = false;
  #cleanupFailure: Error | null = null;
  #clearTermination = (attempt: Promise<void>): void => {
    if (this.#terminationPromise === attempt) {
      this.#terminationPromise = null;
      this.#cleanupComplete = true;
      this.#cleanupFailure = null;
    }
  };
  #recordCleanupFailure = (cause: unknown): void => {
    this.#terminationPromise = null;
    this.#cleanupComplete = false;
    this.#cleanupFailure = toError(cause, "Failed to clean up Component artifact process");
  };
  #readyTimer: ReturnType<typeof setTimeout> | null = null;
  #releaseMemoryMonitor: (() => void) | null = null;
  #releaseCgroup: (() => void) | null = null;

  constructor(artifactBytes: string, options: ProcessRunnerOptions) {
    const boundary = processBoundaryAvailability();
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
    const spawned = spawnProcess(
      boundary.boundary,
      limits,
      options.stackBytes,
      options.memoryBytes,
    );
    this.#process = spawned.process;
    this.#cgroupPath = spawned.cgroupPath;
    this.#releaseCgroup = spawned.releaseCgroup;
    this.#cleanupRoot = spawned.cleanupRoot;
    this.#closePromise = new Promise<void>((resolve) => {
      this.#process.once("close", () => resolve());
    });
    attachErrorHandler(this.#process.stdin, (cause) => this.#fail(cause));
    attachErrorHandler(this.#process.stdout, (cause) => this.#fail(cause));
    attachErrorHandler(this.#process.stdio[3], (cause) => this.#fail(cause));
    attachErrorHandler(this.#process.stdio[4], (cause) => this.#fail(cause));
    this.#process.stdout?.on("data", (chunk: Buffer) => this.#receiveChunk(chunk));
    this.#process.on("error", (cause: Error) => this.#fail(cause));
    this.#process.on("close", (code, signal) => {
      this.#releaseMemoryMonitor?.();
      this.#releaseMemoryMonitor = null;
      this.#stopReadyTimer();
      if (!this.#terminated) {
        this.#fail(
          new Error(
            `Component artifact process exited unexpectedly (${String(code ?? signal ?? "unknown")})`,
          ),
        );
      }
    });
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
      this.#terminated = true;
      void this.#terminateProcess().catch(this.#recordCleanupFailure);
      throw new RangeError("Component artifact process configuration exceeded its frame limit");
    }
    const configStream = this.#process.stdio[3];
    if (configStream === null || typeof configStream === "string" || !isWritable(configStream)) {
      this.#terminated = true;
      void this.#terminateProcess().catch(this.#recordCleanupFailure);
      throw new Error("Component artifact process configuration channel is unavailable");
    }
    try {
      configStream.end(Buffer.from(config, "utf8"));
    } catch (cause: unknown) {
      this.#terminated = true;
      void this.#terminateProcess().catch(this.#recordCleanupFailure);
      throw cause;
    }
    const pid = this.#process.pid;
    if (pid === undefined) {
      this.#fail(new Error("Component artifact process has no process identifier"));
      throw new Error("Component artifact process has no process identifier");
    }
    this.#releaseMemoryMonitor = SHARED_RESIDENT_MEMORY_MONITOR.register(
      this.#accounting,
      pid,
      this.#memoryBytes,
      this.#cgroupPath,
      () => this.#fail(new Error("Component artifact process exceeded its memory limit")),
      (cause) => this.#fail(cause),
    );
    if (this.#releaseMemoryMonitor === null) {
      this.#fail(new Error("Component process memory monitor capacity is exhausted"));
      throw new Error("Component process memory monitor capacity is exhausted");
    }
    this.#readyTimer = setTimeout(() => {
      if (!this.#readyObserved) {
        this.#fail(new Error("Component artifact process did not reach its ready boundary"));
      }
    }, PROCESS_READY_TIMEOUT_MS);
    this.#readyTimer.unref();
  }

  start(request: ComponentRunnerStartRequest): Promise<unknown> {
    return this.#call({ operation: "start", request });
  }

  turn(request: ComponentRunnerTurnRequest): Promise<unknown> {
    return this.#call({ operation: "turn", request });
  }

  async stop(request: ComponentRunnerStopRequest): Promise<void> {
    let callFailure: Error | undefined;
    try {
      await this.#call({ operation: "stop", request });
    } catch (cause: unknown) {
      callFailure = cause instanceof Error ? cause : new Error("Component stop failed");
    }
    await this.#terminate();
    if (callFailure !== undefined) throw callFailure;
  }

  forceDispose(_request: ComponentRunnerStopRequest): Promise<void> {
    return this.#terminate();
  }

  async #call(request: ProcessRequest): Promise<unknown> {
    if (this.#terminated) throw new Error("Component artifact process is closed");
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
    const payload = Buffer.from(frame, "utf8");
    const packet = Buffer.allocUnsafe(payload.byteLength + 4);
    packet.writeUInt32BE(payload.byteLength, 0);
    payload.copy(packet, 4);
    const input = this.#process.stdin;
    if (input === null || input.destroyed || !input.writable) {
      throw new Error("Component artifact process input is closed");
    }
    if (!input.write(packet)) {
      input.once("error", (cause: Error) => this.#fail(cause));
    }
  }

  #receiveChunk(chunk: Buffer): void {
    if (this.#terminated) return;
    if (this.#input.byteLength + chunk.byteLength > this.#ipcLimit() + 4) {
      this.#protocolFailure();
      return;
    }
    this.#input = Buffer.concat([this.#input, chunk]);
    while (this.#input.byteLength >= 4) {
      const payloadBytes = this.#input.readUInt32BE(0);
      if (payloadBytes > this.#ipcLimit()) {
        this.#protocolFailure();
        return;
      }
      if (this.#input.byteLength < payloadBytes + 4) return;
      const payload = this.#input.subarray(4, payloadBytes + 4).toString("utf8");
      this.#input = this.#input.subarray(payloadBytes + 4);
      try {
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

  #fail(_cause: Error): void {
    if (this.#terminated) return;
    this.#terminated = true;
    this.#releaseMemoryMonitor?.();
    this.#releaseMemoryMonitor = null;
    this.#stopReadyTimer();
    const failure = new Error("Component artifact process failed");
    this.#rejectReady?.(failure);
    this.#resolveReady = null;
    this.#rejectReady = null;
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const call of pending) call.reject(failure);
    void this.#terminateProcess().catch(this.#recordCleanupFailure);
  }

  async #terminate(): Promise<void> {
    this.#terminated = true;
    this.#releaseMemoryMonitor?.();
    this.#releaseMemoryMonitor = null;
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
    if (this.#cgroupPath === null) return true;
    const pid = this.#process.pid;
    if (pid === undefined) return false;
    try {
      verifyLinuxProcessCgroupMembership(this.#cgroupPath, pid, true);
      return true;
    } catch {
      return false;
    }
  }

  #terminateProcess(): Promise<void> {
    if (this.#cleanupComplete) return Promise.resolve();
    if (this.#terminationPromise !== null) return this.#terminationPromise;
    const attempt = (async () => {
      const cleanupErrors: Error[] = [];
      this.#destroyProcessStreams(cleanupErrors);
      this.#signalProcess(cleanupErrors);

      let closeObserved = await observeProcessClose(
        this.#closePromise,
        PROCESS_CLOSE_OBSERVATION_MS,
      );
      if (!closeObserved) {
        this.#releaseProcessCgroup(cleanupErrors);
        this.#signalProcess(cleanupErrors);
        closeObserved = await observeProcessClose(this.#closePromise, PROCESS_CLOSE_OBSERVATION_MS);
      } else {
        this.#releaseProcessCgroup(cleanupErrors);
      }
      if (!closeObserved) {
        this.#signalProcess(cleanupErrors);
        closeObserved = await observeProcessClose(this.#closePromise, PROCESS_CLOSE_OBSERVATION_MS);
      }
      if (!closeObserved) {
        cleanupErrors.push(
          new Error(
            "Component artifact process close was not observed within the cleanup deadline",
          ),
        );
      }
      this.#releaseProcessCgroup(cleanupErrors);
      if (this.#cleanupRoot !== null) {
        try {
          this.#cleanupRoot();
          this.#cleanupRoot = null;
        } catch (cause: unknown) {
          cleanupErrors.push(toError(cause, "Failed to remove Component process mountpoint"));
        }
      }
      if (cleanupErrors.length > 0) {
        throw new AggregateError(cleanupErrors, "Component artifact process cleanup failed");
      }
    })();
    this.#terminationPromise = attempt;
    void attempt.then(() => this.#clearTermination(attempt), this.#recordCleanupFailure);
    return attempt;
  }

  #destroyProcessStreams(cleanupErrors: Error[]): void {
    const streams = [
      this.#process.stdin,
      this.#process.stdout,
      this.#process.stderr,
      this.#process.stdio[3],
      this.#process.stdio[4],
    ];
    for (const stream of streams) {
      if (stream === undefined || stream === null || typeof stream === "string") {
        continue;
      }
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
  return Object.freeze({
    maxOldGenerationMb,
    maxYoungGenerationMb,
    stackKilobytes: Math.min(
      MAX_PROCESS_RESOURCE_MB * 1024,
      Math.floor(options.stackBytes / BYTES_PER_KILOBYTE),
    ),
  });
}

export function processResourceProfileViolation(
  options: Pick<ProcessRunnerOptions, "memoryBytes" | "stackBytes">,
): ProcessResourceProfileViolation | null {
  if (options.memoryBytes < MIN_PROCESS_MEMORY_BYTES) {
    return Object.freeze({ field: "memoryBytes", minimumBytes: MIN_PROCESS_MEMORY_BYTES });
  }
  if (options.stackBytes < MIN_PROCESS_STACK_BYTES) {
    return Object.freeze({ field: "stackBytes", minimumBytes: MIN_PROCESS_STACK_BYTES });
  }
  return null;
}

interface SpawnedProcess {
  readonly process: ChildProcess;
  readonly cgroupPath: string | null;
  readonly releaseCgroup: (() => void) | null;
  readonly cleanupRoot: (() => void) | null;
}

function spawnProcess(
  boundary: ProcessBoundary,
  limits: {
    readonly maxOldGenerationMb: number;
    readonly maxYoungGenerationMb: number;
    readonly stackKilobytes: number;
  },
  stackBytes: number,
  memoryBytes: number,
): SpawnedProcess {
  const permissionArguments = nodePermissionArguments();
  if (permissionArguments === null) {
    throw new Error("Component process requires Node permission mode");
  }
  const nodeArguments = [
    `--max-old-space-size=${String(limits.maxOldGenerationMb)}`,
    `--max-semi-space-size=${String(limits.maxYoungGenerationMb)}`,
    `--stack-size=${String(limits.stackKilobytes)}`,
    ...permissionArguments,
    "--experimental-vm-modules",
    "--no-warnings",
    "--input-type=module",
    "-e",
    COMPONENT_PROCESS_SOURCE,
  ];
  const options = {
    cwd: "/",
    env: { NODE_NO_WARNINGS: "1" },
    stdio: ["pipe", "pipe", "ignore", "pipe"] as ["pipe", "pipe", "ignore", "pipe"],
    detached: boundary.kind === "linux-isolated-process",
    windowsHide: true,
  };
  if (boundary.kind === "darwin-sandbox") {
    return spawnDarwinProcess(boundary, nodeArguments, options, stackBytes);
  }
  return spawnLinuxProcess(boundary, nodeArguments, options, stackBytes, memoryBytes);
}

function spawnDarwinProcess(
  boundary: Extract<ProcessBoundary, { readonly kind: "darwin-sandbox" }>,
  nodeArguments: readonly string[],
  options: {
    readonly cwd: string;
    readonly env: { readonly NODE_NO_WARNINGS: string };
    readonly stdio: ["pipe", "pipe", "ignore", "pipe"];
    readonly detached: boolean;
    readonly windowsHide: boolean;
  },
  stackBytes: number,
): SpawnedProcess {
  const childProcess = spawn(
    boundary.executable,
    [
      "-p",
      boundary.profile,
      "/bin/sh",
      "-c",
      'ulimit -s "$1" || exit 125; shift; exec "$@"',
      "sytui-component-process",
      String(Math.floor(stackBytes / BYTES_PER_KILOBYTE)),
      boundary.nodeExecutable,
      ...nodeArguments,
    ],
    { ...options, env: darwinProcessEnvironment() },
  );
  containProcessErrors(childProcess);
  return {
    process: childProcess,
    cgroupPath: null,
    releaseCgroup: null,
    cleanupRoot: null,
  };
}

function spawnLinuxProcess(
  boundary: Extract<ProcessBoundary, { readonly kind: "linux-isolated-process" }>,
  nodeArguments: readonly string[],
  options: {
    readonly cwd: string;
    readonly env: { readonly NODE_NO_WARNINGS: string };
    readonly stdio: ["pipe", "pipe", "ignore", "pipe"];
    readonly detached: boolean;
    readonly windowsHide: boolean;
  },
  stackBytes: number,
  memoryBytes: number,
): SpawnedProcess {
  const cgroup = createLinuxProcessCgroup(boundary, memoryBytes);
  let cleanupRoot: (() => void) | null = null;
  let childProcess: ChildProcess | null = null;
  try {
    const rootPath = createLinuxComponentRoot();
    cleanupRoot = (): void => cleanupLinuxComponentRoot(rootPath);
    childProcess = spawn(
      "/bin/sh",
      linuxLauncherArguments(boundary, nodeArguments, stackBytes, rootPath),
      {
        ...options,
        stdio: ["pipe", "pipe", "ignore", "pipe", "pipe"] as [
          "pipe",
          "pipe",
          "ignore",
          "pipe",
          "pipe",
        ],
      },
    );
    containProcessErrors(childProcess);
    const pid = childProcess.pid;
    if (pid === undefined) throw new Error("Component artifact process has no process identifier");
    assignLinuxProcessCgroup(cgroup.path, pid);
    verifyLinuxProcessCgroupMembership(cgroup.path, pid);
    const admission = childProcess.stdio[4];
    if (admission === null || typeof admission === "string" || !isWritable(admission)) {
      throw new Error("Component artifact process admission channel is unavailable");
    }
    admission.end("sytui-admit\n");
    return {
      process: childProcess,
      cgroupPath: cgroup.path,
      releaseCgroup: cgroup.release,
      cleanupRoot,
    };
  } catch (cause: unknown) {
    const cleanupErrors: Error[] = [];
    if (childProcess !== null) {
      childProcess.stdio[4]?.destroy();
      try {
        killLinuxProcessGroup(childProcess);
      } catch (cleanupCause: unknown) {
        cleanupErrors.push(toError(cleanupCause, "Failed to terminate Component process startup"));
      }
    }
    try {
      cgroup.release();
    } catch (cleanupCause: unknown) {
      cleanupErrors.push(toError(cleanupCause, "Failed to release Component process cgroup"));
    }
    if (cleanupRoot !== null) {
      try {
        cleanupRoot();
      } catch (cleanupCause: unknown) {
        cleanupErrors.push(toError(cleanupCause, "Failed to remove Component process mountpoint"));
      }
    }
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [cause, ...cleanupErrors],
        "Component process startup cleanup failed",
        { cause },
      );
    }
    throw cause;
  }
}

function linuxLauncherArguments(
  boundary: Extract<ProcessBoundary, { readonly kind: "linux-isolated-process" }>,
  nodeArguments: readonly string[],
  stackBytes: number,
  rootPath: string,
): readonly string[] {
  return [
    "-c",
    'IFS= read -r admission <&4 || exit 125; [ "$admission" = sytui-admit ] || exit 125; exec "$@"',
    "sytui-component-launcher",
    boundary.executable,
    "--user",
    "--map-root-user",
    "--mount",
    "--pid",
    "--fork",
    "--net",
    "--ipc",
    "--cgroup",
    "--kill-child",
    "--",
    "/bin/sh",
    "-c",
    linuxMountIsolationCommand(
      'ulimit -s "$1" || exit 125; shift; exec "$@"',
      linuxRuntimePaths(boundary.nodeExecutable),
      rootPath,
    ),
    "sytui-component-process",
    String(Math.floor(stackBytes / BYTES_PER_KILOBYTE)),
    boundary.nodeExecutable,
    ...nodeArguments,
  ];
}

function killLinuxProcessGroup(childProcess: ChildProcess): void {
  const pid = childProcess.pid;
  if (pid === undefined) throw new Error("Component artifact process has no process identifier");
  try {
    process.kill(-pid, "SIGKILL");
  } catch (cause: unknown) {
    if (!isErrno(cause, "ESRCH") && !isErrno(cause, "ENOENT")) throw cause;
  }
}

function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}

function toError(cause: unknown, fallback: string): Error {
  return cause instanceof Error ? cause : new Error(fallback, { cause });
}

interface ErrorEventEmitter {
  on(event: "error", listener: (cause: Error) => void): unknown;
}

function attachErrorHandler(value: unknown, handler: (cause: Error) => void): void {
  if (isErrorEventEmitter(value)) value.on("error", handler);
}

function containProcessErrors(childProcess: ChildProcess): void {
  attachErrorHandler(childProcess, IGNORE_PROCESS_ERROR);
  childProcess.stdio.forEach((stream) => attachErrorHandler(stream, IGNORE_PROCESS_ERROR));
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
