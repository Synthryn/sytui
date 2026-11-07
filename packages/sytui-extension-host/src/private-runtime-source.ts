import {
  constants,
  fstatSync,
  fsyncSync,
  openSync,
  opendirSync,
  readSync,
  renameSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import {
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_SOURCE_RECEIPT,
  PRIVATE_RUNTIME_SOURCE_RECEIPT_HEADER,
  PRIVATE_RUNTIME_SOURCE_RECEIPT_LEGACY_HEADER,
  PRIVATE_RUNTIME_SOURCE_RECEIPT_TEMP_PREFIX,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isErrno,
  isPrivateRuntimeLockStats,
  privateRuntimePathExists as pathExists,
  writePrivateRuntimeBytes,
  type CleanupBudget,
  type PrivateRuntimeSourceIdentity,
  PRIVATE_RUNTIME_RECEIPT_MAX_MS,
  privateRuntimeDeadline,
} from "./private-runtime-shared.ts";
import {
  closePrivateRuntimeCleanupStage,
  reservePrivateRuntimeCleanupStage,
  rollbackPrivateRuntimeCleanupStage,
  type PrivateRuntimeCleanupStageJournal,
} from "./private-runtime-cleanup-journal.ts";
import { decodeUtf8, encodeUtf8 } from "./trusted-bytes.ts";

const SOURCE_RECEIPT_BYTES = 256;
const SOURCE_RECEIPT_MAX_WORK = 64;
const SOURCE_RECEIPT_TEMP_LIMIT = 16;
const SOURCE_RECEIPT_TEMP_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_SOURCE_RECEIPT_TEMP_PREFIX}(\\d+)-(\\d+)$`,
  "u",
);
const SOURCE_RECEIPT_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_SOURCE_RECEIPT_HEADER}\\ntype=directory\\ndirectory-dev=(\\d+)\\ndirectory-ino=(\\d+)\\nlock-dev=(none|\\d+)\\nlock-ino=(none|\\d+)\\n$`,
  "u",
);
const LEGACY_SOURCE_RECEIPT_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_SOURCE_RECEIPT_LEGACY_HEADER}\\ndirectory-dev=(\\d+)\\ndirectory-ino=(\\d+)\\nlock-dev=(none|\\d+)\\nlock-ino=(none|\\d+)\\n$`,
  "u",
);
let nextSourceReceiptGeneration = 0;

export function writePrivateRuntimeSourceReceipt(
  parent: string,
  parentDescriptor: number,
  identity: PrivateRuntimeSourceIdentity,
  budget: CleanupBudget | null,
  cleanupJournal: PrivateRuntimeCleanupStageJournal | null = null,
): void {
  const journal = cleanupJournal ?? reservePrivateRuntimeCleanupStage("trash-receipt");
  if (journal === null) throw new Error("private runtime source receipt journal is unavailable");
  const operationBudget = budget ?? createSourceReceiptBudget();
  const ownsJournal = cleanupJournal === null;
  let temporary: string | null = null;
  let completed = false;
  try {
    const canonical = join(parent, PRIVATE_RUNTIME_SOURCE_RECEIPT);
    if (pathExists(canonical, operationBudget)) {
      const existing = readPrivateRuntimeSourceIdentity(
        parent,
        true,
        operationBudget,
        parentDescriptor,
      );
      if (existing === null) throw new Error("private runtime source receipt is invalid");
      if (!samePrivateRuntimeSourceIdentity(existing, identity))
        throw new Error("private runtime source receipt changed");
      completed = true;
      return;
    }
    const name = `${PRIVATE_RUNTIME_SOURCE_RECEIPT_TEMP_PREFIX}${String(process.pid)}-${String(nextSourceReceiptGeneration)}`;
    nextSourceReceiptGeneration += 1;
    temporary = join(parent, name);
    consumeCleanupBudget(operationBudget);
    const descriptor = openSync(
      temporary,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
      PRIVATE_RUNTIME_LOCK_MODE,
    );
    const lockDevice = identity.lockDevice === null ? "none" : String(identity.lockDevice);
    const lockInode = identity.lockInode === null ? "none" : String(identity.lockInode);
    try {
      writePrivateRuntimeBytes(
        descriptor,
        encodeUtf8(
          `${PRIVATE_RUNTIME_SOURCE_RECEIPT_HEADER}\ntype=directory\ndirectory-dev=${String(identity.directoryDevice)}\ndirectory-ino=${String(identity.directoryInode)}\nlock-dev=${lockDevice}\nlock-ino=${lockInode}\n`,
        ),
      );
    } finally {
      closePrivateRuntimeDescriptor(descriptor);
    }
    consumeCleanupBudget(operationBudget);
    renameSync(temporary, canonical);
    consumeCleanupBudget(operationBudget);
    fsyncSync(parentDescriptor);
    completed = true;
  } finally {
    if (!completed && ownsJournal) rollbackPrivateRuntimeCleanupStage(journal);
    if (ownsJournal) closePrivateRuntimeCleanupStage(journal);
  }
}

export function readPrivateRuntimeSourceIdentity(
  parent: string,
  required: boolean,
  budget: CleanupBudget,
  parentDescriptor: number | null = null,
): PrivateRuntimeSourceIdentity | null {
  if (!recoverSourceReceiptResidue(parent, budget, parentDescriptor)) return null;
  const path = join(parent, PRIVATE_RUNTIME_SOURCE_RECEIPT);
  let descriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats) || stats.nlink !== 1) return null;
    const bytes = new Uint8Array(SOURCE_RECEIPT_BYTES);
    const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    if (length <= 0 || length >= bytes.byteLength) return null;
    const identity = parseSourceReceipt(decodeUtf8(bytes.subarray(0, length)));
    if (identity === null) return null;
    return identity;
  } catch (cause: unknown) {
    if (!required && isErrno(cause, "ENOENT")) return null;
    return null;
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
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

function recoverSourceReceiptResidue(
  parent: string,
  budget: CleanupBudget,
  parentDescriptor: number | null,
): boolean {
  let directory: ReturnType<typeof opendirSync> | null = null;
  let temporary: string | null = null;
  try {
    directory = opendirSync(parent, { bufferSize: 8 });
    for (let inspected = 0; inspected < SOURCE_RECEIPT_TEMP_LIMIT; inspected += 1) {
      consumeCleanupBudget(budget);
      const entry = directory.readSync();
      if (entry === null) break;
      if (!SOURCE_RECEIPT_TEMP_PATTERN.test(entry.name)) continue;
      if (temporary !== null) return false;
      temporary = join(parent, entry.name);
    }
  } catch {
    return false;
  } finally {
    directory?.closeSync();
  }
  if (temporary === null) return true;
  return recoverSourceReceiptTemporary(parent, temporary, budget, parentDescriptor);
}

function recoverSourceReceiptTemporary(
  parent: string,
  temporary: string,
  budget: CleanupBudget,
  parentDescriptor: number | null,
): boolean {
  let descriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    descriptor = openSync(temporary, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockStats(stats, true)) {
      removeSourceReceiptTemporary(temporary, parentDescriptor, budget);
      return true;
    }
    const bytes = new Uint8Array(SOURCE_RECEIPT_BYTES);
    const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    if (
      length <= 0 ||
      length >= bytes.byteLength ||
      parseSourceReceipt(decodeUtf8(bytes.subarray(0, length))) === null
    ) {
      removeSourceReceiptTemporary(temporary, parentDescriptor, budget);
      return true;
    }
    const canonical = join(parent, PRIVATE_RUNTIME_SOURCE_RECEIPT);
    if (pathExists(canonical, budget)) {
      unlinkSync(temporary);
      if (parentDescriptor !== null) {
        consumeCleanupBudget(budget);
        fsyncSync(parentDescriptor);
      }
      return true;
    }
    renameSync(temporary, canonical);
    if (parentDescriptor !== null) {
      consumeCleanupBudget(budget);
      fsyncSync(parentDescriptor);
    }
    return true;
  } catch (cause: unknown) {
    return isErrno(cause, "ENOENT");
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function parseSourceReceipt(value: string): PrivateRuntimeSourceIdentity | null {
  const match = SOURCE_RECEIPT_PATTERN.exec(value) ?? LEGACY_SOURCE_RECEIPT_PATTERN.exec(value);
  if (
    match?.[1] === undefined ||
    match[2] === undefined ||
    match[3] === undefined ||
    match[4] === undefined
  )
    return null;
  const directoryDevice = Number(match[1]);
  const directoryInode = Number(match[2]);
  const lockDevice = match[3] === "none" ? null : Number(match[3]);
  const lockInode = match[4] === "none" ? null : Number(match[4]);
  if (
    !Number.isSafeInteger(directoryDevice) ||
    !Number.isSafeInteger(directoryInode) ||
    (lockDevice !== null && !Number.isSafeInteger(lockDevice)) ||
    (lockInode !== null && !Number.isSafeInteger(lockInode)) ||
    (lockDevice === null) !== (lockInode === null)
  )
    return null;
  return { directoryDevice, directoryInode, lockDevice, lockInode };
}

function removeSourceReceiptTemporary(
  temporary: string,
  parentDescriptor: number | null,
  budget: CleanupBudget,
): void {
  try {
    unlinkSync(temporary);
    if (parentDescriptor !== null) {
      consumeCleanupBudget(budget);
      fsyncSync(parentDescriptor);
    }
  } catch (cause: unknown) {
    if (!isErrno(cause, "ENOENT")) throw cause;
  }
}

function createSourceReceiptBudget(): CleanupBudget {
  return {
    deadline: privateRuntimeDeadline(PRIVATE_RUNTIME_RECEIPT_MAX_MS),
    maxWork: SOURCE_RECEIPT_MAX_WORK,
    work: 0,
  };
}
