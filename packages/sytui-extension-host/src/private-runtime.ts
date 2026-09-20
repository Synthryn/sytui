import { constants, fstatSync, lstatSync, mkdtempSync, openSync, readSync } from "node:fs";
import { basename, join } from "node:path";
import {
  PRIVATE_RUNTIME_CLEANUP_MAX_MS,
  PRIVATE_RUNTIME_CLEANUP_MAX_WORK,
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_LEGACY_ROOT,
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
  ensurePrivateRuntimeRoot,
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
import {
  privateRuntimeProcessStartToken,
  privateRuntimeProcessStatus,
  type PrivateRuntimeProcessOwner,
} from "./private-runtime-process.ts";
import { copyBytes, decodeUtf8, encodeUtf8 } from "./trusted-bytes.ts";
import {
  reconcilePrivateRuntimeCleanupJournal,
  type NativeCleanupJournalOutcome,
} from "./private-runtime-cleanup-journal.ts";

export type { PrivateRuntimeLease, PrivateRuntimeOwnership } from "./private-runtime-cleanup.ts";

const REFLECT_APPLY = Reflect.apply;
const PROCESS_ONCE = process.once.bind(process);
const PRIVATE_RUNTIME_OWNER_PATTERN =
  /^sytui-node-worker-owner-v1\npid=(\d+)\nstart=([A-Za-z0-9_-]+)\n$/u;
const privateRuntimeLeases = new Map<string, PrivateRuntimeLease>();
const privateRuntimeQuarantines = new Map<string, PrivateRuntimeQuarantine>();
let privateRuntimeCleanupRegistered = false;
let privateRuntimeCleanupNextDirectory: string | null = null;
let privateRuntimeInitialization: "uninitialized" | "initializing" | "initialized" =
  "uninitialized";
let hostProcessId: number | null = null;
let hostProcessStartToken: string | null = null;

type PrivateRuntimeOwner = PrivateRuntimeProcessOwner;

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
  if (!ensurePrivateRuntimeRoot()) throw new Error("private runtime root is not attested");
  privateRuntimeInitialization = "initializing";
  try {
    const processId = process.pid;
    const processStart = privateRuntimeProcessStartToken(processId);
    const before = reconcilePrivateRuntimeCleanupJournal();
    requirePrivateRuntimeCleanupProgress(before, true);
    scavenge();
    const middle = reconcilePrivateRuntimeCleanupJournal();
    requirePrivateRuntimeCleanupProgress(middle, true);
    const after = reconcilePrivateRuntimeCleanupJournal();
    requirePrivateRuntimeCleanupProgress(after, false);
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

function requirePrivateRuntimeCleanupProgress(
  outcome: NativeCleanupJournalOutcome,
  allowRetained: boolean,
): void {
  if (outcome === "disposed" || (allowRetained && outcome === "retained")) return;
  const code = `SYTUI_PRIVATE_RUNTIME_CLEANUP_${outcome.toUpperCase()}`;
  if (outcome === "unsupported")
    throw new Error(`${code}: private runtime cleanup requires macOS or Linux`);
  if (outcome === "busy" || outcome === "budget" || outcome === "retained")
    throw new Error(`${code}: cleanup is incomplete; retry after the active transaction exits`);
  throw new Error(
    `${code}: cleanup authority is uncertain; stop SyTUI processes, inspect the exact attested root, and remove only confirmed residue`,
  );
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
  let createdDirectory: string | null = null;
  let directoryOwnership: PrivateRuntimeDirectoryOwnership | null = null;
  let directoryDescriptor: number | null = null;
  let lockDescriptor: number | null = null;
  let rootDescriptor: number | null = null;
  try {
    initializePrivateRuntime();
    const root = openPrivateRuntimeRoot();
    if (root === null) return null;
    rootDescriptor = root.descriptor;
    const rootPath = privateRuntimeDescriptorPath(rootDescriptor);
    if (rootPath === null) return null;
    createdDirectory = mkdtempSync(
      join(rootPath, `${PRIVATE_RUNTIME_PREFIX}${String(hostProcessIdValue())}-`),
    );
    if (!matchesPrivateRuntimeRoot(rootDescriptor, root.identity))
      throw new Error("private runtime root changed while runtime was created");
    // /proc/self/fd paths expire with rootDescriptor; retain the canonical path in the lease.
    directory = join(PRIVATE_RUNTIME_ROOT, basename(createdDirectory));
    directoryOwnership = capturePrivateRuntimeDirectoryOwnership(createdDirectory);
    if (directoryOwnership === null) throw new Error("private Node worker directory is invalid");
    directoryDescriptor = openSync(
      createdDirectory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const directoryStats = fstatSync(directoryDescriptor, { bigint: false });
    if (
      !samePrivateRuntimeDirectoryOwnership(directoryOwnership, {
        directoryDevice: directoryStats.dev,
        directoryInode: directoryStats.ino,
      })
    )
      throw new Error("private Node worker directory descriptor changed");
    const directoryPath =
      process.platform === "linux"
        ? `/proc/self/fd/${String(directoryDescriptor)}`
        : createdDirectory;
    lockDescriptor = openSync(
      join(directoryPath, PRIVATE_RUNTIME_OWNER_FILE),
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
    const finalDirectory = capturePrivateRuntimeDirectoryOwnership(createdDirectory);
    if (
      finalDirectory === null ||
      !samePrivateRuntimeDirectoryOwnership(directoryOwnership, finalDirectory)
    ) {
      throw new Error("private Node worker directory changed while it was created");
    }
    if (!matchesPrivateRuntimeRoot(rootDescriptor, root.identity))
      throw new Error("private runtime root changed while runtime was finalized");
    const retainedRootDescriptor = rootDescriptor;
    const retainedDirectoryDescriptor = directoryDescriptor;
    if (retainedDirectoryDescriptor === null)
      throw new Error("private runtime directory descriptor unavailable");
    const retainedDescriptor = lockDescriptor;
    if (retainedRootDescriptor === null || retainedDescriptor === null)
      throw new Error("private runtime descriptors unavailable");
    rootDescriptor = null;
    directoryDescriptor = null;
    lockDescriptor = null;
    const lease = {
      directory,
      rootDescriptor: retainedRootDescriptor,
      directoryDescriptor: retainedDirectoryDescriptor,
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
    if (directoryDescriptor !== null) closePrivateRuntimeDescriptor(directoryDescriptor);
    if (lockDescriptor !== null) closePrivateRuntimeDescriptor(lockDescriptor);
    if (createdDirectory !== null && directoryOwnership !== null) {
      const result = removePrivateRuntimeDirectory(
        createdDirectory,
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
  closePrivateRuntimeDescriptor(lease.directoryDescriptor);
  closePrivateRuntimeDescriptor(lease.rootDescriptor);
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
  if (ownership === null || privateRuntimeProcessStatus(ownership.owner, budget) !== "dead") return;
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
    const status = privateRuntimeProcessStatus(ownership.owner, budget);
    if (status !== "dead" && status !== "reused") return;
    const result = reclaimPrivateRuntimeQuarantine(
      directory,
      ownership,
      ownership.ownerBytes,
      budget,
    );
    if (result.quarantine !== null) closePrivateRuntimeQuarantine(result.quarantine);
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
  if (PRIVATE_RUNTIME_LEGACY_ROOT !== PRIVATE_RUNTIME_ROOT) {
    scavengePrivateRuntimeDirectoriesImpl(
      (directory, directoryPid, budget, ownerStartToken) =>
        scavengeRuntimeDirectory(directory, directoryPid, budget, ownerStartToken),
      (directory, directoryPid, budget, ownerStartToken) =>
        scavengeRuntimeQuarantine(directory, directoryPid, budget, ownerStartToken),
      PRIVATE_RUNTIME_LEGACY_ROOT,
    );
  }
  scavengePrivateRuntimeDirectoriesImpl(
    (directory, directoryPid, budget, ownerStartToken) =>
      scavengeRuntimeDirectory(directory, directoryPid, budget, ownerStartToken),
    (directory, directoryPid, budget, ownerStartToken) =>
      scavengeRuntimeQuarantine(directory, directoryPid, budget, ownerStartToken),
    PRIVATE_RUNTIME_ROOT,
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

export const ownerlessProcessStatus = privateRuntimeProcessStatus;
