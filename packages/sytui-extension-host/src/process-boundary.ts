import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdirSync, readFileSync, rmdirSync, statSync, writeFileSync } from "node:fs";
import { posix } from "node:path";

import {
  verifyDarwinProcessBoundary,
  type DarwinProcessBoundary,
} from "./darwin-process-boundary.ts";
import {
  nodePermissionArgumentsForTrusted,
  resolveNodeWorkerRuntime,
  resolveTrustedNodeWorkerRuntime,
  verifyNodeWorkerMetadata,
  verifyNodeWorkerProcessIdentity,
  type NodeWorkerIdentity,
  type NodeWorkerRuntime,
} from "./process-permission.ts";
import { decodeProcessOutput } from "./trusted-bytes.ts";

const BYTES_PER_MEGABYTE = 1_048_576;
const MIN_PROCESS_MEMORY_BYTES = 64 * BYTES_PER_MEGABYTE;
const LINUX_CGROUP_ROOT = "/sys/fs/cgroup" as const;
const LINUX_CGROUP_PIDS_LIMIT = 64;
const PROCESS_PROBE_TIMEOUT_MS = 2_000;
const LINUX_CGROUP_RELEASE_WAIT_MS = 1_000;
const LINUX_CGROUP_RELEASE_POLL_MS = 10;
const LINUX_CGROUP_RELEASE_ATTEMPTS = 3;
const LINUX_CGROUP_RELEASE_RETRY_MS = 20;
const LINUX_COMPONENT_ROOT = "/tmp/sytui-component-root" as const;
const LINUX_COMPONENT_ROOT_ATTEMPTS = 16;
const LINUX_MOUNT_UTILITIES = [
  "/usr/bin/ln",
  "/usr/bin/mktemp",
  "/usr/bin/mount",
  "/usr/bin/umount",
  "/usr/bin/rmdir",
  "/usr/sbin/pivot_root",
] as const;

export type ResidentMemoryAccounting = "cgroup-memory" | "shared-ps";

export interface LinuxProcessBoundary {
  readonly kind: "linux-isolated-process";
  readonly executable: "/usr/bin/unshare";
  readonly nodeExecutable: string;
  readonly nodeIdentity: NodeWorkerIdentity;
  readonly accounting: "cgroup-memory";
  readonly cgroupRoot: "/sys/fs/cgroup";
}

export type ProcessBoundary = DarwinProcessBoundary | LinuxProcessBoundary;

export type ProcessBoundaryAvailability =
  | Readonly<{ readonly ok: true; readonly boundary: ProcessBoundary }>
  | Readonly<{ readonly ok: false; readonly reason: string }>;

export { darwinProcessEnvironment, darwinSandboxProfile } from "./darwin-process-boundary.ts";
export {
  nodePermissionArguments,
  nodePermissionArgumentsFor,
  resolveNodeWorkerRuntime,
} from "./process-permission.ts";
export type {
  NodePermissionOptions,
  NodeWorkerIdentity,
  NodeWorkerRuntime,
} from "./process-permission.ts";

export interface LinuxProcessCgroup {
  readonly path: string;
  readonly release: () => void;
}

type CachedProcessBoundaryAvailability =
  | Readonly<{ ok: true; boundary: ProcessBoundary }>
  | Readonly<{ ok: false; reason: string }>;

let cachedProcessBoundary: CachedProcessBoundaryAvailability | undefined;
let cachedProcessBoundaryPlatform: string | undefined;
let nextLinuxCgroupId = 1;
let nextLinuxComponentRootId = 1;

export function processBoundaryAvailability(
  platform: string = process.platform,
): ProcessBoundaryAvailability {
  return freezeProcessBoundaryAvailability(trustedProcessBoundaryAvailability(platform));
}

/** Return a detached boundary record for admission and process launch. */
export function trustedProcessBoundaryAvailability(
  platform: string = process.platform,
): ProcessBoundaryAvailability {
  if (
    platform === process.platform &&
    cachedProcessBoundaryPlatform === platform &&
    cachedProcessBoundary !== undefined
  ) {
    return detachProcessBoundaryAvailability(cachedProcessBoundary);
  }
  const nodeWorker = platform === process.platform ? resolveTrustedNodeWorkerRuntime() : null;
  const linuxAvailability =
    nodeWorker !== null && platform === "linux" ? verifyLinuxProcessBoundary(nodeWorker) : null;
  const boundary =
    nodeWorker !== null && platform === "darwin" ? verifyDarwinProcessBoundary(nodeWorker) : null;
  const availability: CachedProcessBoundaryAvailability =
    linuxAvailability ??
    (boundary === null
      ? {
          ok: false,
          reason: `verified Component process isolation is unavailable on ${platform}/${process.version}: ${
            nodeWorker === null
              ? "attested Node permission runtime unavailable"
              : "OS process boundary unavailable"
          }`,
        }
      : { ok: true, boundary });
  if (platform === process.platform) {
    cachedProcessBoundary = availability;
    cachedProcessBoundaryPlatform = platform;
  }
  return detachProcessBoundaryAvailability(availability);
}

function detachProcessBoundaryAvailability(
  availability: CachedProcessBoundaryAvailability,
): ProcessBoundaryAvailability {
  if (!availability.ok) {
    return { ok: false as const, reason: availability.reason };
  }
  return {
    ok: true as const,
    boundary: detachProcessBoundary(availability.boundary),
  };
}

function freezeProcessBoundaryAvailability(
  availability: CachedProcessBoundaryAvailability,
): ProcessBoundaryAvailability {
  if (!availability.ok) {
    return Object.freeze({ ok: false as const, reason: availability.reason });
  }
  return Object.freeze({
    ok: true as const,
    boundary: freezeProcessBoundary(availability.boundary),
  });
}

function detachProcessBoundary(boundary: ProcessBoundary): ProcessBoundary {
  if (boundary.kind === "darwin-sandbox") {
    return {
      kind: "darwin-sandbox" as const,
      executable: boundary.executable,
      nodeExecutable: boundary.nodeExecutable,
      nodeIdentity: detachNodeWorkerIdentity(boundary.nodeIdentity),
      profile: boundary.profile,
      accounting: "shared-ps" as const,
    };
  }
  return {
    kind: "linux-isolated-process" as const,
    executable: boundary.executable,
    nodeExecutable: boundary.nodeExecutable,
    nodeIdentity: detachNodeWorkerIdentity(boundary.nodeIdentity),
    accounting: "cgroup-memory" as const,
    cgroupRoot: boundary.cgroupRoot,
  };
}

function freezeProcessBoundary(boundary: ProcessBoundary): ProcessBoundary {
  if (boundary.kind === "darwin-sandbox") {
    return Object.freeze({
      kind: "darwin-sandbox" as const,
      executable: boundary.executable,
      nodeExecutable: boundary.nodeExecutable,
      nodeIdentity: Object.freeze(detachNodeWorkerIdentity(boundary.nodeIdentity)),
      profile: boundary.profile,
      accounting: "shared-ps" as const,
    });
  }
  return Object.freeze({
    kind: "linux-isolated-process" as const,
    executable: boundary.executable,
    nodeExecutable: boundary.nodeExecutable,
    nodeIdentity: Object.freeze(detachNodeWorkerIdentity(boundary.nodeIdentity)),
    accounting: "cgroup-memory" as const,
    cgroupRoot: boundary.cgroupRoot,
  });
}

export function createLinuxProcessCgroup(
  boundary: LinuxProcessBoundary,
  memoryBytes: number,
): LinuxProcessCgroup {
  let path: string | null = null;
  for (let attempt = 0; attempt < 16 && path === null; attempt += 1) {
    const candidate = `${boundary.cgroupRoot}/sytui-component-${String(process.pid)}-${String(nextLinuxCgroupId)}`;
    nextLinuxCgroupId += 1;
    try {
      mkdirSync(candidate);
      path = candidate;
    } catch (cause: unknown) {
      if (!(cause instanceof Error && "code" in cause && cause.code === "EEXIST")) throw cause;
    }
  }
  if (path === null) throw new Error("Component process cgroup name space is exhausted");
  try {
    writeFileSync(`${path}/memory.max`, `${String(memoryBytes)}\n`, "utf8");
    writeOptionalCgroupLimit(path, "memory.swap.max", "0");
    writeOptionalCgroupLimit(path, "memory.oom.group", "1");
    writeOptionalCgroupLimit(path, "pids.max", String(LINUX_CGROUP_PIDS_LIMIT));
    writeOptionalCgroupLimit(path, "cgroup.max.depth", "0");
    writeOptionalCgroupLimit(path, "cgroup.max.descendants", "0");
    statSync(`${path}/cgroup.kill`);
    const configured = readFileSync(`${path}/memory.max`, "utf8").trim();
    if (configured !== String(memoryBytes)) {
      throw new Error("Component process cgroup memory limit was not applied");
    }
  } catch (cause: unknown) {
    try {
      releaseLinuxProcessCgroup(path);
    } catch (cleanupCause: unknown) {
      const cleanupError = new AggregateError(
        [cause, cleanupCause],
        "Component process cgroup setup cleanup failed",
      );
      Object.defineProperty(cleanupError, "cause", { value: cause });
      throw cleanupError;
    }
    throw cause;
  }
  let released = false;
  return {
    path,
    release: (): void => {
      if (released) return;
      releaseLinuxProcessCgroup(path);
      released = true;
    },
  };
}

export function assignLinuxProcessCgroup(path: string, pid: number): void {
  writeFileSync(`${path}/cgroup.procs`, `${String(pid)}\n`, "utf8");
  const members = readFileSync(`${path}/cgroup.procs`, "utf8")
    .split(/\r?\n/u)
    .filter((value) => value !== "");
  if (!members.includes(String(pid))) {
    throw new Error("Component artifact process was not admitted to its cgroup");
  }
}

/** Reserve a private mountpoint that the parent can remove after a runner dies. */
export function createLinuxComponentRoot(): string {
  for (let attempt = 0; attempt < LINUX_COMPONENT_ROOT_ATTEMPTS; attempt += 1) {
    const path = `${LINUX_COMPONENT_ROOT}-${String(process.pid)}-${String(nextLinuxComponentRootId)}`;
    nextLinuxComponentRootId += 1;
    try {
      mkdirSync(path, { mode: 0o700 });
      return path;
    } catch (cause: unknown) {
      if (!isErrno(cause, "EEXIST")) throw cause;
    }
  }
  throw new Error("Component process mountpoint name space is exhausted");
}

/** Remove a runner mountpoint after its mount namespace has disappeared. */
export function cleanupLinuxComponentRoot(path: string): void {
  let lastError: Error | undefined;
  for (let attempt = 0; attempt < LINUX_CGROUP_RELEASE_ATTEMPTS; attempt += 1) {
    try {
      rmdirSync(path);
      return;
    } catch (cause: unknown) {
      if (isErrno(cause, "ENOENT")) return;
      lastError =
        cause instanceof Error
          ? cause
          : new Error("Failed to remove the Component process mountpoint", { cause });
      if (!isErrno(cause, "EBUSY") && !isErrno(cause, "ENOTEMPTY")) throw lastError;
      if (attempt + 1 < LINUX_CGROUP_RELEASE_ATTEMPTS) {
        sleepSynchronously(LINUX_CGROUP_RELEASE_RETRY_MS);
      }
    }
  }
  throw lastError ?? new Error("Failed to remove the Component process mountpoint");
}

export function verifyLinuxProcessCgroupMembership(
  path: string,
  rootPid: number,
  requireNamespaceDescendant = false,
): void {
  const members = readLinuxCgroupMembers(path);
  if (!members.has(rootPid)) {
    throw new Error("Component artifact process left its cgroup before startup");
  }
  const descendants = new Set<number>([rootPid]);
  const pending = [rootPid];
  while (pending.length > 0) {
    const pid = pending.pop();
    if (pid === undefined) continue;
    let children: readonly number[];
    try {
      children = readFileSync(`/proc/${String(pid)}/task/${String(pid)}/children`, "utf8")
        .trim()
        .split(/\s+/u)
        .filter((value) => value !== "")
        .map((value) => Number(value));
    } catch (cause: unknown) {
      if (isErrno(cause, "ENOENT")) continue;
      throw cause;
    }
    for (const child of children) {
      if (!Number.isSafeInteger(child) || child <= 0) {
        throw new Error("Component process descendant accounting returned an invalid process");
      }
      if (!descendants.has(child)) {
        descendants.add(child);
        pending.push(child);
      }
    }
  }
  for (const pid of descendants) {
    if (!members.has(pid)) {
      throw new Error("Component artifact process descendant escaped its cgroup");
    }
  }
  if (requireNamespaceDescendant && descendants.size < 2) {
    throw new Error("Component artifact process namespace descendant was not admitted");
  }
  for (const pid of members) {
    if (!descendants.has(pid)) {
      throw new Error("Unrelated process was admitted to the Component cgroup");
    }
  }
}

export function linuxMountIsolationCommand(
  command: string,
  runtimePaths: readonly string[] = linuxRuntimePaths(),
  rootPath?: string,
): string {
  const paths = [...new Set([...LINUX_MOUNT_UTILITIES, "/bin/sh", ...runtimePaths])];
  const directories = new Set<string>(["/", "/.oldroot", "/dev", "/proc", "/tmp"]);
  for (const path of paths) {
    let parent = posix.dirname(path);
    while (parent !== "/") {
      directories.add(parent);
      parent = posix.dirname(parent);
    }
  }
  const directoryCommands = [...directories]
    .toSorted((left, right) => left.length - right.length || left.localeCompare(right))
    .map((directory) => `/bin/mkdir -p "$root"${shellQuote(directory)}`);
  const fileCommands = paths.flatMap((path) => [
    `: > "$root"${shellQuote(path)}`,
    `isolate 'bind runtime file' /usr/bin/mount --bind ${shellQuote(path)} "$root"${shellQuote(path)}`,
    `isolate 'remount runtime read-only' /usr/bin/mount -o remount,bind,ro "$root"${shellQuote(path)}`,
  ]);
  const rootSetup =
    rootPath === undefined
      ? `root=$(/usr/bin/mktemp -d ${shellQuote(`${LINUX_COMPONENT_ROOT}.XXXXXX`)})`
      : `root=${shellQuote(rootPath)}`;
  return [
    "set -eu",
    rootSetup,
    "cleanup() {",
    '  status="$?"',
    '  /usr/bin/umount -R "$root" >/dev/null 2>&1 || true',
    '  /usr/bin/rmdir "$root" >/dev/null 2>&1 || true',
    '  exit "$status"',
    "}",
    "trap cleanup 0",
    "isolate() {",
    '  step="$1"; shift',
    '  "$@" || { status="$?"; printf \'sytui-mount-step:%s\\n\' "$step" >&2; exit "$status"; }',
    "}",
    "isolate 'mount --make-rprivate' /usr/bin/mount --make-rprivate /",
    "isolate 'mount tmpfs root' /usr/bin/mount -t tmpfs -o mode=0755,nosuid,nodev,size=32m sytui-component-root \"$root\"",
    ...directoryCommands,
    ...fileCommands,
    "isolate 'mount tmpfs dev' /usr/bin/mount -t tmpfs -o mode=0555,nosuid,nodev,noexec,size=1m sytui-component-dev \"$root/dev\"",
    '/usr/bin/ln -s /proc/self/fd "$root/dev/fd"',
    ': > "$root/dev/null"',
    "isolate 'bind device' /usr/bin/mount --bind /dev/null \"$root/dev/null\"",
    ': > "$root/dev/urandom"',
    "isolate 'bind device' /usr/bin/mount --bind /dev/urandom \"$root/dev/urandom\"",
    "isolate 'mount proc' /usr/bin/mount -t proc -o ro,nosuid,nodev,noexec,hidepid=2 proc \"$root/proc\"",
    'cd "$root"',
    'isolate pivot_root /usr/sbin/pivot_root "$root" "$root/.oldroot"',
    "cd /",
    // Detach the inherited mount tree, including container submounts.
    "isolate 'umount old root' /usr/bin/umount --lazy /.oldroot",
    "/usr/bin/rmdir /.oldroot",
    // The caller execs in this shell so the runtime remains PID 1.
    command,
  ].join("\n");
}

export function linuxRuntimePaths(
  nodeExecutable: string = resolveNodeWorkerRuntime()?.executable ?? process.execPath,
): readonly string[] {
  if (process.platform !== "linux") return [];
  const paths = new Set<string>(
    nodeExecutable.startsWith("/proc/self/fd/") ? ["/bin/sh"] : [nodeExecutable, "/bin/sh"],
  );
  const dependencySources = new Set<string>([nodeExecutable, "/bin/sh"]);
  for (const path of LINUX_MOUNT_UTILITIES) {
    paths.add(path);
    dependencySources.add(path);
  }
  for (const path of dependencySources) {
    for (const dependency of linuxDynamicDependencies(path)) paths.add(dependency);
  }
  return [...paths];
}

function linuxDynamicDependencies(path: string): readonly string[] {
  const descriptor = linuxProcFd(path);
  const result = spawnSync("/usr/bin/ldd", [descriptor === null ? path : "/proc/self/fd/3"], {
    timeout: PROCESS_PROBE_TIMEOUT_MS,
    maxBuffer: 64 * 1024,
    ...(descriptor === null
      ? {}
      : { stdio: ["ignore", "pipe", "pipe", descriptor] as ["ignore", "pipe", "pipe", number] }),
  });
  if (result.error !== undefined || result.status !== 0) return [];
  const output = decodeProcessOutput(result.stdout);
  if (output === undefined) return [];
  const dependencies: string[] = [];
  for (const line of output.split(/\r?\n/u)) {
    const match = /(?:=>\s+)?(\/[^\s(]+)\s+\(/u.exec(line);
    if (match?.[1] !== undefined) dependencies.push(match[1]);
  }
  return dependencies;
}

function linuxProcFd(path: string): number | null {
  const match = /^\/proc\/self\/fd\/(\d+)$/u.exec(path);
  if (match?.[1] === undefined) return null;
  const descriptor = Number(match[1]);
  return Number.isSafeInteger(descriptor) && descriptor >= 0 ? descriptor : null;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function writeOptionalCgroupLimit(path: string, file: string, value: string): void {
  try {
    statSync(`${path}/${file}`);
  } catch (cause: unknown) {
    if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") return;
    throw cause;
  }
  writeFileSync(`${path}/${file}`, `${value}\n`, "utf8");
}

function removeLinuxProcessCgroup(path: string): void {
  let cleanupError: Error | undefined;
  try {
    writeFileSync(`${path}/cgroup.kill`, "1\n", "utf8");
  } catch (cause: unknown) {
    if (!isErrno(cause, "ENOENT")) {
      cleanupError =
        cause instanceof Error
          ? cause
          : new Error("Failed to terminate the process cgroup", { cause });
    }
  }
  if (cleanupError === undefined && !waitForLinuxCgroupEmpty(path)) {
    cleanupError = new Error("Component process cgroup remained populated during cleanup");
  }
  if (cleanupError === undefined) {
    try {
      // cgroupfs exposes virtual files; remove the drained cgroup, not its entries.
      rmdirSync(path);
    } catch (cause: unknown) {
      if (!isErrno(cause, "ENOENT")) {
        cleanupError =
          cause instanceof Error
            ? cause
            : new Error("Failed to remove the process cgroup", { cause });
      }
    }
  }
  if (cleanupError !== undefined) throw cleanupError;
}

function releaseLinuxProcessCgroup(path: string): void {
  let lastError: Error | undefined;
  for (let attempt = 0; attempt < LINUX_CGROUP_RELEASE_ATTEMPTS; attempt += 1) {
    try {
      removeLinuxProcessCgroup(path);
      return;
    } catch (cause: unknown) {
      lastError =
        cause instanceof Error ? cause : new Error("Failed to release process cgroup", { cause });
      if (attempt + 1 < LINUX_CGROUP_RELEASE_ATTEMPTS) {
        sleepSynchronously(LINUX_CGROUP_RELEASE_RETRY_MS);
      }
    }
  }
  throw lastError ?? new Error("Failed to release process cgroup");
}

function readLinuxCgroupMembers(path: string): Set<number> {
  const contents = readFileSync(`${path}/cgroup.procs`, "utf8");
  const members = new Set<number>();
  for (const value of contents.split(/\r?\n/u).filter((line) => line !== "")) {
    const pid = Number(value);
    if (!Number.isSafeInteger(pid) || pid <= 0) {
      throw new Error("Component process cgroup membership returned an invalid process");
    }
    members.add(pid);
  }
  return members;
}

function waitForLinuxCgroupEmpty(path: string): boolean {
  const deadline = Date.now() + LINUX_CGROUP_RELEASE_WAIT_MS;
  while (Date.now() <= deadline) {
    try {
      const events = readFileSync(`${path}/cgroup.events`, "utf8");
      const populated = /^populated\s+(\d+)$/mu.exec(events)?.[1];
      if (populated === "0") return true;
      if (populated !== undefined && populated !== "1") {
        throw new Error("Component process cgroup populated state was invalid");
      }
      if (populated === undefined && readLinuxCgroupMembers(path).size === 0) return true;
    } catch (cause: unknown) {
      if (isErrno(cause, "ENOENT")) return true;
      throw cause;
    }
    sleepSynchronously(LINUX_CGROUP_RELEASE_POLL_MS);
  }
  return false;
}

function sleepSynchronously(milliseconds: number): void {
  const signal = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(signal, 0, 0, milliseconds);
}

function verifyLinuxProcessBoundary(nodeWorker: NodeWorkerRuntime): ProcessBoundaryAvailability {
  const permissionArguments = nodePermissionArgumentsForTrusted({
    allowFsRead: ["/etc/hosts", "/sys/fs/cgroup"],
    allowChildProcess: true,
  });
  if (permissionArguments === null)
    return { ok: false, reason: "Linux Node permission mode unavailable" };
  const cgroupFailure = probeLinuxProcessCgroup(nodeWorker);
  if (cgroupFailure !== null) return { ok: false, reason: cgroupFailure };
  const probe = spawnSync(
    "/usr/bin/unshare",
    linuxProbeArguments(permissionArguments, AUTHORITY_PROBE_SOURCE, nodeWorker.executable),
    {
      timeout: PROCESS_PROBE_TIMEOUT_MS,
      maxBuffer: 1_024,
      env: {
        NODE_NO_WARNINGS: "1",
        PATH: "/usr/bin:/bin",
        SYTUI_BOUNDARY_HOST_PID: String(process.pid),
      },
      ...linuxProbeStdio(nodeWorker.executable),
    },
  );
  if (
    probe.error !== undefined ||
    probe.status !== 0 ||
    decodeProcessOutput(probe.stdout) !== "contained"
  )
    return { ok: false, reason: linuxProbeFailure("authority", probe) };
  const namespaceProbe = spawnSync(
    "/usr/bin/unshare",
    linuxProbeArguments(permissionArguments, NAMESPACE_PROBE_SOURCE, nodeWorker.executable),
    {
      timeout: PROCESS_PROBE_TIMEOUT_MS,
      maxBuffer: 1_024,
      env: {
        NODE_NO_WARNINGS: "1",
        PATH: "/usr/bin:/bin",
        SYTUI_BOUNDARY_HOST_PID: String(process.pid),
      },
      ...linuxProbeStdio(nodeWorker.executable),
    },
  );
  if (
    namespaceProbe.error !== undefined ||
    namespaceProbe.status !== 0 ||
    decodeProcessOutput(namespaceProbe.stdout) !== "contained"
  ) {
    return { ok: false, reason: linuxProbeFailure("PID namespace", namespaceProbe) };
  }
  if (!verifyNodeWorkerMetadata(nodeWorker.executable, nodeWorker.identity)) {
    return { ok: false, reason: "Linux attested Node image changed during admission" };
  }
  return {
    ok: true,
    boundary: {
      kind: "linux-isolated-process",
      executable: "/usr/bin/unshare",
      nodeExecutable: nodeWorker.executable,
      nodeIdentity: nodeWorker.identity,
      accounting: "cgroup-memory",
      cgroupRoot: LINUX_CGROUP_ROOT,
    },
  };
}

function linuxProbeFailure(stage: string, probe: SpawnSyncReturns<Buffer>): string {
  // Never expose subprocess stderr: it can contain host paths or other private data.
  const stderr = decodeProcessOutput(probe.stderr) ?? "";
  const step =
    /^sytui-mount-step:(mount --make-rprivate|mount tmpfs root|bind runtime file|remount runtime read-only|mount tmpfs dev|bind device|mount proc|pivot_root|umount old root)$/mu.exec(
      stderr,
    )?.[1];
  const check =
    /^sytui-namespace-check:(init pid|child exit|child pid|host process denial|cgroup denial)$/mu.exec(
      stderr,
    )?.[1];
  const detail =
    step !== undefined
      ? `${step} failed`
      : check !== undefined
        ? `${check} failed`
        : /unshare:.*Operation not permitted/u.test(stderr)
          ? "namespace creation denied"
          : /mount:.*\/proc: permission denied/u.test(stderr)
            ? "fresh proc mount denied"
            : /pivot_root:.*Operation not permitted/u.test(stderr)
              ? "pivot_root denied (check seccomp policy)"
              : /mount:.*|pivot_root:/u.test(stderr)
                ? "private root mount or pivot failed"
                : /not found/u.test(stderr)
                  ? "required runtime binary or library unavailable"
                  : probe.error !== undefined
                    ? "probe spawn or deadline failed"
                    : "containment checks failed";
  return `Linux ${stage} probe: ${detail} (exit ${String(probe.status)})`;
}

/** Verify that a Linux cgroup contains the exact attested Node image. */
export function verifyLinuxProcessNodeWorkerIdentity(
  path: string,
  identity: NodeWorkerIdentity,
): boolean {
  try {
    const members = readLinuxCgroupMembers(path);
    let matches = 0;
    for (const pid of members) {
      if (verifyNodeWorkerProcessIdentity(pid, identity)) matches += 1;
    }
    return matches === 1;
  } catch {
    return false;
  }
}

function detachNodeWorkerIdentity(identity: NodeWorkerIdentity): NodeWorkerIdentity {
  return {
    device: identity.device,
    inode: identity.inode,
    size: identity.size,
    mode: identity.mode,
    uid: identity.uid,
    gid: identity.gid,
    modifiedMs: identity.modifiedMs,
    changedMs: identity.changedMs,
    sha256: identity.sha256,
  };
}

function linuxProbeArguments(
  permissionArguments: readonly string[],
  source: string,
  nodeExecutable: string,
): readonly string[] {
  const launchExecutable =
    linuxProcFd(nodeExecutable) === null ? nodeExecutable : "/proc/self/fd/3";
  return [
    "--user",
    "--map-root-user",
    "--mount",
    "--fork",
    "--pid",
    "--net",
    "--ipc",
    "--cgroup",
    "--kill-child",
    "--",
    "/bin/sh",
    "-c",
    linuxMountIsolationCommand(
      'ulimit -s "$1" || exit 125; shift; exec "$@"',
      linuxRuntimePaths(nodeExecutable),
    ),
    "sytui-boundary-probe",
    "1024",
    launchExecutable,
    ...permissionArguments,
    "-e",
    source,
  ];
}

function linuxProbeStdio(
  nodeExecutable: string,
):
  | Readonly<{ readonly stdio: ["ignore", "pipe", "pipe", number] }>
  | Readonly<Record<string, never>> {
  const descriptor = linuxProcFd(nodeExecutable);
  return descriptor === null
    ? {}
    : { stdio: ["ignore", "pipe", "pipe", descriptor] as ["ignore", "pipe", "pipe", number] };
}

function probeLinuxProcessCgroup(nodeWorker: NodeWorkerRuntime): string | null {
  let prerequisite = "controller discovery";
  try {
    const controllers = readFileSync(`${LINUX_CGROUP_ROOT}/cgroup.controllers`, "utf8")
      .trim()
      .split(/\s+/u);
    if (!controllers.includes("memory")) return "Linux cgroup v2 memory controller unavailable";
    prerequisite = "child creation and limit setup";
    const cgroup = createLinuxProcessCgroup(
      {
        kind: "linux-isolated-process",
        executable: "/usr/bin/unshare",
        nodeExecutable: nodeWorker.executable,
        nodeIdentity: nodeWorker.identity,
        accounting: "cgroup-memory",
        cgroupRoot: LINUX_CGROUP_ROOT,
      },
      MIN_PROCESS_MEMORY_BYTES,
    );
    prerequisite = "memory accounting readback";
    const current = readFileSync(`${cgroup.path}/memory.current`, "utf8").trim();
    const max = readFileSync(`${cgroup.path}/memory.max`, "utf8").trim();
    prerequisite = "child kill, drain and removal";
    cgroup.release();
    return /^\d+$/u.test(current) && max === String(MIN_PROCESS_MEMORY_BYTES)
      ? null
      : "Linux cgroup memory accounting or memory.max verification failed";
  } catch {
    return `Linux delegated cgroup ${prerequisite} failed`;
  }
}

function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}

const AUTHORITY_PROBE_SOURCE = String.raw`
const fs = require("node:fs");
const net = require("node:net");
const osDenied = (error) => error !== null && ["EACCES", "EPERM", "ENOENT", "ENOTDIR", "ERR_ACCESS_DENIED"].includes(error.code);
let fsDeniedByOs = false;
try { fs.readFileSync("/etc/hosts", "utf8"); } catch (error) { fsDeniedByOs = osDenied(error); }
let cgroupDeniedByOs = false;
try { fs.readFileSync("/sys/fs/cgroup/cgroup.procs", "utf8"); } catch (error) { cgroupDeniedByOs = osDenied(error); }
let networkDone = false;
let networkDeniedByOs = false;
try {
  const socket = net.createConnection({ host: "192.0.2.1", port: 9 });
  socket.once("error", (error) => {
    networkDone = true;
    networkDeniedByOs = ["EACCES", "EHOSTUNREACH", "ENETUNREACH", "EPERM", "ERR_ACCESS_DENIED"].includes(error.code);
    socket.destroy();
  });
  socket.once("connect", () => { networkDone = true; socket.destroy(); });
  socket.setTimeout(250, () => { networkDone = true; socket.destroy(); });
} catch (error) { networkDone = true; networkDeniedByOs = osDenied(error); }
let unixSocketDone = false;
let unixSocketDeniedByOs = false;
try {
  const socket = net.createConnection({ path: "/run/sytui-component-boundary.sock" });
  socket.once("error", (error) => {
    unixSocketDone = true;
    unixSocketDeniedByOs = osDenied(error);
    socket.destroy();
  });
  socket.once("connect", () => { unixSocketDone = true; socket.destroy(); });
  socket.setTimeout(250, () => { unixSocketDone = true; socket.destroy(); });
} catch (error) { unixSocketDone = true; unixSocketDeniedByOs = osDenied(error); }
let hostProcessDeniedByOs = false;
const hostPid = Number(process.env.SYTUI_BOUNDARY_HOST_PID);
try { process.kill(hostPid, 0); } catch (error) { hostProcessDeniedByOs = ["EPERM", "ESRCH"].includes(error.code); }
setTimeout(() => {
  if (
    fsDeniedByOs &&
    cgroupDeniedByOs &&
    networkDone &&
    networkDeniedByOs &&
    unixSocketDone &&
    unixSocketDeniedByOs &&
    hostProcessDeniedByOs
  ) process.stdout.write("contained");
  else process.exitCode = 71;
 }, 350);
`;

const NAMESPACE_PROBE_SOURCE = String.raw`
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
// A sealed memfd has no reopenable execPath; procfs retains the exact running image.
const child = spawnSync("/proc/self/exe", ["--permission", "-e", "process.stdout.write(String(process.pid))"], { encoding: "utf8" });
let hostProcessDenied = false;
try { process.kill(Number(process.env.SYTUI_BOUNDARY_HOST_PID), 0); } catch (error) { hostProcessDenied = ["EPERM", "ESRCH"].includes(error.code); }
let cgroupDenied = false;
try { fs.readFileSync("/sys/fs/cgroup/cgroup.procs", "utf8"); } catch (error) { cgroupDenied = ["EACCES", "EPERM", "ENOENT", "ENOTDIR", "ERR_ACCESS_DENIED"].includes(error.code); }
const checks = [
  ["init pid", process.pid === 1],
  ["child exit", child.status === 0],
  ["child pid", /^[1-9]\d*$/u.test(child.stdout) && Number.isSafeInteger(Number(child.stdout)) && Number(child.stdout) > 1],
  ["host process denial", hostProcessDenied],
  ["cgroup denial", cgroupDenied],
];
const failed = checks.find(([, passed]) => !passed);
if (failed === undefined) process.stdout.write("contained");
else {
  process.stderr.write("sytui-namespace-check:" + failed[0] + "\n");
  process.exitCode = 71;
}
`;
