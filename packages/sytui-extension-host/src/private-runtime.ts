import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  type Dirent,
  type Stats,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { decodeProcessOutput } from "./trusted-bytes.ts";

const PRIVATE_RUNTIME_ROOT = "/tmp" as const;
const PRIVATE_RUNTIME_PREFIX = "sytui-node-worker-" as const;
const PRIVATE_RUNTIME_OWNER_FILE = ".sytui-owner" as const;
const PRIVATE_RUNTIME_OWNER_HEADER = "sytui-node-worker-owner-v1" as const;
const PRIVATE_RUNTIME_OWNER_BYTES = 256;
const PRIVATE_RUNTIME_DIRECTORY_PATTERN = /^sytui-node-worker-(\d+)-[A-Za-z0-9]+$/u;
const PRIVATE_RUNTIME_OWNER_PATTERN =
  /^sytui-node-worker-owner-v1\npid=(\d+)\nstart=([A-Za-z0-9_-]+)\n$/u;
const PRIVATE_RUNTIME_NOFOLLOW = constants.O_NOFOLLOW;
const NODE_WORKER_PROBE_TIMEOUT_MS = 2_000;
const NODE_WORKER_PROBE_MAX_BUFFER = 64 * 1024;
const NODE_WORKER_ENV = {
  NODE_NO_WARNINGS: "1",
  NODE_OPTIONS: "",
  PATH: "/usr/bin:/bin",
};

const privateRuntimeLeases = new Map<string, PrivateRuntimeLease>();
let privateRuntimeCleanupRegistered = false;

const HOST_PROCESS_START_TOKEN = processStartToken(process.pid);
scavengePrivateRuntimeDirectories();

export interface PrivateRuntimeOwnership {
  readonly directoryDevice: number;
  readonly directoryInode: number;
  readonly lockDevice: number;
  readonly lockInode: number;
}

export interface PrivateRuntimeLease extends PrivateRuntimeOwnership {
  readonly directory: string;
  readonly lockDescriptor: number;
}

export function createPrivateRuntimeLease(): PrivateRuntimeLease | null {
  let directory: string | null = null;
  let lockDescriptor: number | null = null;
  try {
    directory = mkdtempSync(
      join(PRIVATE_RUNTIME_ROOT, `${PRIVATE_RUNTIME_PREFIX}${String(process.pid)}-`),
    );
    const lockPath = join(directory, PRIVATE_RUNTIME_OWNER_FILE);
    lockDescriptor = openSync(
      lockPath,
      constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
      0o600,
    );
    const owner = `${PRIVATE_RUNTIME_OWNER_HEADER}\npid=${String(process.pid)}\nstart=${
      HOST_PROCESS_START_TOKEN ?? `pid-${String(process.pid)}`
    }\n`;
    const bytes = Buffer.from(owner, "utf8");
    writeBytes(lockDescriptor, bytes);
    fsyncSync(lockDescriptor);
    const directoryStats = lstatSync(directory);
    const lockStats = fstatSync(lockDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(directoryStats) || !isPrivateRuntimeLockStats(lockStats)) {
      throw new Error("private Node worker ownership record is invalid");
    }
    const retainedDescriptor = lockDescriptor;
    lockDescriptor = null;
    const lease = {
      directory,
      lockDescriptor: retainedDescriptor,
      directoryDevice: directoryStats.dev,
      directoryInode: directoryStats.ino,
      lockDevice: lockStats.dev,
      lockInode: lockStats.ino,
    };
    privateRuntimeLeases.set(directory, lease);
    registerPrivateRuntimeCleanup();
    return lease;
  } catch {
    if (lockDescriptor !== null) {
      try {
        closeSync(lockDescriptor);
      } catch {
        // The ownership descriptor is private to this materialization attempt.
      }
    }
    if (directory !== null) removePrivateRuntimeDirectory(directory);
    return null;
  }
}

export function releasePrivateRuntimeLease(lease: PrivateRuntimeLease): void {
  privateRuntimeLeases.delete(lease.directory);
  try {
    closeSync(lease.lockDescriptor);
  } catch {
    // The ownership descriptor is private to this runtime and cannot be reused.
  }
  removePrivateRuntimeDirectory(lease.directory, lease, false);
}

function writeBytes(descriptor: number, bytes: Uint8Array): void {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const written = writeSync(descriptor, bytes, offset, bytes.byteLength - offset);
    if (!Number.isSafeInteger(written) || written <= 0) {
      throw new Error("private Node worker ownership record write made no progress");
    }
    offset += written;
  }
}

function registerPrivateRuntimeCleanup(): void {
  if (privateRuntimeCleanupRegistered) return;
  privateRuntimeCleanupRegistered = true;
  process.once("exit", cleanupPrivateRuntimeDirectories);
  process.once("SIGTERM", () => {
    cleanupPrivateRuntimeDirectories();
    process.exit(128 + 15);
  });
}

function cleanupPrivateRuntimeDirectories(): void {
  for (const lease of privateRuntimeLeases.values()) releasePrivateRuntimeLease(lease);
}

function removePrivateRuntimeDirectory(
  directory: string,
  ownership?: PrivateRuntimeOwnership,
  requireLock = true,
): void {
  try {
    if (
      ownership !== undefined &&
      (requireLock
        ? !matchesPrivateRuntimeOwnership(directory, ownership)
        : !matchesPrivateRuntimeDirectory(directory, ownership))
    ) {
      return;
    }
    chmodPrivateRuntimeDirectory(directory);
    if (
      ownership !== undefined &&
      (requireLock
        ? !matchesPrivateRuntimeOwnership(directory, ownership)
        : !matchesPrivateRuntimeDirectory(directory, ownership))
    ) {
      return;
    }
    rmSync(directory, { recursive: true, force: true });
  } catch {
    // Cleanup is best effort after the private runtime has been abandoned.
  }
}

function chmodPrivateRuntimeDirectory(directory: string): void {
  if (process.platform === "darwin") chmodPrivateRuntimePath(join(directory, "bin"));
  chmodPrivateRuntimePath(directory);
}

function chmodPrivateRuntimePath(path: string): void {
  try {
    const stats = lstatSync(path);
    if (stats.isDirectory()) chmodSync(path, 0o700);
  } catch (cause: unknown) {
    if (!isErrno(cause, "ENOENT")) throw cause;
  }
}

function scavengePrivateRuntimeDirectories(): void {
  let entries: readonly Dirent[];
  try {
    entries = readdirSync(PRIVATE_RUNTIME_ROOT, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const match = PRIVATE_RUNTIME_DIRECTORY_PATTERN.exec(entry.name);
    if (match?.[1] === undefined) continue;
    const directory = join(PRIVATE_RUNTIME_ROOT, entry.name);
    const ownership = readPrivateRuntimeOwnership(directory, Number(match[1]));
    if (ownership === null || ownerProcessStatus(ownership.owner) !== "dead") continue;
    removePrivateRuntimeDirectory(directory, ownership);
  }
}

interface PrivateRuntimeOwnershipRecord extends PrivateRuntimeOwnership {
  readonly owner: PrivateRuntimeOwner;
}

interface PrivateRuntimeOwner {
  readonly pid: number;
  readonly startToken: string;
}

function readPrivateRuntimeOwnership(
  directory: string,
  directoryPid: number,
): PrivateRuntimeOwnershipRecord | null {
  let lockDescriptor: number | null = null;
  try {
    const directoryStats = lstatSync(directory);
    if (!isPrivateRuntimeDirectoryStats(directoryStats)) return null;
    const lockPath = join(directory, PRIVATE_RUNTIME_OWNER_FILE);
    lockDescriptor = openSync(lockPath, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const lockStats = fstatSync(lockDescriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(lockStats)) return null;
    const owner = parsePrivateRuntimeOwner(readFileSync(lockDescriptor, "utf8"));
    if (owner === null || owner.pid !== directoryPid) return null;
    const finalDirectoryStats = lstatSync(directory);
    const finalLockStats = fstatSync(lockDescriptor, { bigint: false });
    if (
      !isPrivateRuntimeDirectoryStats(finalDirectoryStats) ||
      !isPrivateRuntimeLockStats(finalLockStats) ||
      finalDirectoryStats.dev !== directoryStats.dev ||
      finalDirectoryStats.ino !== directoryStats.ino ||
      finalLockStats.dev !== lockStats.dev ||
      finalLockStats.ino !== lockStats.ino
    ) {
      return null;
    }
    return {
      owner,
      directoryDevice: directoryStats.dev,
      directoryInode: directoryStats.ino,
      lockDevice: lockStats.dev,
      lockInode: lockStats.ino,
    };
  } catch {
    return null;
  } finally {
    if (lockDescriptor !== null) {
      try {
        closeSync(lockDescriptor);
      } catch {
        // The scavenger descriptor is private to this inspection.
      }
    }
  }
}

function parsePrivateRuntimeOwner(value: string): PrivateRuntimeOwner | null {
  if (value.length > PRIVATE_RUNTIME_OWNER_BYTES) return null;
  const match = PRIVATE_RUNTIME_OWNER_PATTERN.exec(value);
  if (match?.[1] === undefined || match[2] === undefined) return null;
  const pid = Number(match[1]);
  if (!Number.isSafeInteger(pid) || pid <= 0) return null;
  return { pid, startToken: match[2] };
}

function ownerProcessStatus(owner: PrivateRuntimeOwner): OwnerProcessStatus {
  const observed = processStartTokenStatus(owner.pid);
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
      const token = linuxProcessStartToken(readFileSync(`/proc/${String(pid)}/stat`, "utf8"));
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
    return { kind: "live", token: createHash("sha256").update(output).digest("hex") };
  }
  return { kind: "unknown" };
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

function isPrivateRuntimeDirectoryStats(stats: Stats): boolean {
  const uid = currentUserId();
  return (
    stats.isDirectory() &&
    uid !== null &&
    stats.uid === uid &&
    (stats.mode & 0o077) === 0 &&
    Number.isSafeInteger(stats.dev) &&
    Number.isSafeInteger(stats.ino)
  );
}

function isPrivateRuntimeLockStats(stats: Stats): boolean {
  const uid = currentUserId();
  return (
    stats.isFile() &&
    uid !== null &&
    stats.uid === uid &&
    (stats.mode & 0o077) === 0 &&
    Number.isSafeInteger(stats.dev) &&
    Number.isSafeInteger(stats.ino)
  );
}

function currentUserId(): number | null {
  return typeof process.getuid === "function" ? process.getuid() : null;
}

function matchesPrivateRuntimeOwnership(
  directory: string,
  ownership: PrivateRuntimeOwnership,
): boolean {
  try {
    const directoryStats = lstatSync(directory);
    const lockStats = lstatSync(join(directory, PRIVATE_RUNTIME_OWNER_FILE));
    return (
      matchesPrivateRuntimeDirectoryStats(directoryStats, ownership) &&
      isPrivateRuntimeLockStats(lockStats) &&
      lockStats.dev === ownership.lockDevice &&
      lockStats.ino === ownership.lockInode
    );
  } catch {
    return false;
  }
}

function matchesPrivateRuntimeDirectory(
  directory: string,
  ownership: PrivateRuntimeOwnership,
): boolean {
  try {
    return matchesPrivateRuntimeDirectoryStats(lstatSync(directory), ownership);
  } catch {
    return false;
  }
}

function matchesPrivateRuntimeDirectoryStats(
  stats: Stats,
  ownership: PrivateRuntimeOwnership,
): boolean {
  return (
    isPrivateRuntimeDirectoryStats(stats) &&
    stats.dev === ownership.directoryDevice &&
    stats.ino === ownership.directoryInode
  );
}

function isErrno(cause: unknown, code: string): boolean {
  return cause instanceof Error && "code" in cause && cause.code === code;
}
