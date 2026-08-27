import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, openSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import {
  assignLinuxProcessCgroup,
  cleanupLinuxComponentRoot,
  createLinuxComponentRoot,
  createLinuxProcessCgroup,
  darwinProcessEnvironment,
  linuxMountIsolationCommand,
  linuxRuntimePaths,
  nodePermissionArguments,
  verifyLinuxProcessCgroupMembership,
  type ProcessBoundary,
} from "./process-boundary.ts";
import { COMPONENT_PROCESS_SOURCE } from "./process-source.ts";

const BYTES_PER_KILOBYTE = 1_024;
const CONFIGURATION_FILE_ATTEMPTS = 16;
let nextConfigurationFileId = 1;
const IGNORE_PROCESS_ERROR = (): void => undefined;

export interface SpawnedProcess {
  readonly process: ChildProcess;
  readonly cgroupPath: string | null;
  readonly releaseCgroup: (() => void) | null;
  readonly cleanupRoot: (() => void) | null;
  readonly configurationStream: NodeJS.WritableStream | null;
  readonly configurationReady: boolean;
}

interface ProcessResourceLimits {
  readonly maxOldGenerationMb: number;
  readonly maxYoungGenerationMb: number;
  readonly stackKilobytes: number;
}

function openConfigurationFile(configuration: string): number {
  for (let attempt = 0; attempt < CONFIGURATION_FILE_ATTEMPTS; attempt += 1) {
    const path = `${tmpdir()}/sytui-component-config-${String(process.pid)}-${String(nextConfigurationFileId)}`;
    nextConfigurationFileId += 1;
    let created = false;
    let fd: number | null = null;
    try {
      writeFileSync(path, configuration, { encoding: "utf8", flag: "wx", mode: 0o600 });
      created = true;
      fd = openSync(path, "r");
      unlinkSync(path);
      return fd;
    } catch (cause: unknown) {
      if (fd !== null) {
        try {
          closeSync(fd);
        } catch (cleanupCause: unknown) {
          throw new AggregateError(
            [cause, cleanupCause],
            "Component process configuration cleanup failed",
            { cause: cleanupCause },
          );
        }
      }
      if (created) {
        try {
          unlinkSync(path);
        } catch (cleanupCause: unknown) {
          if (!isErrno(cleanupCause, "ENOENT")) {
            throw new AggregateError(
              [cause, cleanupCause],
              "Component process configuration cleanup failed",
              { cause: cleanupCause },
            );
          }
        }
      }
      if (isErrno(cause, "EEXIST")) continue;
      throw cause;
    }
  }
  throw new Error("Component process configuration name space is exhausted");
}

export function spawnProcess(
  boundary: ProcessBoundary,
  limits: ProcessResourceLimits,
  stackBytes: number,
  memoryBytes: number,
  configuration: string,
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
    return spawnDarwinProcess(boundary, nodeArguments, options, stackBytes, configuration);
  }
  return spawnLinuxProcess(
    boundary,
    nodeArguments,
    options,
    stackBytes,
    memoryBytes,
    configuration,
  );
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
): SpawnedProcess {
  if (typeof process.versions.bun === "string") {
    // Bun lazily connects extra-fd pipes; forced teardown can race that
    // connection and report ENOENT. An unlinked descriptor is ready at spawn.
    const configurationFd = openConfigurationFile(configuration);
    try {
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
          env: darwinProcessEnvironment(),
          stdio: ["pipe", "pipe", "ignore", configurationFd],
        },
      );
      containProcessErrors(childProcess);
      return {
        process: childProcess,
        cgroupPath: null,
        releaseCgroup: null,
        cleanupRoot: null,
        configurationStream: null,
        configurationReady: true,
      };
    } finally {
      closeSync(configurationFd);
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
    { ...options, env: darwinProcessEnvironment() },
  );
  containProcessErrors(childProcess);
  const configurationStream = childProcess.stdio[3];
  return {
    process: childProcess,
    cgroupPath: null,
    releaseCgroup: null,
    cleanupRoot: null,
    configurationStream: isWritable(configurationStream) ? configurationStream : null,
    configurationReady: false,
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
  configuration: string,
): SpawnedProcess {
  const cgroup = createLinuxProcessCgroup(boundary, memoryBytes);
  let cleanupRoot: (() => void) | null = null;
  let childProcess: ChildProcess | null = null;
  let configurationFd: number | null = null;
  try {
    const rootPath = createLinuxComponentRoot();
    cleanupRoot = (): void => cleanupLinuxComponentRoot(rootPath);
    if (typeof process.versions.bun === "string") {
      configurationFd = openConfigurationFile(configuration);
    }
    childProcess = spawn(
      "/bin/sh",
      linuxLauncherArguments(boundary, nodeArguments, stackBytes, rootPath),
      {
        ...options,
        stdio: ["pipe", "pipe", "ignore", configurationFd ?? "pipe", "pipe"] as [
          "pipe",
          "pipe",
          "ignore",
          "pipe" | number,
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
    const configurationStream = childProcess.stdio[3];
    return {
      process: childProcess,
      cgroupPath: cgroup.path,
      releaseCgroup: cgroup.release,
      cleanupRoot,
      configurationStream: isWritable(configurationStream) ? configurationStream : null,
      configurationReady: configurationFd !== null,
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
  } finally {
    if (configurationFd !== null) closeSync(configurationFd);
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

function isWritable(value: unknown): value is NodeJS.WritableStream {
  return (
    typeof value === "object" && value !== null && "end" in value && typeof value.end === "function"
  );
}
