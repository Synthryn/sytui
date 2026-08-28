import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  constants,
  fstatSync,
  lstatSync,
  mkdtempSync,
  openSync,
  opendirSync,
  readSync,
} from "node:fs";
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
  PRIVATE_RUNTIME_QUARANTINE_PATTERN,
  PRIVATE_RUNTIME_ROOT,
  PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES,
  PRIVATE_RUNTIME_SCAVENGE_MAX_MS,
  PRIVATE_RUNTIME_SCAVENGE_MAX_WORK,
  capturePrivateRuntimeDirectoryOwnership,
  closePrivateRuntimeDescriptor,
  closePrivateRuntimeQuarantine,
  createCleanupBudget,
  hasCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  removePrivateRuntimeDirectory,
  reclaimPrivateRuntimeQuarantine,
  samePrivateRuntimeDirectoryOwnership,
  writePrivateRuntimeBytes,
  type CleanupBudget,
  type PrivateRuntimeDirectoryOwnership,
  type PrivateRuntimeLease,
  type PrivateRuntimeOwnership,
  type PrivateRuntimeQuarantine,
} from "./private-runtime-cleanup.ts";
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
const PRIVATE_RUNTIME_DIRECTORY_PATTERN = /^sytui-node-worker-(\d+)-[A-Za-z0-9]+$/u;
const PRIVATE_RUNTIME_OWNER_PATTERN =
  /^sytui-node-worker-owner-v1\npid=(\d+)\nstart=([A-Za-z0-9_-]+)\n$/u;
const NODE_WORKER_PROBE_TIMEOUT_MS = 2_000;
const NODE_WORKER_PROBE_MAX_BUFFER = 64 * 1024;
const NODE_WORKER_ENV = {
  NODE_NO_WARNINGS: "1",
  NODE_OPTIONS: "",
  PATH: "/usr/bin:/bin",
};
const PRIVATE_RUNTIME_SCAVENGE_DIRECTORY_MAX_WORK = Math.floor(
  PRIVATE_RUNTIME_SCAVENGE_MAX_WORK / 2,
);
const PRIVATE_RUNTIME_SCAVENGE_DIRECTORY_MAX_MS = Math.floor(PRIVATE_RUNTIME_SCAVENGE_MAX_MS / 2);

const privateRuntimeLeases = new Map<string, PrivateRuntimeLease>();
const privateRuntimeQuarantines = new Map<string, PrivateRuntimeQuarantine>();
let privateRuntimeCleanupRegistered = false;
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

/** Initialize process identity and reclaim abandoned private runtimes on first host use. */
export function initializePrivateRuntime(): void {
  if (privateRuntimeInitialization !== "uninitialized") return;
  privateRuntimeInitialization = "initializing";
  try {
    const processId = process.pid;
    const processStart = processStartToken(processId);
    scavengePrivateRuntimeDirectories();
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

export function createPrivateRuntimeLease(): PrivateRuntimeLease | null {
  let directory: string | null = null;
  let directoryOwnership: PrivateRuntimeDirectoryOwnership | null = null;
  let lockDescriptor: number | null = null;
  try {
    initializePrivateRuntime();
    directory = mkdtempSync(
      join(PRIVATE_RUNTIME_ROOT, `${PRIVATE_RUNTIME_PREFIX}${String(hostProcessIdValue())}-`),
    );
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
    directoryOwnership = capturePrivateRuntimeDirectoryOwnership(directory);
    if (directoryOwnership === null) throw new Error("private Node worker directory is invalid");
    const finalDirectory = capturePrivateRuntimeDirectoryOwnership(directory);
    if (
      finalDirectory === null ||
      !samePrivateRuntimeDirectoryOwnership(directoryOwnership, finalDirectory)
    ) {
      throw new Error("private Node worker directory changed while it was created");
    }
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
  if (quarantine !== undefined) closePrivateRuntimeDescriptor(quarantine.parentLockDescriptor);
  closePrivateRuntimeDescriptor(lease.lockDescriptor);
}

function registerPrivateRuntimeCleanup(): void {
  if (privateRuntimeCleanupRegistered) return;
  privateRuntimeCleanupRegistered = true;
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
  for (const lease of privateRuntimeLeases.values()) {
    if (!hasCleanupBudget(budget)) break;
    releaseTrackedPrivateRuntimeLease(lease, budget);
  }
}

function ownerRecord(pid: number, startToken: string): Uint8Array {
  return encodeUtf8(`${PRIVATE_RUNTIME_OWNER_HEADER}\npid=${String(pid)}\nstart=${startToken}\n`);
}

function scavengePrivateRuntimeDirectories(): void {
  const budget = createCleanupBudget(
    PRIVATE_RUNTIME_SCAVENGE_MAX_WORK,
    PRIVATE_RUNTIME_SCAVENGE_MAX_MS,
  );
  const processCache = new Map<number, ProcessStartTokenStatus>();
  let root;
  try {
    root = opendirSync(PRIVATE_RUNTIME_ROOT, { bufferSize: 16 });
  } catch {
    return;
  }
  let entries = 0;
  try {
    while (entries < PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES && hasCleanupBudget(budget)) {
      const entry = root.readSync();
      if (entry === null) break;
      entries += 1;
      if (!entry.isDirectory()) continue;
      const directory = join(PRIVATE_RUNTIME_ROOT, entry.name);
      const match = PRIVATE_RUNTIME_DIRECTORY_PATTERN.exec(entry.name);
      if (match?.[1] !== undefined) {
        runScavengeDirectory(budget, (directoryBudget) =>
          scavengeRuntimeDirectory(directory, Number(match[1]), processCache, directoryBudget),
        );
        continue;
      }
      const quarantineMatch = PRIVATE_RUNTIME_QUARANTINE_PATTERN.exec(entry.name);
      if (quarantineMatch?.[1] !== undefined) {
        runScavengeDirectory(budget, (directoryBudget) =>
          scavengeRuntimeQuarantine(
            directory,
            Number(quarantineMatch[1]),
            processCache,
            directoryBudget,
          ),
        );
      }
    }
  } catch {
    // A bounded scavenger leaves unresolved entries for the next process.
  } finally {
    root.closeSync();
  }
}

function runScavengeDirectory(
  parent: CleanupBudget,
  action: (budget: CleanupBudget) => void,
): void {
  const remainingWork = Math.max(0, parent.maxWork - parent.work);
  const directoryDeadline =
    process.hrtime.bigint() + BigInt(PRIVATE_RUNTIME_SCAVENGE_DIRECTORY_MAX_MS) * 1_000_000n;
  const budget: CleanupBudget = {
    deadline: directoryDeadline < parent.deadline ? directoryDeadline : parent.deadline,
    maxWork: Math.min(PRIVATE_RUNTIME_SCAVENGE_DIRECTORY_MAX_WORK, remainingWork),
    work: 0,
  };
  try {
    action(budget);
  } finally {
    parent.work += budget.work;
  }
}

function scavengeRuntimeDirectory(
  directory: string,
  directoryPid: number,
  processCache: Map<number, ProcessStartTokenStatus>,
  budget: CleanupBudget,
): void {
  const ownership = readPrivateRuntimeOwnership(directory, directoryPid, budget);
  if (ownership === null || ownerProcessStatus(ownership.owner, processCache) !== "dead") return;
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
  processCache: Map<number, ProcessStartTokenStatus>,
  budget: CleanupBudget,
): void {
  const ownership = readPrivateRuntimeOwnership(directory, directoryPid, budget);
  if (ownership === null || ownerProcessStatus(ownership.owner, processCache) !== "dead") return;
  reclaimPrivateRuntimeQuarantine(directory, ownership, ownership.ownerBytes, budget);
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

function ownerProcessStatus(
  owner: PrivateRuntimeOwner,
  processCache: Map<number, ProcessStartTokenStatus>,
): OwnerProcessStatus {
  let observed = processCache.get(owner.pid);
  if (observed === undefined) {
    observed = processStartTokenStatus(owner.pid);
    processCache.set(owner.pid, observed);
  }
  if (observed.kind === "unknown") return "unknown";
  if (observed.kind === "dead") return "dead";
  return observed.token === owner.startToken ? "live" : "unknown";
}

type OwnerProcessStatus = "live" | "dead" | "unknown";
type ProcessStartTokenStatus =
  | Readonly<{ readonly kind: "live"; readonly token: string }>
  | Readonly<{ readonly kind: "dead" }>
  | Readonly<{ readonly kind: "unknown" }>;

function processStartTokenStatus(pid: number): ProcessStartTokenStatus {
  if (process.platform === "linux") {
    try {
      const token = linuxProcessStartToken(readLinuxProcessStat(pid));
      return token === null ? { kind: "unknown" as const } : { kind: "live" as const, token };
    } catch (cause: unknown) {
      return isErrno(cause, "ENOENT") ? { kind: "dead" as const } : { kind: "unknown" as const };
    }
  }
  if (process.platform === "darwin") {
    let result: ReturnType<typeof spawnSync>;
    try {
      result = spawnSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
        cwd: "/",
        env: { ...NODE_WORKER_ENV, LC_ALL: "C" },
        timeout: NODE_WORKER_PROBE_TIMEOUT_MS,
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

function readLinuxProcessStat(pid: number): string {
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
