import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmdirSync, unlinkSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";

import {
  assignLinuxProcessCgroup,
  cleanupLinuxComponentRoot,
  createLinuxComponentRoot,
  createLinuxProcessCgroup,
  linuxMountIsolationCommand,
  linuxRuntimePaths,
  verifyLinuxProcessCgroupMembership,
  type ProcessBoundary,
} from "./process-boundary.ts";
import { trustedDarwinProcessEnvironment } from "./darwin-process-boundary.ts";
import {
  openNodeWorkerExecutable,
  nodePermissionArgumentsForTrusted,
  type NodeWorkerIdentity,
} from "./process-permission.ts";
import { COMPONENT_PROCESS_SOURCE } from "./process-source.ts";
import { encodeUtf8 } from "./trusted-bytes.ts";

const BYTES_PER_KILOBYTE = 1_024;
const PROCESS_STARTUP_CLOSE_OBSERVATION_MS = 500;
const LINUX_NODE_EXECUTABLE_FD = 5;
const IGNORE_PROCESS_ERROR = (): void => undefined;

interface Destroyable {
  destroy(): unknown;
}

interface ProcessLaunchHooks {
  readonly useExtraConfigurationFd?: boolean;
  readonly writeConfiguration?: (
    fd: number,
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ) => number;
  readonly closeConfiguration?: (fd: number) => void;
  readonly destroyAdmission?: (stream: Destroyable) => void;
}

const DEFAULT_PROCESS_LAUNCH_HOOKS: ProcessLaunchHooks = {};

export interface ConfigurationFdOwner {
  close(): void;
}

function ownConfigurationFd(fd: number, hooks: ProcessLaunchHooks): ConfigurationFdOwner {
  let descriptor: number | null = fd;
  const close = hooks.closeConfiguration ?? closeSync;
  return {
    close(): void {
      if (descriptor === null) return;
      close(descriptor);
      descriptor = null;
    },
  };
}

export interface SpawnedProcess {
  readonly process: ChildProcess;
  readonly nodeExecutable: string;
  readonly nodeIdentity: NodeWorkerIdentity;
  readonly cgroupPath: string | null;
  readonly releaseCgroup: (() => void) | null;
  readonly cleanupRoot: (() => void) | null;
  readonly configurationStream: NodeJS.WritableStream | null;
  readonly configurationReady: boolean;
  readonly configurationFdOwner: ConfigurationFdOwner | null;
}

/** A post-spawn launch failure whose process remains owned by its caller. */
export class ProcessLaunchError extends AggregateError {
  readonly spawned: SpawnedProcess;
  readonly cleanup: Promise<void>;

  constructor(
    cause: unknown,
    cleanupErrors: readonly Error[],
    spawned: SpawnedProcess,
    cleanup: Promise<void>,
  ) {
    super([cause, ...cleanupErrors], "Component process startup cleanup failed", { cause });
    this.name = "ProcessLaunchError";
    this.spawned = spawned;
    this.cleanup = cleanup;
  }
}

interface ProcessResourceLimits {
  readonly maxOldGenerationMb: number;
  readonly maxYoungGenerationMb: number;
  readonly stackKilobytes: number;
}

export function openConfigurationFile(
  configuration: string,
  hooks: ProcessLaunchHooks = DEFAULT_PROCESS_LAUNCH_HOOKS,
): number {
  const directory = mkdtempSync(`${tmpdir()}/sytui-component-config-`);
  const path = `${directory}/configuration`;
  let fd: number | null = null;
  let unlinked = false;
  try {
    fd = openSync(path, "wx+", 0o600);
    const bytes = encodeUtf8(configuration);
    const write = hooks.writeConfiguration ?? writeSync;
    let offset = 0;
    while (offset < bytes.byteLength) {
      const written = write(fd, bytes, offset, bytes.byteLength - offset, offset);
      if (!Number.isSafeInteger(written) || written <= 0 || written > bytes.byteLength - offset) {
        throw new Error("Component process configuration write made no progress");
      }
      offset += written;
    }
    unlinkSync(path);
    unlinked = true;
    rmdirSync(directory);
    return fd;
  } catch (cause: unknown) {
    const cleanupErrors: Error[] = [];
    if (fd !== null) {
      try {
        (hooks.closeConfiguration ?? closeSync)(fd);
      } catch (cleanupCause: unknown) {
        cleanupErrors.push(toError(cleanupCause, "Component process configuration close failed"));
      }
    }
    if (!unlinked) {
      try {
        unlinkSync(path);
      } catch (cleanupCause: unknown) {
        if (!isErrno(cleanupCause, "ENOENT")) {
          cleanupErrors.push(
            toError(cleanupCause, "Component process configuration unlink failed"),
          );
        }
      }
    }
    try {
      rmdirSync(directory);
    } catch (cleanupCause: unknown) {
      if (!isErrno(cleanupCause, "ENOENT")) {
        cleanupErrors.push(
          toError(cleanupCause, "Component process configuration directory cleanup failed"),
        );
      }
    }
    throwWithCleanup(cause, cleanupErrors, "Component process configuration setup cleanup failed");
  }
}

export function spawnProcess(
  boundary: ProcessBoundary,
  limits: ProcessResourceLimits,
  stackBytes: number,
  memoryBytes: number,
  configuration: string,
  hooks: ProcessLaunchHooks = DEFAULT_PROCESS_LAUNCH_HOOKS,
): SpawnedProcess {
  const permissionArguments = nodePermissionArgumentsForTrusted();
  if (permissionArguments === null) {
    throw new Error("Component process requires Node permission mode");
  }
  const nodeExecutableFd = openNodeWorkerExecutable(boundary.nodeExecutable, boundary.nodeIdentity);
  if (nodeExecutableFd === null) {
    throw new Error("Component process runtime changed after boundary admission");
  }
  // Linux transfers the sealed descriptor as fd 5; Darwin keeps its existing
  // path launch while this descriptor pins the private image through spawn.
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
  try {
    if (boundary.kind === "darwin-sandbox") {
      return spawnDarwinProcess(boundary, nodeArguments, options, stackBytes, configuration, hooks);
    }
    return spawnLinuxProcess(
      boundary,
      nodeExecutableFd,
      nodeArguments,
      options,
      stackBytes,
      memoryBytes,
      configuration,
      hooks,
    );
  } finally {
    try {
      closeSync(nodeExecutableFd);
    } catch {
      // The descriptor is private to this launch and cannot be reused.
    }
  }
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
  configuration: string,
  hooks: ProcessLaunchHooks,
): SpawnedProcess {
  if (usesExtraConfigurationFd(hooks)) {
    let configurationFd: number | null = null;
    let configurationFdOwner: ConfigurationFdOwner | null = null;
    let childProcess: ChildProcess | null = null;
    try {
      // Bun lazily connects extra-fd pipes; forced teardown can race that
      // connection and report ENOENT. An unlinked descriptor is ready at spawn.
      configurationFd = openConfigurationFile(configuration, hooks);
      childProcess = spawn(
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
        {
          ...options,
          env: { ...trustedDarwinProcessEnvironment() },
          stdio: ["pipe", "pipe", "ignore", configurationFd],
        },
      );
      containProcessErrors(childProcess);
      configurationFdOwner = ownConfigurationFd(configurationFd, hooks);
      configurationFd = null;
      configurationFdOwner.close();
      configurationFdOwner = null;
      return {
        process: childProcess,
        nodeExecutable: boundary.nodeExecutable,
        nodeIdentity: boundary.nodeIdentity,
        cgroupPath: null,
        releaseCgroup: null,
        cleanupRoot: null,
        configurationStream: null,
        configurationReady: true,
        configurationFdOwner: null,
      };
    } catch (cause: unknown) {
      if (childProcess === null) {
        const cleanupErrors = cleanupDarwinStartup(null, configurationFd, hooks);
        throwWithCleanup(cause, cleanupErrors, "Component process startup cleanup failed");
      }
      const cleanupStart = beginSpawnFailureCleanup(
        childProcess,
        false,
        null,
        null,
        configurationFdOwner,
        hooks,
      );
      throw new ProcessLaunchError(
        cause,
        cleanupStart.errors,
        {
          process: childProcess,
          nodeExecutable: boundary.nodeExecutable,
          nodeIdentity: boundary.nodeIdentity,
          cgroupPath: null,
          releaseCgroup: null,
          cleanupRoot: null,
          configurationStream: isWritable(childProcess.stdio[3]) ? childProcess.stdio[3] : null,
          configurationReady: true,
          configurationFdOwner,
        },
        cleanupStart.cleanup,
      );
    }
  }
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
    {
      ...options,
      env: { ...trustedDarwinProcessEnvironment() },
      stdio: ["pipe", "pipe", "ignore", "pipe"],
    },
  );
  containProcessErrors(childProcess);
  const configurationStream = childProcess.stdio[3];
  return {
    process: childProcess,
    nodeExecutable: boundary.nodeExecutable,
    nodeIdentity: boundary.nodeIdentity,
    cgroupPath: null,
    releaseCgroup: null,
    cleanupRoot: null,
    configurationStream: isWritable(configurationStream) ? configurationStream : null,
    configurationReady: false,
    configurationFdOwner: null,
  };
}

function spawnLinuxProcess(
  boundary: Extract<ProcessBoundary, { readonly kind: "linux-isolated-process" }>,
  nodeExecutableFd: number,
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
  configuration: string,
  hooks: ProcessLaunchHooks,
): SpawnedProcess {
  const cgroup = createLinuxProcessCgroup(boundary, memoryBytes);
  let cleanupRoot: (() => void) | null = null;
  let childProcess: ChildProcess | null = null;
  let configurationFd: number | null = null;
  let configurationFdOwner: ConfigurationFdOwner | null = null;
  try {
    const rootPath = createLinuxComponentRoot();
    cleanupRoot = (): void => cleanupLinuxComponentRoot(rootPath);
    if (usesExtraConfigurationFd(hooks)) {
      configurationFd = openConfigurationFile(configuration, hooks);
    }
    childProcess = spawn(
      "/bin/sh",
      linuxLauncherArguments(boundary, nodeArguments, stackBytes, rootPath),
      {
        ...options,
        stdio: ["pipe", "pipe", "ignore", configurationFd ?? "pipe", "pipe", nodeExecutableFd] as [
          "pipe",
          "pipe",
          "ignore",
          "pipe" | number,
          "pipe",
          number,
        ],
      },
    );
    containProcessErrors(childProcess);
    if (configurationFd !== null) {
      configurationFdOwner = ownConfigurationFd(configurationFd, hooks);
      configurationFd = null;
    }
    const pid = childProcess.pid;
    if (pid === undefined) throw new Error("Component artifact process has no process identifier");
    assignLinuxProcessCgroup(cgroup.path, pid);
    verifyLinuxProcessCgroupMembership(cgroup.path, pid);
    const admission = childProcess.stdio[4];
    if (admission === null || typeof admission === "string" || !isWritable(admission)) {
      throw new Error("Component artifact process admission channel is unavailable");
    }
    admission.end("sytui-admit\n");
    const configurationReady = configurationFdOwner !== null;
    const configurationStream = childProcess.stdio[3];
    configurationFdOwner?.close();
    configurationFdOwner = null;
    return {
      process: childProcess,
      nodeExecutable: boundary.nodeExecutable,
      nodeIdentity: boundary.nodeIdentity,
      cgroupPath: cgroup.path,
      releaseCgroup: cgroup.release,
      cleanupRoot,
      configurationStream: isWritable(configurationStream) ? configurationStream : null,
      configurationReady,
      configurationFdOwner: null,
    };
  } catch (cause: unknown) {
    if (childProcess === null) {
      const cleanupErrors = cleanupLinuxStartup(
        null,
        configurationFd,
        cgroup.release,
        cleanupRoot,
        hooks,
      );
      throwWithCleanup(cause, cleanupErrors, "Component process startup cleanup failed");
    }
    const cleanupStart = beginSpawnFailureCleanup(
      childProcess,
      true,
      cgroup.release,
      cleanupRoot,
      configurationFdOwner,
      hooks,
    );
    throw new ProcessLaunchError(
      cause,
      cleanupStart.errors,
      {
        process: childProcess,
        nodeExecutable: boundary.nodeExecutable,
        nodeIdentity: boundary.nodeIdentity,
        cgroupPath: cgroup.path,
        releaseCgroup: cgroup.release,
        cleanupRoot,
        configurationStream: isWritable(childProcess.stdio[3]) ? childProcess.stdio[3] : null,
        configurationReady: true,
        configurationFdOwner,
      },
      cleanupStart.cleanup,
    );
  }
}

function closeConfigurationFd(fd: number, hooks: ProcessLaunchHooks): void {
  (hooks.closeConfiguration ?? closeSync)(fd);
}

function usesExtraConfigurationFd(hooks: ProcessLaunchHooks): boolean {
  return hooks.useExtraConfigurationFd === true || typeof process.versions.bun === "string";
}

function beginSpawnFailureCleanup(
  childProcess: ChildProcess,
  linuxProcessGroup: boolean,
  releaseCgroup: (() => void) | null,
  cleanupRoot: (() => void) | null,
  configurationFdOwner: ConfigurationFdOwner | null,
  hooks: ProcessLaunchHooks,
): { readonly errors: Error[]; readonly cleanup: Promise<void> } {
  const errors: Error[] = [];
  closeConfigurationFdOwnerSafely(configurationFdOwner, errors);
  destroyProcessStreams(childProcess, errors, hooks);
  signalStartupProcess(childProcess, linuxProcessGroup, errors);
  const cleanup = finishSpawnFailureCleanup(childProcess, releaseCgroup, cleanupRoot, errors);
  void cleanup.catch(IGNORE_PROCESS_ERROR);
  return { errors, cleanup };
}

function closeConfigurationFdOwnerSafely(
  configurationFdOwner: ConfigurationFdOwner | null,
  cleanupErrors: Error[],
): void {
  if (configurationFdOwner === null) return;
  try {
    configurationFdOwner.close();
  } catch (cause: unknown) {
    cleanupErrors.push(toError(cause, "Component process configuration close failed"));
  }
}

async function finishSpawnFailureCleanup(
  childProcess: ChildProcess,
  releaseCgroup: (() => void) | null,
  cleanupRoot: (() => void) | null,
  cleanupErrors: Error[],
): Promise<void> {
  let closeObserved = await observeChildClose(childProcess, PROCESS_STARTUP_CLOSE_OBSERVATION_MS);
  if (!closeObserved) {
    releaseStartupCgroup(releaseCgroup, cleanupErrors);
    signalStartupProcess(childProcess, releaseCgroup !== null, cleanupErrors);
    closeObserved = await observeChildClose(childProcess, PROCESS_STARTUP_CLOSE_OBSERVATION_MS);
  } else {
    releaseStartupCgroup(releaseCgroup, cleanupErrors);
  }
  if (!closeObserved) {
    signalStartupProcess(childProcess, releaseCgroup !== null, cleanupErrors);
    closeObserved = await observeChildClose(childProcess, PROCESS_STARTUP_CLOSE_OBSERVATION_MS);
  }
  if (!closeObserved) {
    cleanupErrors.push(
      new Error("Component process close was not observed during startup cleanup"),
    );
  }
  releaseStartupCgroup(releaseCgroup, cleanupErrors);
  if (cleanupRoot !== null) {
    try {
      cleanupRoot();
    } catch (cause: unknown) {
      cleanupErrors.push(toError(cause, "Failed to remove Component process mountpoint"));
    }
  }
  if (cleanupErrors.length > 0) {
    throw new AggregateError(cleanupErrors, "Component process startup cleanup failed");
  }
}

function releaseStartupCgroup(releaseCgroup: (() => void) | null, cleanupErrors: Error[]): void {
  if (releaseCgroup === null) return;
  try {
    releaseCgroup();
  } catch (cause: unknown) {
    cleanupErrors.push(toError(cause, "Failed to release Component process cgroup"));
  }
}

function observeChildClose(childProcess: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (childProcess.exitCode !== null || childProcess.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const settle = (observed: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(observed);
    };
    childProcess.once("close", () => settle(true));
    const timer = setTimeout(() => settle(false), timeoutMs);
  });
}

function cleanupDarwinStartup(
  childProcess: ChildProcess | null,
  configurationFd: number | null,
  hooks: ProcessLaunchHooks,
): Error[] {
  const cleanupErrors: Error[] = [];
  closeConfigurationFdSafely(configurationFd, hooks, cleanupErrors);
  if (childProcess !== null) {
    destroyProcessStreams(childProcess, cleanupErrors, hooks);
    signalStartupProcess(childProcess, false, cleanupErrors);
  }
  return cleanupErrors;
}

function cleanupLinuxStartup(
  childProcess: ChildProcess | null,
  configurationFd: number | null,
  releaseCgroup: () => void,
  cleanupRoot: (() => void) | null,
  hooks: ProcessLaunchHooks,
): Error[] {
  const cleanupErrors: Error[] = [];
  closeConfigurationFdSafely(configurationFd, hooks, cleanupErrors);
  if (childProcess !== null) {
    destroyProcessStreams(childProcess, cleanupErrors, hooks);
    signalStartupProcess(childProcess, true, cleanupErrors);
  }
  try {
    releaseCgroup();
  } catch (cause: unknown) {
    cleanupErrors.push(toError(cause, "Failed to release Component process cgroup"));
  }
  if (cleanupRoot !== null) {
    try {
      cleanupRoot();
    } catch (cause: unknown) {
      cleanupErrors.push(toError(cause, "Failed to remove Component process mountpoint"));
    }
  }
  return cleanupErrors;
}

function closeConfigurationFdSafely(
  configurationFd: number | null,
  hooks: ProcessLaunchHooks,
  cleanupErrors: Error[],
): void {
  if (configurationFd === null) return;
  try {
    closeConfigurationFd(configurationFd, hooks);
  } catch (cause: unknown) {
    cleanupErrors.push(toError(cause, "Component process configuration close failed"));
  }
}

function destroyProcessStreams(
  childProcess: ChildProcess,
  cleanupErrors: Error[],
  hooks: ProcessLaunchHooks,
): void {
  destroyStream(childProcess.stdin, cleanupErrors);
  destroyStream(childProcess.stdout, cleanupErrors);
  destroyStream(childProcess.stderr, cleanupErrors);
  destroyStream(childProcess.stdio[3], cleanupErrors);
  destroyAdmissionStream(childProcess.stdio[4], cleanupErrors, hooks);
  const stdio = childProcess.stdio as readonly unknown[];
  destroyStream(stdio[5], cleanupErrors);
}

function destroyAdmissionStream(
  stream: unknown,
  cleanupErrors: Error[],
  hooks: ProcessLaunchHooks,
): void {
  try {
    if (!isDestroyable(stream)) return;
    if (hooks.destroyAdmission !== undefined) {
      hooks.destroyAdmission(stream);
    } else {
      stream.destroy();
    }
  } catch (cause: unknown) {
    if (!isErrno(cause, "ENOENT")) {
      cleanupErrors.push(toError(cause, "Failed to close Component process admission channel"));
    }
  }
}

function destroyStream(stream: unknown, cleanupErrors: Error[]): void {
  try {
    if (!isDestroyable(stream)) return;
    stream.destroy();
  } catch (cause: unknown) {
    if (!isErrno(cause, "ENOENT")) {
      cleanupErrors.push(toError(cause, "Failed to close Component process stream"));
    }
  }
}

function signalStartupProcess(
  childProcess: ChildProcess,
  linuxProcessGroup: boolean,
  cleanupErrors: Error[],
): void {
  try {
    childProcess.once("close", IGNORE_PROCESS_ERROR);
    if (linuxProcessGroup) {
      killLinuxProcessGroup(childProcess);
    } else if (
      !childProcess.killed &&
      childProcess.exitCode === null &&
      childProcess.signalCode === null &&
      !childProcess.kill("SIGKILL")
    ) {
      throw new Error("Component artifact process termination was not observed");
    }
  } catch (cause: unknown) {
    if (!isErrno(cause, "ESRCH") && !isErrno(cause, "ENOENT")) {
      cleanupErrors.push(toError(cause, "Failed to terminate Component process startup"));
    }
  }
}

function throwWithCleanup(cause: unknown, cleanupErrors: readonly Error[], message: string): never {
  if (cleanupErrors.length === 0) throw cause;
  throw new AggregateError([cause, ...cleanupErrors], message, { cause });
}

function linuxLauncherArguments(
  boundary: Extract<ProcessBoundary, { readonly kind: "linux-isolated-process" }>,
  nodeArguments: readonly string[],
  stackBytes: number,
  rootPath: string,
): readonly string[] {
  const nodeExecutable = `/proc/self/fd/${String(LINUX_NODE_EXECUTABLE_FD)}`;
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
    nodeExecutable,
    ...nodeArguments,
  ];
}

export function killLinuxProcessGroup(childProcess: ChildProcess): void {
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

function isDestroyable(value: unknown): value is Destroyable {
  return (
    typeof value === "object" &&
    value !== null &&
    "destroy" in value &&
    typeof value.destroy === "function"
  );
}

function isWritable(value: unknown): value is NodeJS.WritableStream {
  return (
    typeof value === "object" && value !== null && "end" in value && typeof value.end === "function"
  );
}
