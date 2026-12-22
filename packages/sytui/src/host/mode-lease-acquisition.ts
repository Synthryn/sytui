import {
  ModeLeaseError,
  type ModeLeaseRequest,
  type ModeLeaseToken,
  type ModePriorState,
  type TerminalMode,
} from "./mode-lease-types.ts";
import {
  enqueue,
  findEntry,
  findMode,
  type LeaseEntry,
  type ModeEntry,
  type ModeLeaseOwnership,
  type TokenState,
} from "./mode-lease-ownership.ts";
import {
  readMode,
  readModeSync,
  resumeExclusive,
  resumeExclusiveSync,
  setMode,
  setModeSync,
} from "./mode-lease-lifecycle.ts";
import { release } from "./mode-lease-release.ts";
import { assertNotClosed } from "./mode-lease-validation.ts";

export function acquire(
  owner: ModeLeaseOwnership,
  mode: TerminalMode,
  request: ModeLeaseRequest,
): Promise<ModeLeaseToken> {
  return enqueue(owner, () => acquireExclusive(owner, mode, request));
}

async function acquireExclusive(
  owner: ModeLeaseOwnership,
  mode: TerminalMode,
  request: ModeLeaseRequest,
): Promise<ModeLeaseToken> {
  assertNotClosed(owner);
  if (owner.suspended) {
    const report = await resumeExclusive(owner);
    const error = report.errors[0];
    if (error !== undefined) throw error;
  }
  let modeEntry = findMode(owner, mode);
  let entry = findEntry(owner, modeEntry, request.surfaceId);
  if (entry === undefined) assertCapacity(owner, modeEntry);
  modeEntry ??= addModeEntry(owner, mode, await readMode(owner, mode));
  entry ??= addEntry(owner, modeEntry, request);
  if (modeEntry.count === 0 && !modeEntry.suspended) await setMode(owner, mode, true);
  return grant(owner, modeEntry, entry, request);
}

export function acquireSync(
  owner: ModeLeaseOwnership,
  mode: TerminalMode,
  request: ModeLeaseRequest,
): ModeLeaseToken {
  assertNotClosed(owner);
  if (owner.suspended) {
    const report = resumeExclusiveSync(owner);
    const error = report.errors[0];
    if (error !== undefined) throw error;
  }
  let modeEntry = findMode(owner, mode);
  let entry = findEntry(owner, modeEntry, request.surfaceId);
  if (entry === undefined) assertCapacity(owner, modeEntry);
  modeEntry ??= addModeEntry(owner, mode, readModeSync(owner, mode));
  entry ??= addEntry(owner, modeEntry, request);
  if (modeEntry.count === 0 && !modeEntry.suspended) setModeSync(owner, mode, true);
  return grant(owner, modeEntry, entry, request);
}

/** Refuses a new surface entry, or a new physical mode, beyond the configured limits. */
function assertCapacity(owner: ModeLeaseOwnership, modeEntry: ModeEntry | undefined): void {
  if (owner.entries.length >= owner.maxSurfaceEntries) {
    throw new ModeLeaseError(
      "SYTUI_MODE_LIMIT_EXCEEDED",
      `at most ${owner.maxSurfaceEntries} logical surface entries`,
      "surface-entry capacity",
      "release an existing surface mode lease before acquiring another",
    );
  }
  if (modeEntry === undefined && owner.modes.size >= owner.maxLeases) {
    throw new ModeLeaseError(
      "SYTUI_MODE_LIMIT_EXCEEDED",
      `at most ${owner.maxLeases} active physical mode leases`,
      "mode lease capacity",
      "release an existing mode lease before acquiring another",
    );
  }
}

function addModeEntry(
  owner: ModeLeaseOwnership,
  mode: TerminalMode,
  priorState: ModePriorState,
): ModeEntry {
  const modeEntry = { mode, priorState, order: owner.nextOrder, count: 0, suspended: false };
  owner.nextOrder += 1;
  owner.modes.set(mode, modeEntry);
  return modeEntry;
}

function addEntry(
  owner: ModeLeaseOwnership,
  modeEntry: ModeEntry,
  request: ModeLeaseRequest,
): LeaseEntry {
  const entry: LeaseEntry = {
    modeEntry,
    surfaceId: request.surfaceId,
    surfaceKind: request.surfaceKind,
    order: owner.nextOrder,
    count: 0,
    state: "released",
    suspended: modeEntry.suspended,
  };
  owner.nextOrder += 1;
  owner.entries.push(entry);
  return entry;
}

function grant(
  owner: ModeLeaseOwnership,
  modeEntry: ModeEntry,
  entry: LeaseEntry,
  request: ModeLeaseRequest,
): ModeLeaseToken {
  entry.count += 1;
  modeEntry.count += 1;
  entry.suspended = modeEntry.suspended;
  entry.state = "acquired";
  owner.suspended = false;
  owner.epoch += 1n;
  const tokenState: TokenState = { result: null, operation: null };
  return Object.freeze({
    mode: modeEntry.mode,
    surfaceId: request.surfaceId,
    surfaceKind: request.surfaceKind,
    release: () => release(owner, entry, modeEntry, tokenState, request.surfaceId),
  });
}
