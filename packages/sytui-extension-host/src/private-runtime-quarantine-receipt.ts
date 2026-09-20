import {
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  openSync,
  opendirSync,
  readSync,
  rmdirSync,
  unlinkSync,
  type Stats,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  PRIVATE_RUNTIME_LOCK_MODE,
  PRIVATE_RUNTIME_NOFOLLOW,
  PRIVATE_RUNTIME_TRASH_RECEIPT,
  PRIVATE_RUNTIME_TRASH_RECEIPT_HEADER,
  PRIVATE_RUNTIME_TRASH_RECEIPT_STAGE_PREFIX,
  PRIVATE_RUNTIME_TRASH_RECEIPT_TEMP_PREFIX,
  closePrivateRuntimeDescriptor,
  consumeCleanupBudget,
  isErrno,
  isPrivateRuntimeDirectoryStats,
  isPrivateRuntimeLockLinkStats,
  matchesPrivateRuntimeQuarantineParent,
  samePrivateRuntimeDirectoryOwnership,
  samePrivateRuntimeIdentity,
  writePrivateRuntimeBytes,
  type CleanupBudget,
  type PrivateRuntimeQuarantine,
  type PrivateRuntimeTrashState,
} from "./private-runtime-shared.ts";
import { decodeUtf8, encodeUtf8 } from "./trusted-bytes.ts";
import { retirePrivateRuntimeEntry } from "./private-runtime-retirement.ts";
import {
  commitPrivateRuntimeCleanupStage,
  closePrivateRuntimeCleanupStage,
  finalizePrivateRuntimeCleanupStage,
  reservePrivateRuntimeCleanupStage,
  rollbackPrivateRuntimeCleanupStage,
  type PrivateRuntimeCleanupStageJournal,
} from "./private-runtime-cleanup-journal.ts";

const RECEIPT_BYTES = 256;
const RECEIPT_FINALIZATION_WORK = 48;
const RECEIPT_FINALIZATION_NS = 25_000_000n;
const RECEIPT_RESIDUE_LIMIT = 64;
const RECEIPT_NAME_ATTEMPTS = 16;
const RECEIPT_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_TRASH_RECEIPT_HEADER}\\nstate=(absent|present)\\ndirectory-dev=(none|\\d+)\\ndirectory-ino=(none|\\d+)\\n$`,
  "u",
);
const RECEIPT_TEMP_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_TRASH_RECEIPT_TEMP_PREFIX}(\\d+)-(\\d+)$`,
  "u",
);
const RECEIPT_STAGE_PATTERN = new RegExp(
  `^${PRIVATE_RUNTIME_TRASH_RECEIPT_STAGE_PREFIX}(\\d+)-(\\d+)-(\\d+)-([A-Za-z0-9]+)$`,
  "u",
);
let nextReceiptGeneration = 0;

export type PrivateRuntimeTrashReceiptRead = PrivateRuntimeTrashState | "invalid" | "missing";

interface OpenedReceipt {
  readonly descriptor: number;
  readonly path: string;
  readonly stats: Stats;
  readonly state: PrivateRuntimeTrashState | null;
}

interface ReceiptResidue {
  readonly stages: readonly {
    readonly name: string;
    readonly device: number;
    readonly inode: number;
  }[];
  readonly temporaries: readonly string[];
}

export function readPrivateRuntimeTrashReceipt(
  parent: string,
  parentDescriptor: number,
  budget: CleanupBudget,
): PrivateRuntimeTrashReceiptRead {
  const opened = openCanonicalReceipt(parent, parentDescriptor, budget);
  if (opened === "missing" || opened === "invalid") return opened;
  try {
    return opened.state ?? "invalid";
  } finally {
    closePrivateRuntimeDescriptor(opened.descriptor);
  }
}

export function createPrivateRuntimeTrashReceipt(
  parent: string,
  parentDescriptor: number,
  state: PrivateRuntimeTrashState,
  budget: CleanupBudget | null,
  cleanupJournal: PrivateRuntimeCleanupStageJournal | null = null,
): void {
  const existing = inspectCanonicalReceipt(parent, parentDescriptor, budget);
  if (existing !== "missing") {
    if (existing !== "invalid" && sameTrashState(existing, state)) return;
    throw new Error("private runtime trash receipt is occupied");
  }
  const journal = cleanupJournal ?? reservePrivateRuntimeCleanupStage("trash-receipt");
  if (journal === null) throw new Error("private runtime cleanup journal is unavailable");
  const ownsJournal = cleanupJournal === null;
  let temporary: {
    readonly descriptor: number;
    readonly name: string;
    readonly path: string;
  } | null = null;
  let retired = false;
  let completed = false;
  try {
    const created = createReceiptTemporary(parent, budget);
    temporary = created;
    writePrivateRuntimeBytes(created.descriptor, encodeReceipt(state));
    const stats = fstatSync(created.descriptor, { bigint: false });
    if (!isPrivateRuntimeLockLinkStats(stats, 1))
      throw new Error("private runtime trash receipt temporary is invalid");
    consumeReceiptWork(budget);
    linkSync(created.path, join(parent, PRIVATE_RUNTIME_TRASH_RECEIPT));
    syncReceiptParent(parentDescriptor, budget);
    const published = openReceipt(join(parent, PRIVATE_RUNTIME_TRASH_RECEIPT), budget, 2);
    if (
      published === "missing" ||
      published === "invalid" ||
      published.state === null ||
      !samePrivateRuntimeIdentity(published.stats, stats.dev, stats.ino) ||
      !sameTrashState(published.state, state)
    ) {
      if (published !== "missing" && published !== "invalid")
        closePrivateRuntimeDescriptor(published.descriptor);
      throw new Error("private runtime trash receipt publication changed");
    }
    closePrivateRuntimeDescriptor(published.descriptor);
    retired = retireNamedReceipt(
      parent,
      parentDescriptor,
      created.name,
      created.descriptor,
      budget,
      journal,
    );
    if (!retired) throw new Error("private runtime trash receipt temporary changed");
    completed = true;
  } finally {
    if (!completed) {
      if (temporary !== null) {
        const rollbackBudget = createReceiptBudget();
        removeCreatedReceiptLink(
          temporary.path,
          parentDescriptor,
          temporary.descriptor,
          rollbackBudget,
        );
        removeCreatedReceiptLink(
          join(parent, PRIVATE_RUNTIME_TRASH_RECEIPT),
          parentDescriptor,
          temporary.descriptor,
          rollbackBudget,
        );
      }
      if (ownsJournal) {
        rollbackPrivateRuntimeCleanupStage(journal);
        closePrivateRuntimeCleanupStage(journal);
      }
    } else if (ownsJournal) {
      closePrivateRuntimeCleanupStage(journal);
    }
    if (temporary !== null) closePrivateRuntimeDescriptor(temporary.descriptor);
  }
}

function removeCreatedReceiptLink(
  path: string,
  parentDescriptor: number,
  descriptor: number,
  budget: CleanupBudget,
): void {
  try {
    consumeReceiptWork(budget);
    const expected = fstatSync(descriptor, { bigint: false });
    if (!isPrivateRuntimeLockLinkStats(expected, 1) && !isPrivateRuntimeLockLinkStats(expected, 2))
      return;
    consumeReceiptWork(budget);
    const current = lstatSync(path);
    if (!samePrivateRuntimeIdentity(current, expected.dev, expected.ino)) return;
    unlinkSync(path);
    syncReceiptParent(parentDescriptor, budget);
  } catch {
    // Preserve a replaced or otherwise unattested receipt for recovery.
  }
}

export function ensurePrivateRuntimeTrashReceipt(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): boolean {
  const authority = receiptAuthority(quarantine);
  if (authority === null) return false;
  const receipt = readPrivateRuntimeTrashReceipt(authority.parent, authority.descriptor, budget);
  if (receipt === "invalid") return false;
  if (receipt !== "missing") return sameTrashState(receipt, quarantine.trashState);
  try {
    createPrivateRuntimeTrashReceipt(
      authority.parent,
      authority.descriptor,
      quarantine.trashState,
      budget,
    );
    return true;
  } catch {
    return false;
  }
}

export function removePrivateRuntimeTrashReceipt(
  quarantine: PrivateRuntimeQuarantine,
  budget: CleanupBudget,
): boolean {
  const authority = receiptAuthority(quarantine);
  if (authority === null || !hasReceiptFinalizationBudget(budget)) return false;
  const opened = openCanonicalReceipt(authority.parent, authority.descriptor, budget);
  if (opened === "missing") return true;
  if (opened === "invalid") return false;
  try {
    return (
      opened.state !== null &&
      sameTrashState(opened.state, quarantine.trashState) &&
      retireNamedReceipt(
        authority.parent,
        authority.descriptor,
        PRIVATE_RUNTIME_TRASH_RECEIPT,
        opened.descriptor,
        budget,
      )
    );
  } finally {
    closePrivateRuntimeDescriptor(opened.descriptor);
  }
}

function openCanonicalReceipt(
  parent: string,
  parentDescriptor: number,
  budget: CleanupBudget,
): OpenedReceipt | "invalid" | "missing" {
  const path = join(parent, PRIVATE_RUNTIME_TRASH_RECEIPT);
  let opened = openReceipt(path, budget, 1);
  if (opened !== "missing" && opened !== "invalid") return opened;
  if (!recoverReceiptResidue(parent, parentDescriptor, budget)) return "invalid";
  opened = openReceipt(path, budget, 1);
  return opened;
}

function inspectCanonicalReceipt(
  parent: string,
  parentDescriptor: number,
  budget: CleanupBudget | null,
): PrivateRuntimeTrashReceiptRead {
  const opened =
    budget === null
      ? openReceipt(join(parent, PRIVATE_RUNTIME_TRASH_RECEIPT), null, 1)
      : openCanonicalReceipt(parent, parentDescriptor, budget);
  if (opened === "missing" || opened === "invalid") return opened;
  try {
    return opened.state ?? "invalid";
  } finally {
    closePrivateRuntimeDescriptor(opened.descriptor);
  }
}

function createReceiptTemporary(
  parent: string,
  budget: CleanupBudget | null,
): { readonly descriptor: number; readonly name: string; readonly path: string } {
  for (let attempt = 0; attempt < RECEIPT_NAME_ATTEMPTS; attempt += 1) {
    consumeReceiptWork(budget);
    const name = `${PRIVATE_RUNTIME_TRASH_RECEIPT_TEMP_PREFIX}${String(process.pid)}-${String(nextReceiptGeneration)}`;
    nextReceiptGeneration += 1;
    const path = join(parent, name);
    try {
      const descriptor = openSync(
        path,
        constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | PRIVATE_RUNTIME_NOFOLLOW,
        PRIVATE_RUNTIME_LOCK_MODE,
      );
      return { descriptor, name, path };
    } catch (cause: unknown) {
      if (!isErrno(cause, "EEXIST")) throw cause;
    }
  }
  throw new Error("private runtime trash receipt temporary names are exhausted");
}

function recoverReceiptResidue(
  parent: string,
  parentDescriptor: number,
  budget: CleanupBudget,
): boolean {
  const residue = scanReceiptResidue(parent, budget);
  if (residue === null) return false;
  for (const stage of residue.stages) {
    if (!recoverReceiptStage(parent, parentDescriptor, stage, budget)) return false;
  }
  for (const temporary of residue.temporaries) {
    if (!recoverReceiptTemporary(parent, parentDescriptor, temporary, budget)) return false;
  }
  return true;
}

function scanReceiptResidue(parent: string, budget: CleanupBudget): ReceiptResidue | null {
  const directory = opendirSync(parent, { bufferSize: 16 });
  const stages: Array<ReceiptResidue["stages"][number]> = [];
  const temporaries: string[] = [];
  try {
    for (let inspected = 0; inspected < RECEIPT_RESIDUE_LIMIT; inspected += 1) {
      consumeCleanupBudget(budget);
      const entry = directory.readSync();
      if (entry === null) return { stages, temporaries };
      if (entry.name.startsWith(PRIVATE_RUNTIME_TRASH_RECEIPT_STAGE_PREFIX)) {
        if (!entry.isDirectory()) return null;
        const match = RECEIPT_STAGE_PATTERN.exec(entry.name);
        if (match?.[1] === undefined || match[2] === undefined) return null;
        const device = Number(match[1]);
        const inode = Number(match[2]);
        if (!Number.isSafeInteger(device) || !Number.isSafeInteger(inode)) return null;
        stages.push({ name: entry.name, device, inode });
      } else if (entry.name.startsWith(PRIVATE_RUNTIME_TRASH_RECEIPT_TEMP_PREFIX)) {
        if (!RECEIPT_TEMP_PATTERN.test(entry.name)) return null;
        temporaries.push(entry.name);
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    directory.closeSync();
  }
}

function recoverReceiptStage(
  parent: string,
  parentDescriptor: number,
  stage: ReceiptResidue["stages"][number],
  budget: CleanupBudget,
): boolean {
  const directory = join(parent, stage.name);
  const path = join(directory, PRIVATE_RUNTIME_TRASH_RECEIPT);
  let directoryDescriptor: number | null = null;
  try {
    consumeCleanupBudget(budget);
    directoryDescriptor = openSync(
      directory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    if (!isPrivateRuntimeDirectoryStats(fstatSync(directoryDescriptor, { bigint: false }))) {
      closePrivateRuntimeDescriptor(directoryDescriptor);
      directoryDescriptor = null;
      return false;
    }
  } catch {
    if (directoryDescriptor !== null) closePrivateRuntimeDescriptor(directoryDescriptor);
    return false;
  }
  const opened = openReceipt(path, budget, [1, 2]);
  if (opened === "missing") {
    closePrivateRuntimeDescriptor(directoryDescriptor);
    return removeEmptyReceiptStage(directory, parentDescriptor, budget);
  }
  if (
    opened === "invalid" ||
    opened.state === null ||
    !samePrivateRuntimeIdentity(opened.stats, stage.device, stage.inode)
  ) {
    if (opened !== "invalid") closePrivateRuntimeDescriptor(opened.descriptor);
    closePrivateRuntimeDescriptor(directoryDescriptor);
    return false;
  }
  try {
    if (!ensureReceiptCanonical(parent, parentDescriptor, opened, budget)) return false;
    return unlinkAuthorizedStage(
      path,
      directory,
      directoryDescriptor,
      parentDescriptor,
      opened.descriptor,
      budget,
    );
  } finally {
    closePrivateRuntimeDescriptor(opened.descriptor);
    closePrivateRuntimeDescriptor(directoryDescriptor);
  }
}

function recoverReceiptTemporary(
  parent: string,
  parentDescriptor: number,
  name: string,
  budget: CleanupBudget,
): boolean {
  const path = join(parent, name);
  const opened = openReceipt(path, budget, [1, 2]);
  if (opened === "missing") return true;
  if (opened === "invalid") return false;
  try {
    if (opened.state !== null && !ensureReceiptCanonical(parent, parentDescriptor, opened, budget))
      return false;
    return retireNamedReceipt(parent, parentDescriptor, name, opened.descriptor, budget);
  } finally {
    closePrivateRuntimeDescriptor(opened.descriptor);
  }
}

function ensureReceiptCanonical(
  parent: string,
  parentDescriptor: number,
  source: OpenedReceipt,
  budget: CleanupBudget,
): boolean {
  const path = join(parent, PRIVATE_RUNTIME_TRASH_RECEIPT);
  let canonical = openReceipt(path, budget, [1, 2]);
  if (canonical === "invalid") return false;
  if (canonical === "missing") {
    try {
      consumeCleanupBudget(budget);
      linkSync(source.path, path);
      syncReceiptParent(parentDescriptor, budget);
    } catch {
      return false;
    }
    canonical = openReceipt(path, budget, 2);
  }
  if (canonical === "missing" || canonical === "invalid") return false;
  try {
    const matches =
      source.state !== null &&
      canonical.state !== null &&
      samePrivateRuntimeIdentity(canonical.stats, source.stats.dev, source.stats.ino) &&
      sameTrashState(canonical.state, source.state);
    if (!matches)
      void retireNamedReceipt(
        parent,
        parentDescriptor,
        PRIVATE_RUNTIME_TRASH_RECEIPT,
        source.descriptor,
        budget,
      );
    return matches;
  } finally {
    closePrivateRuntimeDescriptor(canonical.descriptor);
  }
}

function retireNamedReceipt(
  parent: string,
  parentDescriptor: number,
  name: string,
  descriptor: number,
  budget: CleanupBudget | null,
  cleanupJournal: PrivateRuntimeCleanupStageJournal | null = null,
): boolean {
  const expected = fstatSync(descriptor, { bigint: false });
  if (!isPrivateRuntimeLockLinkStats(expected, 1) && !isPrivateRuntimeLockLinkStats(expected, 2))
    return false;
  const source = join(parent, name);
  let stageDirectory: string | null = null;
  let stageDescriptor: number | null = null;
  const journal = cleanupJournal ?? reservePrivateRuntimeCleanupStage("trash-receipt");
  if (journal === null) return false;
  const ownsJournal = cleanupJournal === null;
  let journalClosedForStageCleanup = false;
  let completed = false;
  try {
    consumeReceiptWork(budget);
    stageDirectory = mkdtempSync(
      join(
        parent,
        `${PRIVATE_RUNTIME_TRASH_RECEIPT_STAGE_PREFIX}${String(expected.dev)}-${String(expected.ino)}-${String(process.pid)}-`,
      ),
    );
    stageDescriptor = openSync(
      stageDirectory,
      constants.O_RDONLY | (constants.O_DIRECTORY ?? 0) | PRIVATE_RUNTIME_NOFOLLOW,
    );
    if (!isPrivateRuntimeDirectoryStats(fstatSync(stageDescriptor, { bigint: false })))
      return false;
    const stage = join(stageDirectory, PRIVATE_RUNTIME_TRASH_RECEIPT);
    consumeReceiptWork(budget);
    const stageStats = fstatSync(stageDescriptor, { bigint: false });
    const operationBudget = budget ?? createReceiptBudget();
    const retired = retirePrivateRuntimeEntry(
      source,
      expected.dev,
      expected.ino,
      stage,
      stageDescriptor,
      stageStats.dev,
      stageStats.ino,
      operationBudget,
    );
    if (retired.outcome !== "retired") return false;
    const finalizationBudget = createReceiptBudget();
    syncReceiptParent(stageDescriptor, finalizationBudget);
    syncReceiptParent(parentDescriptor, finalizationBudget);
    if (!commitPrivateRuntimeCleanupStage(journal, stageStats.dev, stageStats.ino)) return false;
    consumeReceiptWork(finalizationBudget);
    const staged = lstatSync(stage);
    const retained = fstatSync(descriptor, { bigint: false });
    if (
      !samePrivateRuntimeIdentity(staged, expected.dev, expected.ino) ||
      !samePrivateRuntimeIdentity(retained, expected.dev, expected.ino)
    )
      return false;
    // Do not hold the receipt reservation while any stage cleanup needs to
    // acquire the journal. A missing finalization is recoverable from the
    // committed stage record after the attested unlink.
    closePrivateRuntimeCleanupStage(journal);
    journalClosedForStageCleanup = true;
    if (
      !unlinkAuthorizedStage(
        stage,
        stageDirectory,
        stageDescriptor,
        parentDescriptor,
        descriptor,
        finalizationBudget,
      )
    )
      return false;
    stageDirectory = null;
    if (!finalizePrivateRuntimeCleanupStage(journal, stageStats.dev, stageStats.ino)) return false;
    completed = true;
    return true;
  } catch {
    return false;
  } finally {
    if (!completed) {
      if (!journalClosedForStageCleanup) {
        const rollbackBudget = createReceiptBudget();
        rollbackReceiptStage(
          stageDirectory,
          stageDescriptor,
          parentDescriptor,
          descriptor,
          rollbackBudget,
        );
        if (ownsJournal) rollbackPrivateRuntimeCleanupStage(journal);
      }
    }
    if (stageDescriptor !== null) closePrivateRuntimeDescriptor(stageDescriptor);
    if (ownsJournal) closePrivateRuntimeCleanupStage(journal);
  }
}

function rollbackReceiptStage(
  stageDirectory: string | null,
  stageDescriptor: number | null,
  parentDescriptor: number,
  descriptor: number,
  budget: CleanupBudget,
): void {
  if (stageDirectory === null) return;
  const stage = join(stageDirectory, PRIVATE_RUNTIME_TRASH_RECEIPT);
  if (
    stageDescriptor !== null &&
    unlinkAuthorizedStage(
      stage,
      stageDirectory,
      stageDescriptor,
      parentDescriptor,
      descriptor,
      budget,
    )
  )
    return;
  removeEmptyReceiptStage(stageDirectory, parentDescriptor, budget);
}

function createReceiptBudget(): CleanupBudget {
  return { deadline: process.hrtime.bigint() + 25_000_000n, maxWork: 64, work: 0 };
}

function unlinkAuthorizedStage(
  stage: string,
  stageDirectory: string,
  stageDescriptor: number,
  parentDescriptor: number,
  descriptor: number,
  budget: CleanupBudget | null,
): boolean {
  try {
    const expected = fstatSync(descriptor, { bigint: false });
    consumeReceiptWork(budget);
    const current = lstatSync(stage);
    if (!samePrivateRuntimeIdentity(current, expected.dev, expected.ino)) return false;
    consumeReceiptWork(budget);
    unlinkSync(stage);
    syncReceiptParent(stageDescriptor, budget);
    consumeReceiptWork(budget);
    rmdirSync(stageDirectory);
    syncReceiptParent(parentDescriptor, budget);
    return true;
  } catch {
    return false;
  }
}

function removeEmptyReceiptStage(
  directory: string,
  parentDescriptor: number,
  budget: CleanupBudget | null,
): boolean {
  try {
    consumeReceiptWork(budget);
    rmdirSync(directory);
    syncReceiptParent(parentDescriptor, budget);
    return true;
  } catch {
    return false;
  }
}

function openReceipt(
  path: string,
  budget: CleanupBudget | null,
  links: number | readonly number[],
): OpenedReceipt | "invalid" | "missing" {
  let descriptor: number | null = null;
  try {
    consumeReceiptWork(budget);
    descriptor = openSync(path, constants.O_RDONLY | PRIVATE_RUNTIME_NOFOLLOW);
    const stats = fstatSync(descriptor, { bigint: false });
    const allowedLinks = typeof links === "number" ? [links] : links;
    if (!allowedLinks.some((value) => isPrivateRuntimeLockLinkStats(stats, value)))
      return "invalid";
    const bytes = new Uint8Array(RECEIPT_BYTES);
    const length = readSync(descriptor, bytes, 0, bytes.byteLength, 0);
    const state =
      length > 0 && length < bytes.byteLength
        ? parseReceipt(decodeUtf8(bytes.subarray(0, length)))
        : null;
    const retainedDescriptor = descriptor;
    descriptor = null;
    return { descriptor: retainedDescriptor, path, stats, state };
  } catch (cause: unknown) {
    return isErrno(cause, "ENOENT") ? "missing" : "invalid";
  } finally {
    if (descriptor !== null) closePrivateRuntimeDescriptor(descriptor);
  }
}

function parseReceipt(value: string): PrivateRuntimeTrashState | null {
  const match = RECEIPT_PATTERN.exec(value);
  if (match?.[1] === undefined || match[2] === undefined || match[3] === undefined) return null;
  if (match[1] === "absent")
    return match[2] === "none" && match[3] === "none" ? { kind: "absent" } : null;
  if (match[2] === "none" || match[3] === "none") return null;
  const directoryDevice = Number(match[2]);
  const directoryInode = Number(match[3]);
  return Number.isSafeInteger(directoryDevice) && Number.isSafeInteger(directoryInode)
    ? { kind: "present", ownership: { directoryDevice, directoryInode } }
    : null;
}

function encodeReceipt(state: PrivateRuntimeTrashState): Uint8Array {
  const device = state.kind === "present" ? String(state.ownership.directoryDevice) : "none";
  const inode = state.kind === "present" ? String(state.ownership.directoryInode) : "none";
  const bytes = encodeUtf8(
    `${PRIVATE_RUNTIME_TRASH_RECEIPT_HEADER}\nstate=${state.kind}\ndirectory-dev=${device}\ndirectory-ino=${inode}\n`,
  );
  if (bytes.byteLength >= RECEIPT_BYTES)
    throw new Error("private runtime trash receipt is too large");
  return bytes;
}

function sameTrashState(
  first: PrivateRuntimeTrashState,
  second: PrivateRuntimeTrashState,
): boolean {
  return (
    first.kind === second.kind &&
    (first.kind === "absent" ||
      (second.kind === "present" &&
        samePrivateRuntimeDirectoryOwnership(first.ownership, second.ownership)))
  );
}

function receiptAuthority(
  quarantine: PrivateRuntimeQuarantine,
): { readonly parent: string; readonly descriptor: number } | null {
  const descriptor = quarantine.parentDirectoryDescriptor;
  if (descriptor === null || !matchesPrivateRuntimeQuarantineParent(quarantine)) return null;
  return {
    parent:
      process.platform === "linux"
        ? `/proc/self/fd/${String(descriptor)}`
        : dirname(quarantine.payload),
    descriptor,
  };
}

function hasReceiptFinalizationBudget(budget: CleanupBudget): boolean {
  return (
    budget.maxWork - budget.work >= RECEIPT_FINALIZATION_WORK &&
    process.hrtime.bigint() + RECEIPT_FINALIZATION_NS < budget.deadline
  );
}

function consumeReceiptWork(budget: CleanupBudget | null): void {
  if (budget !== null) consumeCleanupBudget(budget);
}

function syncReceiptParent(parentDescriptor: number, budget: CleanupBudget | null): void {
  consumeReceiptWork(budget);
  fsyncSync(parentDescriptor);
}
