import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import {
  PRIVATE_RUNTIME_DIRECTORY_MODE,
  PRIVATE_RUNTIME_LEGACY_ROOT,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_ROOT,
  PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES,
  closePrivateRuntimeDescriptor,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  writePrivateRuntimeBytes,
  type CleanupBudget,
} from "./private-runtime-cleanup.ts";
import {
  canonicalPrivateRuntimePath,
  consumeCleanupBudget,
  isErrno,
} from "./private-runtime-shared.ts";
import type { ScavengeParent } from "./private-runtime-scavenge.ts";
import { decodeUtf8, encodeUtf8 } from "./trusted-bytes.ts";

export const PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER = ".sytui-scavenge-root" as const;

const PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER_HEADER = "sytui-scavenge-root-v1";
const PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER_BYTES = 128;
const PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER_HEADER}\\ndevice=(\\d+)\\ninode=(\\d+)\\n$`,
  "u",
);

interface ScavengeRootMarker {
  readonly device: number;
  readonly inode: number;
  readonly fileDevice: number;
  readonly fileInode: number;
}

export function defaultScavengeRuntimeRoot(isScavengeStateName: (name: string) => boolean): string {
  const currentRoot = canonicalPrivateRuntimePath(PRIVATE_RUNTIME_ROOT);
  const legacyRoot = validatedLegacyRuntimeRoot(currentRoot);
  if (legacyRoot !== null && hasValidScavengeRootMarker(legacyRoot)) return legacyRoot;
  try {
    lstatSync(currentRoot);
  } catch (cause: unknown) {
    return isErrno(cause, "ENOENT") && legacyRoot !== null ? legacyRoot : currentRoot;
  }
  return legacyRoot !== null && hasLegacyScavengeState(legacyRoot, isScavengeStateName)
    ? legacyRoot
    : currentRoot;
}

export function ensureScavengeRootMarker(parent: ScavengeParent, budget: CleanupBudget): boolean {
  const path = join(parent.path, PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER);
  try {
    const current = lstatSync(path);
    const marker = readScavengeRootMarker(path);
    return (
      marker !== null &&
      current.nlink === 1 &&
      current.dev === marker.fileDevice &&
      current.ino === marker.fileInode &&
      marker.device === parent.device &&
      marker.inode === parent.inode
    );
  } catch (cause: unknown) {
    if (!isErrno(cause, "ENOENT")) return false;
  }
  let descriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    descriptor = openSync(
      path,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
      0o600,
    );
    writePrivateRuntimeBytes(
      descriptor,
      encodeUtf8(
        `${PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER_HEADER}\ndevice=${String(parent.device)}\ninode=${String(parent.inode)}\n`,
      ),
    );
    closePrivateRuntimeDescriptor(descriptor);
    descriptor = null;
    consumeCleanupBudget(budget);
    fsyncSync(parent.descriptor);
    return true;
  } catch (cause: unknown) {
    if (isErrno(cause, "EEXIST")) {
      const marker = readScavengeRootMarker(path);
      return marker !== null && marker.device === parent.device && marker.inode === parent.inode;
    }
    return false;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

export function removeScavengeRootMarker(parent: ScavengeParent, budget: CleanupBudget): boolean {
  const path = join(parent.path, PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER);
  try {
    const marker = readScavengeRootMarker(path);
    if (marker === null) return false;
    const current = lstatSync(path);
    if (
      current.nlink !== 1 ||
      current.dev !== marker.fileDevice ||
      current.ino !== marker.fileInode ||
      marker.device !== parent.device ||
      marker.inode !== parent.inode
    )
      return false;
    consumeCleanupBudget(budget);
    unlinkSync(path);
    consumeCleanupBudget(budget);
    fsyncSync(parent.descriptor);
    return true;
  } catch (cause: unknown) {
    return isErrno(cause, "ENOENT");
  }
}

function validatedLegacyRuntimeRoot(currentRoot: string): string | null {
  const legacyRoot = canonicalPrivateRuntimePath(PRIVATE_RUNTIME_LEGACY_ROOT);
  if (legacyRoot === currentRoot) return null;
  try {
    const stats = lstatSync(legacyRoot);
    return isPrivateRuntimeDirectoryStats(stats) &&
      (stats.mode & 0o7777) === PRIVATE_RUNTIME_DIRECTORY_MODE
      ? legacyRoot
      : null;
  } catch {
    return null;
  }
}

function hasLegacyScavengeState(
  root: string,
  isScavengeStateName: (name: string) => boolean,
): boolean {
  let directory: ReturnType<typeof opendirSync> | null = null;
  try {
    directory = opendirSync(root, { bufferSize: 8 });
    for (let inspected = 0; inspected < PRIVATE_RUNTIME_SCAVENGE_MAX_ENTRIES; inspected += 1) {
      const entry = directory.readSync();
      if (entry === null) return false;
      if (
        entry.name === ".sytui-scavenge-cursor" ||
        entry.name.startsWith(".sytui-scavenge-cursor-") ||
        isScavengeStateName(entry.name)
      )
        return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    directory?.closeSync();
  }
}

function hasValidScavengeRootMarker(root: string): boolean {
  try {
    const rootStats = lstatSync(root);
    const marker = readScavengeRootMarker(join(root, PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER));
    return marker !== null && marker.device === rootStats.dev && marker.inode === rootStats.ino;
  } catch {
    return false;
  }
}

function readScavengeRootMarker(path: string): ScavengeRootMarker | null {
  let descriptor: number | null = null;
  try {
    descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return null;
    const bytes = new Uint8Array(PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER_BYTES);
    const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    if (length <= 0 || length >= bytes.byteLength) return null;
    const match = PRIVATE_RUNTIME_SCAVENGE_ROOT_MARKER_PATTERN.exec(
      decodeUtf8(bytes.subarray(0, length)),
    );
    if (match?.[1] === undefined || match[2] === undefined) return null;
    const device = Number(match[1]);
    const inode = Number(match[2]);
    return Number.isSafeInteger(device) && Number.isSafeInteger(inode) && device >= 0 && inode >= 0
      ? { device, inode, fileDevice: stats.dev, fileInode: stats.ino }
      : null;
  } catch {
    return null;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}
