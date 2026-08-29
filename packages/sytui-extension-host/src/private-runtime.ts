import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { constants, fstatSync, lstatSync, mkdtempSync, openSync, readSync } from "node:fs";
import { join } from "node:path";
import {
  PRIVATE_RUNTIME_CLEANUP_MAX_MS,
  PRIVATE_RUNTIME_CLEANUP_MAX_WORK,
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNER_BYTES,
  PRIVATE_RUNTIME_OWNER_FILE,
  PRIVATE_RUNTIME_OWNER_HEADER,
  PRIVATE_RUNTIME_OWNER_READ_BYTES,
  PRIVATE_RUNTIME_PREFIX,
  PRIVATE_RUNTIME_ROOT,
  capturePrivateRuntimeDirectoryOwnership,
  closePrivateRuntimeDescriptor,
  closePrivateRuntimeQuarantine,
  createCleanupBudget,
  hasCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  matchesPrivateRuntimeRoot,
  openPrivateRuntimeRoot,
  removePrivateRuntimeDirectory,
  reclaimPrivateRuntimeOwnerlessQuarantine,
  reclaimPrivateRuntimeQuarantine,
  samePrivateRuntimeDirectoryOwnership,
  writePrivateRuntimeBytes,
  type CleanupBudget,
  type PrivateRuntimeDirectoryOwnership,
  type PrivateRuntimeLease,
  type PrivateRuntimeOwnership,
  type PrivateRuntimeQuarantine,
} from "./private-runtime-cleanup.ts";
import { scavengePrivateRuntimeDirectories as scavengePrivateRuntimeDirectoriesImpl } from "./private-runtime-scavenge.ts";
import { consumeCleanupBudget } from "./private-runtime-shared.ts";
import { copyBytes, decodeProcessOutput, decodeUtf8, encodeUtf8 } from "./trusted-bytes.ts";

export type { PrivateRuntimeLease, PrivateRuntimeOwnership } from "./private-runtime-cleanup.ts";

const REFLECT_APPLY = Reflect.apply;
const PROCESS_ONCE = process.once.bind(process);
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const OBJECT_HAS_OWN = Object.hasOwn;
const OBJECT_GET_PROTOTYPE_OF: (value: object) => object = Object.getPrototypeOf;
const HASH_FACTORY = createHash;
const HASH_PROBE = HASH_FACTORY("sha256");
const HASH_PROTOTYPE: object = OBJECT_GET_PROTOTYPE_OF(HASH_PROBE);
type Hash = ReturnType<typeof createHash>;
const HASH_UPDATE = captureMethod<Hash, [Uint8Array], Hash>(HASH_PROTOTYPE, "update");
const HASH_DIGEST = captureMethod<Hash, ["hex"], string>(HASH_PROTOTYPE, "digest");
const PRIVATE_RUNTIME_OWNER_PATTERN =
  /^sytui-node-worker-owner-v1\npid=(\d+)\nstart=([A-Za-z0-9_-]+)\n$/u;
const NODE_WORKER_PROBE_TIMEOUT_MS = 2_000;
const NODE_WORKER_PROBE_MAX_BUFFER = 64 * 1024;
const NODE_WORKER_ENV = {
  NODE_NO_WARNINGS: "1",
  NODE_OPTIONS: "",
  PATH: "/usr/bin:/bin",
};
const privateRuntimeLeases = new Map<string, PrivateRuntimeLease>();
const privateRuntimeQuarantines = new Map<string, PrivateRuntimeQuarantine>();
let privateRuntimeCleanupRegistered = false;
let privateRuntimeCleanupNextDirectory: string | null = null;
let privateRuntimeInitialization: "uninitialized" | "initializing" | "initialized" =
  "uninitialized";
let hostProcessId: number | null = null;
let hostProcessStartToken: string | null = null;

interface PrivateRuntimeOwner {
  readonly pid: number;
  readonly startToken: string;
}

interface PrivateRuntimeOwnershipRecord extends PrivateRuntimeOwnership {
  readonly owner: PrivateRuntimeOwner;
  readonly ownerBytes: Uint8Array;
}

export type PrivateRuntimeScavenge = () => void;

/** Initialize process identity and reclaim abandoned private runtimes on first host use. */
export function initializePrivateRuntime(
  scavenge: PrivateRuntimeScavenge = scavengePrivateRuntimeDirectories,
): void {
  if (privateRuntimeInitialization !== "uninitialized") return;
  privateRuntimeInitialization = "initializing";
  try {
    const processId = process.pid;
    const processStart = processStartToken(processId);
    scavenge();
    hostProcessId = processId;
    hostProcessStartToken = processStart;
    privateRuntimeInitialization = "initialized";
  } catch (cause: unknown) {
    hostProcessId = null;
    hostProcessStartToken = null;
    privateRuntimeInitialization = "uninitialized";
    throw cause;
  }
}

function hostProcessIdValue(): number {
  if (hostProcessId !== null) return hostProcessId;
  initializePrivateRuntime();
  return hostProcessId ?? process.pid;
}

function privateRuntimeDescriptorPath(descriptor: number): string | null {
  if (process.platform !== "linux") return PRIVATE_RUNTIME_ROOT;
  const descriptorPath = `/proc/self/fd/${String(descriptor)}`;
  try {
    lstatSync(descriptorPath);
    return descriptorPath;
  } catch {
    return null;
  }
}

export function createPrivateRuntimeLease(): PrivateRuntimeLease | null {
  let directory: string | null = null;
  let directoryOwnership: PrivateRuntimeDirectoryOwnership | null = null;
  let lockDescriptor: number | null = null;
  let rootDescriptor: number | null = null;
  try {
    initializePrivateRuntime();
    const root = openPrivateRuntimeRoot();
    if (root === null) return null;
    rootDescriptor = root.descriptor;
    const rootPath = privateRuntimeDescriptorPath(rootDescriptor);
    if (rootPath === null) return null;
    directory = mkdtempSync(
      join(rootPath, `${PRIVATE_RUNTIME_PREFIX}${String(hostProcessIdValue())}-`),
    );
    if (!matchesPrivateRuntimeRoot(rootDescriptor, root.identity))
      throw new Error("private runtime root changed while runtime was created");
    directoryOwnership = capturePrivateRuntimeDirectoryOwnership(directory);
    if (directoryOwnership === null) throw new Error("private Node worker directory is invalid");
    lockDescriptor = openSync(
      join(directory, PRIVATE_RUNTIME_OWNER_FILE),
      constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
      PRIVATE_RUNTIME_LOCK_MODE,
    );
    writePrivateRuntimeBytes(
      lockDescriptor,
      ownerRecord(
        hostProcessIdValue(),
        hostProcessStartToken ?? `pid-${String(hostProcessIdValue())}`,
      ),
    );
    const lockStats = fstatSync(lockDescriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(lockStats)) throw new Error("private owner record is invalid");
    const finalDirectory = capturePrivateRuntimeDirectoryOwnership(directory);
    if (
      finalDirectory === null ||
      !samePrivateRuntimeDirectoryOwnership(directoryOwnership, finalDirectory)
    ) {
      throw new Error("private Node worker directory changed while it was created");
    }
    if (!matchesPrivateRuntimeRoot(rootDescriptor, root.identity))
      throw new Error("private runtime root changed while runtime was finalized");
    const retainedDescriptor = lockDescriptor;
    lockDescriptor = null;
    const lease = {
      directory,
      lockDescriptor: retainedDescriptor,
      directoryDevice: directoryOwnership.directoryDevice,
      directoryInode: directoryOwnership.directoryInode,
      lockDevice: lockStats.dev,
      lockInode: lockStats.ino,
    };
    privateRuntimeLeases.set(directory, lease);
    registerPrivateRuntimeCleanup();
    return lease;
  } catch {
    if (lockDescriptor !== null) closePrivateRuntimeDescriptor(lockDescriptor);
    if (directory !== null && directoryOwnership !== null) {
      const result = removePrivateRuntimeDirectory(
        directory,
        directoryOwnership,
        null,
        createCleanupBudget(PRIVATE_RUNTIME_CLEANUP_MAX_WORK, PRIVATE_RUNTIME_CLEANUP_MAX_MS),
        null,
        ownerRecord(
          hostProcessIdValue(),
          hostProcessStartToken ?? `pid-${String(hostProcessIdValue())}`,
        ),
      );
      if (result.quarantine !== null) closePrivateRuntimeQuarantine(result.quarantine);
    }
    return null;
  } finally {
    if (rootDescriptor !== null) closePrivateRuntimeDescriptor(rootDescriptor);
  }
}

export function releasePrivateRuntimeLease(lease: PrivateRuntimeLease): void {
  const tracked = privateRuntimeLeases.get(lease.directory);
  if (tracked === undefined || tracked.lockDescriptor !== lease.lockDescriptor) return;
  releaseTrackedPrivateRuntimeLease(
    tracked,
    createCleanupBudget(PRIVATE_RUNTIME_CLEANUP_MAX_WORK, PRIVATE_RUNTIME_CLEANUP_MAX_MS),
  );
}

function releaseTrackedPrivateRuntimeLease(
  lease: PrivateRuntimeLease,
  budget: CleanupBudget,
): void {
  const result = removePrivateRuntimeDirectory(
    lease.directory,
    lease,
    lease.lockDescriptor,
    budget,
    privateRuntimeQuarantines.get(lease.directory) ?? null,
    ownerRecord(
      hostProcessIdValue(),
      hostProcessStartToken ?? `pid-${String(hostProcessIdValue())}`,
    ),
  );
  if (result.quarantine !== null) privateRuntimeQuarantines.set(lease.directory, result.quarantine);
  if (!result.removed) return;
  const quarantine = privateRuntimeQuarantines.get(lease.directory);
  privateRuntimeQuarantines.delete(lease.directory);
  privateRuntimeLeases.delete(lease.directory);
  if (quarantine !== undefined) closePrivateRuntimeQuarantine(quarantine);
  closePrivateRuntimeDescriptor(lease.lockDescriptor);
}

function registerPrivateRuntimeCleanup(): void {
  if (privateRuntimeCleanupRegistered) return;
  privateRuntimeCleanupRegistered = true;
  REFLECT_APPLY(PROCESS_ONCE, process, [
    "beforeExit",
    () => {
      cleanupPrivateRuntimeDirectories(
        PRIVATE_RUNTIME_CLEANUP_MAX_WORK,
        PRIVATE_RUNTIME_CLEANUP_MAX_MS,
      );
    },
  ]);
  REFLECT_APPLY(PROCESS_ONCE, process, [
    "exit",
    () => {
      cleanupPrivateRuntimeDirectories(
        PRIVATE_RUNTIME_CLEANUP_MAX_WORK,
        PRIVATE_RUNTIME_CLEANUP_MAX_MS,
      );
    },
  ]);
}

/** Release active private runtime leases without changing the host process policy. */
export function cleanupPrivateRuntime(): void {
  cleanupPrivateRuntimeDirectories(
    PRIVATE_RUNTIME_CLEANUP_MAX_WORK,
    PRIVATE_RUNTIME_CLEANUP_MAX_MS,
  );
}

function cleanupPrivateRuntimeDirectories(maxWork: number, maxMilliseconds: number): void {
  const budget = createCleanupBudget(maxWork, maxMilliseconds);
  const leases = [...privateRuntimeLeases.values()];
  if (leases.length === 0) {
    privateRuntimeCleanupNextDirectory = null;
    return;
  }
  const cursorIndex =
    privateRuntimeCleanupNextDirectory === null
      ? -1
      : leases.findIndex((lease) => lease.directory === privateRuntimeCleanupNextDirectory);
  const start = cursorIndex < 0 ? 0 : cursorIndex;
  for (let offset = 0; offset < leases.length && hasCleanupBudget(budget); offset += 1) {
    const index = (start + offset) % leases.length;
    const lease = leases[index];
    const next = leases[(index + 1) % leases.length];
    if (lease === undefined || next === undefined) continue;
    privateRuntimeCleanupNextDirectory = next.directory;
    if (!hasCleanupBudget(budget)) break;
    releaseTrackedPrivateRuntimeLease(lease, budget);
  }
  if (privateRuntimeLeases.size === 0) privateRuntimeCleanupNextDirectory = null;
}

function ownerRecord(pid: number, startToken: string): Uint8Array {
  return encodeUtf8(`${PRIVATE_RUNTIME_OWNER_HEADER}\npid=${String(pid)}\nstart=${startToken}\n`);
}

function scavengeRuntimeDirectory(
  directory: string,
  directoryPid: number,
  budget: CleanupBudget,
  _ownerStartToken: string | null,
): void {
  const ownership = readPrivateRuntimeOwnership(directory, directoryPid, budget);
  if (ownership === null || ownerProcessStatus(ownership.owner, budget) !== "dead") return;
  const result = removePrivateRuntimeDirectory(
    directory,
    ownership,
    null,
    budget,
    null,
    ownership.ownerBytes,
  );
  if (result.quarantine !== null) closePrivateRuntimeQuarantine(result.quarantine);
}

function scavengeRuntimeQuarantine(
  directory: string,
  directoryPid: number,
  budget: CleanupBudget,
  ownerStartToken: string | null,
): void {
  const ownership = readPrivateRuntimeOwnership(directory, directoryPid, budget);
  if (ownership !== null) {
    if (ownerProcessStatus(ownership.owner, budget) !== "dead") return;
    reclaimPrivateRuntimeQuarantine(directory, ownership, ownership.ownerBytes, budget);
    return;
  }
  if (ownerStartToken === null) return;
  const ownerlessStatus = ownerlessProcessStatus(
    { pid: directoryPid, startToken: ownerStartToken },
    budget,
  );
  if (ownerlessStatus !== "dead" && ownerlessStatus !== "reused") return;
  const parentOwnership = capturePrivateRuntimeDirectoryOwnership(directory);
  if (parentOwnership === null) return;
  reclaimPrivateRuntimeOwnerlessQuarantine(directory, parentOwnership, budget);
}

function scavengePrivateRuntimeDirectories(): void {
  scavengePrivateRuntimeDirectoriesImpl(
    (directory, directoryPid, budget, ownerStartToken) =>
      scavengeRuntimeDirectory(directory, directoryPid, budget, ownerStartToken),
    (directory, directoryPid, budget, ownerStartToken) =>
      scavengeRuntimeQuarantine(directory, directoryPid, budget, ownerStartToken),
  );
}

function readPrivateRuntimeOwnership(
  directory: string,
  directoryPid: number,
  budget: CleanupBudget,
): PrivateRuntimeOwnershipRecord | null {
  let lockDescriptor: number | null = null;
  try {
    if (!hasCleanupBudget(budget)) return null;
    const directoryStats = lstatSync(directory);
    if (!isPrivateRuntimeDirectoryStats(directoryStats)) return null;
    lockDescriptor = openSync(
      join(directory, PRIVATE_RUNTIME_OWNER_FILE),
      constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const lockStats = fstatSync(lockDescriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(lockStats)) return null;
    const ownerData = readPrivateRuntimeOwner(lockDescriptor, budget);
    if (ownerData === null || ownerData.owner.pid !== directoryPid) return null;
    const finalDirectoryStats = lstatSync(directory);
    const finalLockStats = fstatSync(lockDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(finalDirectoryStats) ||
      !isPrivateRuntimeLockStats(finalLockStats) ||
      finalDirectoryStats.dev !== directoryStats.dev ||
      finalDirectoryStats.ino !== directoryStats.ino ||
      finalLockStats.dev !== lockStats.dev ||
      finalLockStats.ino !== lockStats.ino
    )
      return null;
    return {
      owner: ownerData.owner,
      ownerBytes: ownerData.bytes,
      directoryDevice: directoryStats.dev,
      directoryInode: directoryStats.ino,
      lockDevice: lockStats.dev,
      lockInode: lockStats.ino,
    };
  } catch {
    return null;
  } finally {
    if (lockDescriptor !== null) closePrivateRuntimeDescriptor(lockDescriptor);
  }
}

function readPrivateRuntimeOwner(
  descriptor: number,
  budget: CleanupBudget,
): { readonly owner: PrivateRuntimeOwner; readonly bytes: Uint8Array } | null {
  const bytes = new Uint8Array(PRIVATE_RUNTIME_OWNER_READ_BYTES);
  let length = 0;
  while (length < bytes.byteLength && hasCleanupBudget(budget)) {
    const count = readSync(descriptor, bytes, length, bytes.byteLength - length, length);
    if (count <= 0) break;
    length += count;
    budget.work += 1;
  }
  if (length > PRIVATE_RUNTIME_OWNER_BYTES) return null;
  const value = decodeUtf8(bytes.subarray(0, length));
  const match = PRIVATE_RUNTIME_OWNER_PATTERN.exec(value);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  const pid = Number(match[1]);
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  return {
    owner: { pid, startToken: match[2] },
    bytes: copyBytes(bytes, 0, length),
  };
}

function ownerProcessStatus(owner: PrivateRuntimeOwner, budget: CleanupBudget): OwnerProcessStatus {
  const observed = processStartTokenStatus(owner.pid, budget);
  if (observed.kind === "unknown") return "unknown";
  if (observed.kind === "dead") return "dead";
  return observed.token === owner.startToken ? "live" : "reused";
}

export function ownerlessProcessStatus(
  owner: PrivateRuntimeOwner,
  budget: CleanupBudget,
): OwnerProcessStatus {
  const first = processStartTokenStatus(owner.pid, budget);
  if (first.kind === "dead") return "dead";
  if (first.kind !== "live") return "unknown";
  if (first.token === owner.startToken) return "live";

  // A single mismatch can race a PID exit and reuse; require a stable second probe.
  const second = processStartTokenStatus(owner.pid, budget);
  if (second.kind !== "live" || second.token === owner.startToken || second.token !== first.token)
    return "unknown";
  return "reused";
}

type OwnerProcessStatus = "live" | "dead" | "reused" | "unknown";
type ProcessStartTokenStatus =
  | Readonly<{ readonly kind: "live"; readonly token: string }>
  | Readonly<{ readonly kind: "dead" }>
  | Readonly<{ readonly kind: "unknown" }>;

function processStartTokenStatus(
  pid: number,
  budget: CleanupBudget | null = null,
): ProcessStartTokenStatus {
  if (process.platform === "linux") {
    try {
      const token = linuxProcessStartToken(readLinuxProcessStat(pid, budget));
      return token === null ? { kind: "unknown" as const } : { kind: "live" as const, token };
    } catch (cause: unknown) {
      return isErrno(cause, "ENOENT") ? { kind: "dead" as const } : { kind: "unknown" as const };
    }
  }
  if (process.platform === "darwin") {
    const timeout = darwinProbeTimeout(budget);
    if (timeout === null) return { kind: "unknown" };
    let result: ReturnType<typeof spawnSync>;
    try {
      if (budget !== null) consumeCleanupBudget(budget);
      result = spawnSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
        cwd: "/",
        env: { ...NODE_WORKER_ENV, LC_ALL: "C" },
        timeout,
        maxBuffer: NODE_WORKER_PROBE_MAX_BUFFER,
        windowsHide: true,
      });
    } catch {
      return { kind: "unknown" };
    }
    if (result.error !== undefined) return { kind: "unknown" };
    if (result.status === 1) return { kind: "dead" };
    if (result.status !== 0) return { kind: "unknown" };
    const output = decodeProcessOutput(result.stdout)?.trim();
    if (output === undefined || output.length === 0) return { kind: "unknown" };
    const hash = HASH_FACTORY("sha256");
    REFLECT_APPLY(HASH_UPDATE, hash, [encodeUtf8(output)]);
    return { kind: "live", token: REFLECT_APPLY(HASH_DIGEST, hash, ["hex"]) };
  }
  return { kind: "unknown" };
}

function darwinProbeTimeout(budget: CleanupBudget | null): number | null {
  if (budget === null) return NODE_WORKER_PROBE_TIMEOUT_MS;
  const remaining = budget.deadline - process.hrtime.bigint();
  if (remaining <= 0n || budget.work >= budget.maxWork) return null;
  const milliseconds = Number(remaining / 1_000_000n);
  return milliseconds > 0 ? Math.min(NODE_WORKER_PROBE_TIMEOUT_MS, milliseconds) : null;
}

function readLinuxProcessStat(pid: number, budget: CleanupBudget | null): string {
  if (budget !== null) consumeCleanupBudget(budget);
  const descriptor = openSync(
    `/proc/${String(pid)}/stat`,
    constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW,
  );
  try {
    const bytes = new Uint8Array(4_096);
    const count = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    return decodeUtf8(bytes.subarray(0, count));
  } finally {
    closePrivateRuntimeDescriptor(descriptor);
  }
}

function processStartToken(pid: number): string | null {
  const status = processStartTokenStatus(pid);
  return status.kind === "live" ? status.token : null;
}

function linuxProcessStartToken(value: string): string | null {
  const commandEnd = value.lastIndexOf(")");
  if (commandEnd < 0) return null;
  const fields = value
    .slice(commandEnd + 2)
    .trim()
    .split(/\s+/u);
  const startTime = fields[19];
  return startTime !== undefined && /^\d+$/u.test(startTime) ? startTime : null;
}

function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}

type CapturedMethod<Receiver, Arguments extends readonly unknown[], Result> = (
  this: Receiver,
  ...arguments_: Arguments
) => Result;

function captureMethod<Receiver, Arguments extends readonly unknown[], Result>(
  prototype: object,
  key: PropertyKey,
): CapturedMethod<Receiver, Arguments, Result> {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(prototype, key);
  if (descriptor === undefined || !OBJECT_HAS_OWN(descriptor, "value")) {
    throw new TypeError("required intrinsic method is unavailable");
  }
  const candidate: unknown = descriptor.value;
  if (!isCapturedMethod<Receiver, Arguments, Result>(candidate)) {
    throw new TypeError("required intrinsic method is unavailable");
  }
  return candidate;
}

function isCapturedMethod<Receiver, Arguments extends readonly unknown[], Result>(
  value: unknown,
): value is CapturedMethod<Receiver, Arguments, Result> {
  return typeof value === "function";
}
