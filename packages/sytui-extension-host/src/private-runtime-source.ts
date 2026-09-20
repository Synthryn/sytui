import { constants, fstatSync, openSync, type Stats } from "node:fs";
import { join } from "node:path";
import {
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_OWNER_FILE,
  PRIVATE_RUNTIME_SOURCE_RECEIPT,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isErrno,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockStats,
  privateRuntimePathExists as pathExists,
  type CleanupBudget,
  type PrivateRuntimeSourceIdentity,
} from "./private-runtime-shared.ts";

/** Recover a moved source identity when a crash preceded its receipt. */
export function inferPrivateRuntimeSourceIdentity(
  parent: string,
  payload: string,
  budget: CleanupBudget,
): PrivateRuntimeSourceIdentity | null {
  if (pathExists(join(parent, PRIVATE_RUNTIME_SOURCE_RECEIPT), budget)) return null;
  let payloadDescriptor: number | null = null;
  let ownerDescriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    payloadDescriptor = openSync(
      payload,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    const payloadStats = fstatSync(payloadDescriptor, { bigint: false });
    if (!isPrivateRuntimeDirectoryStats(payloadStats)) return null;
    let ownerStats: Stats | null = null;
    try {
      consumeCleanupBudget(budget);
      ownerDescriptor = openSync(
        join(payload, PRIVATE_RUNTIME_OWNER_FILE),
        constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW,
      );
      ownerStats = fstatSync(ownerDescriptor, { bigint: false });
    } catch (cause: unknown) {
      if (!isErrno(cause, "ENOENT")) return null;
    }
    if (ownerStats !== null && !isPrivateRuntimeLockStats(ownerStats)) return null;
    return {
      directoryDevice: payloadStats.dev,
      directoryInode: payloadStats.ino,
      lockDevice: ownerStats?.dev ?? null,
      lockInode: ownerStats?.ino ?? null,
    };
  } catch {
    return null;
  } finally {
    if (ownerDescriptor !== null) closePrivateRuntimeDescriptor(ownerDescriptor);
    if (payloadDescriptor !== null) closePrivateRuntimeDescriptor(payloadDescriptor);
  }
}

export function samePrivateRuntimeSourceIdentity(
  first: PrivateRuntimeSourceIdentity,
  second: PrivateRuntimeSourceIdentity,
): boolean {
  return (
    first.directoryDevice === second.directoryDevice &&
    first.directoryInode === second.directoryInode &&
    first.lockDevice === second.lockDevice &&
    first.lockInode === second.lockInode
  );
}
