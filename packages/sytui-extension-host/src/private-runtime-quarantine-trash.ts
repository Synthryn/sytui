import { mkdtempSync, opendirSync } from "node:fs";
import { basename, join } from "node:path";
import {
  PRIVATE_RUNTIME_TRASH_INITIALIZING_PREFIX,
  capturePrivateRuntimeDirectoryOwnership,
  consumeCleanupBudget,
  privateRuntimePathExists,
  samePrivateRuntimeDirectoryOwnership,
  type CleanupBudget,
  type PrivateRuntimeDirectoryOwnership,
  type PrivateRuntimeTrashState,
} from "./private-runtime-shared.ts";
import { createPrivateRuntimeTrashReceipt } from "./private-runtime-quarantine-receipt.ts";
import { removePrivateRuntimeDirectoryEntryAttested } from "./private-runtime-staging.ts";
import { isPrivateRuntimeDirectoryEmpty } from "./private-runtime-tree.ts";

const INITIALIZING_TRASH_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_TRASH_INITIALIZING_PREFIX}[A-Za-z0-9]+$`,
  "u",
);
const INITIALIZING_TRASH_SCAN_LIMIT = 64;

export function createPrivateRuntimeTrash(
  parent: string,
  parentDescriptor: number,
  budget: CleanupBudget | null,
): { readonly path: string; readonly ownership: PrivateRuntimeDirectoryOwnership } {
  if (budget !== null) consumeCleanupBudget(budget);
  const path = mkdtempSync(join(parent, PRIVATE_RUNTIME_TRASH_INITIALIZING_PREFIX));
  const ownership = capturePrivateRuntimeDirectoryOwnership(path);
  if (ownership === null) throw new Error("private runtime quarantine trash is invalid");
  createPrivateRuntimeTrashReceipt(
    parent,
    parentDescriptor,
    { kind: "present", ownership },
    budget,
  );
  return { path, ownership };
}

export function resolvePrivateRuntimeTrashPath(
  parent: string,
  canonical: string,
  state: Extract<PrivateRuntimeTrashState, { readonly kind: "present" }>,
  budget: CleanupBudget,
): string {
  const canonicalOwnership = capturePrivateRuntimeDirectoryOwnership(canonical);
  if (
    canonicalOwnership !== null &&
    samePrivateRuntimeDirectoryOwnership(canonicalOwnership, state.ownership)
  )
    return canonical;
  const initializing = scanInitializingTrash(parent, budget);
  if (initializing === null)
    throw new Error("private runtime quarantine trash initialization changed");
  let resolved: string | null = null;
  for (const path of initializing) {
    const ownership = capturePrivateRuntimeDirectoryOwnership(path);
    if (ownership === null) throw new Error("private runtime quarantine trash is invalid");
    if (samePrivateRuntimeDirectoryOwnership(ownership, state.ownership)) {
      if (resolved !== null)
        throw new Error("private runtime quarantine trash initialization is ambiguous");
      resolved = path;
    }
  }
  return resolved ?? canonical;
}

export function retirePreReceiptPrivateRuntimeTrash(
  parentDescriptor: number,
  trash: string,
  budget: CleanupBudget,
): boolean {
  const ownership = capturePrivateRuntimeDirectoryOwnership(trash);
  if (ownership === null) return !privateRuntimePathExists(trash, budget);
  try {
    if (!isPrivateRuntimeDirectoryEmpty(trash, budget)) return false;
    return removePrivateRuntimeDirectoryEntryAttested(
      parentDescriptor,
      basename(trash),
      ownership,
      budget,
      trash,
    );
  } catch {
    return false;
  }
}

export function removeOrphanedInitializingTrash(
  parent: string,
  parentDescriptor: number,
  budget: CleanupBudget,
): boolean {
  const initializing = scanInitializingTrash(parent, budget);
  if (initializing === null) return false;
  for (const path of initializing) {
    const ownership = capturePrivateRuntimeDirectoryOwnership(path);
    if (ownership === null) return false;
    try {
      if (
        !isPrivateRuntimeDirectoryEmpty(path, budget) ||
        !removePrivateRuntimeDirectoryEntryAttested(
          parentDescriptor,
          basename(path),
          ownership,
          budget,
          path,
        )
      )
        return false;
    } catch {
      return false;
    }
  }
  return true;
}

function scanInitializingTrash(parent: string, budget: CleanupBudget): readonly string[] | null {
  const directory = opendirSync(parent, { bufferSize: 16 });
  const paths: string[] = [];
  try {
    for (let inspected = 0; inspected < INITIALIZING_TRASH_SCAN_LIMIT; inspected += 1) {
      consumeCleanupBudget(budget);
      const entry = directory.readSync();
      if (entry === null) return paths;
      if (INITIALIZING_TRASH_PATTERN.test(entry.name)) paths.push(join(parent, entry.name));
    }
    return null;
  } catch {
    return null;
  } finally {
    directory.closeSync();
  }
}
