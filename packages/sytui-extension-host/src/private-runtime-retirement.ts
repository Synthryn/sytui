import { constants, fstatSync, lstatSync, openSync } from "node:fs";
import { basename, dirname } from "node:path";
import {
  removeNativeRuntimeEntry,
  retireNativeRuntimeEntry,
  type NativeEntryRemovalRequest,
  type NativeRetirementResult,
} from "@sytui/host-node/_private/native-retirement";
import {
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_ROOT,
  canonicalPrivateRuntimePath,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isPrivateRuntimeDirectoryStats,
  type CleanupBudget,
} from "./private-runtime-shared.ts";

export type PrivateRuntimeRetirement = NativeRetirementResult;

interface Authority {
  readonly path: string;
  readonly descriptor: number;
  readonly device: number;
  readonly inode: number;
  readonly owned: boolean;
}

export interface PrivateRuntimeRetirementAuthority {
  readonly path: string;
  readonly device: number;
  readonly inode: number;
  readonly descriptor?: number;
}

/** Retire one attested entry with the native no-replace rename primitive. */
export function retirePrivateRuntimeEntry(
  source: string,
  sourceDevice: number,
  sourceInode: number,
  stage: string,
  stageParentDescriptor: number | null,
  stageParentDevice: number,
  stageParentInode: number,
  budget: CleanupBudget,
  authorityRoot: PrivateRuntimeRetirementAuthority | null = null,
  sourceParentAuthority: PrivateRuntimeRetirementAuthority | null = null,
): PrivateRuntimeRetirement {
  let sourceParent: Authority | null = null;
  let stageParent: Authority | null = null;
  try {
    consumeCleanupBudget(budget);
    sourceParent = openAuthority(
      dirname(source),
      sourceParentAuthority?.descriptor ?? null,
      budget,
      sourceParentAuthority?.device,
      sourceParentAuthority?.inode,
    );
    stageParent = openAuthority(
      dirname(stage),
      stageParentDescriptor,
      budget,
      stageParentDevice,
      stageParentInode,
    );
    if (sourceParent === null || stageParent === null)
      return { outcome: "retryable", device: null, inode: null };
    const root =
      authorityRoot === null
        ? (() => {
            const path = canonicalPrivateRuntimePath(PRIVATE_RUNTIME_ROOT);
            const stats = lstatSync(path);
            if (!stats.isDirectory()) throw new Error("private runtime authority root is invalid");
            return { path, device: stats.dev, inode: stats.ino };
          })()
        : { ...authorityRoot, path: canonicalPrivateRuntimePath(authorityRoot.path) };
    const sourceName = basename(source);
    const stageName = basename(stage);
    if (sourceName.length === 0 || stageName.length === 0)
      return { outcome: "unsupported", device: null, inode: null };
    return retireNativeRuntimeEntry({
      sourceParent: authorityPath(sourceParent),
      sourceName,
      sourceDevice: BigInt(sourceDevice),
      sourceInode: BigInt(sourceInode),
      stageParent: authorityPath(stageParent),
      stageName,
      parentDevice: BigInt(sourceParent.device),
      parentInode: BigInt(sourceParent.inode),
      stageDevice: BigInt(stageParent.device),
      stageInode: BigInt(stageParent.inode),
      authorityRoot: root.path,
      rootDevice: BigInt(root.device),
      rootInode: BigInt(root.inode),
    });
  } catch {
    return { outcome: "retryable", device: null, inode: null };
  } finally {
    if (stageParent?.owned === true) closePrivateRuntimeDescriptor(stageParent.descriptor);
    if (sourceParent?.owned === true) closePrivateRuntimeDescriptor(sourceParent.descriptor);
  }
}

/** Remove one retired identity; POSIX preserves a mutable name after final attestation. */
export function removePrivateRuntimeEntry(
  entry: string,
  entryDevice: number,
  entryInode: number,
  entryLinks: number,
  parentDescriptor: number,
  parentDevice: number,
  parentInode: number,
  budget: CleanupBudget,
  authorityRoot: PrivateRuntimeRetirementAuthority | null = null,
): PrivateRuntimeRetirement {
  let parent: Authority | null = null;
  try {
    consumeCleanupBudget(budget);
    parent = openAuthority(dirname(entry), parentDescriptor, budget, parentDevice, parentInode);
    if (parent === null) return { outcome: "retryable", device: null, inode: null };
    const root =
      authorityRoot === null
        ? (() => {
            const path = canonicalPrivateRuntimePath(PRIVATE_RUNTIME_ROOT);
            const stats = lstatSync(path);
            if (!stats.isDirectory()) throw new Error("private runtime authority root is invalid");
            return { path, device: stats.dev, inode: stats.ino };
          })()
        : { ...authorityRoot, path: canonicalPrivateRuntimePath(authorityRoot.path) };
    const name = basename(entry);
    if (name.length === 0) return { outcome: "unsupported", device: null, inode: null };
    const request: NativeEntryRemovalRequest = {
      parent: authorityPath(parent),
      name,
      device: BigInt(entryDevice),
      inode: BigInt(entryInode),
      links: BigInt(entryLinks),
      parentDevice: BigInt(parent.device),
      parentInode: BigInt(parent.inode),
      authorityRoot: root.path,
      rootDevice: BigInt(root.device),
      rootInode: BigInt(root.inode),
    };
    return removeNativeRuntimeEntry(request);
  } catch {
    return { outcome: "retryable", device: null, inode: null };
  } finally {
    if (parent?.owned === true) closePrivateRuntimeDescriptor(parent.descriptor);
  }
}

function openAuthority(
  path: string,
  retainedDescriptor: number | null,
  budget: CleanupBudget,
  expectedDevice?: number,
  expectedInode?: number,
): Authority | null {
  // A procfd is already a retained authority, not a pathname to reopen with O_NOFOLLOW.
  const procDescriptor =
    process.platform === "linux" ? /^\/proc\/self\/fd\/(\d+)$/u.exec(path)?.[1] : undefined;
  const borrowedDescriptor =
    retainedDescriptor ?? (procDescriptor === undefined ? null : Number(procDescriptor));
  const descriptor =
    borrowedDescriptor ??
    openSync(path, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW);
  const owned = borrowedDescriptor === null;
  try {
    consumeCleanupBudget(budget);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(stats)) {
      if (owned) closePrivateRuntimeDescriptor(descriptor);
      return null;
    }
    if (
      (expectedDevice !== undefined && stats.dev !== expectedDevice) ||
      (expectedInode !== undefined && stats.ino !== expectedInode)
    ) {
      if (owned) closePrivateRuntimeDescriptor(descriptor);
      return null;
    }
    return { path, descriptor, device: stats.dev, inode: stats.ino, owned };
  } catch {
    if (owned) closePrivateRuntimeDescriptor(descriptor);
    return null;
  }
}

function authorityPath(authority: Authority): string {
  return process.platform === "linux"
    ? `/proc/self/fd/${String(authority.descriptor)}`
    : canonicalPrivateRuntimePath(authority.path);
}

export function isRetired(result: PrivateRuntimeRetirement): boolean {
  return result.outcome === "retired" || result.outcome === "missing";
}
