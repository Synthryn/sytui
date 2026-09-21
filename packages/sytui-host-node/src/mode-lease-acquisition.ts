import {
  ModeLeaseError,
  type ModeLeaseRequest,
  type ModeLeaseToken,
  type TerminalMode,
} from "./mode-lease-types.ts";
import {
  enqueue,
  findEntry,
  findMode,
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

export function acquireSync(
  owner: ModeLeaseOwnership,
  mode: TerminalMode,
  request: ModeLeaseRequest,
): ModeLeaseToken {
  return acquireExclusiveSync(owner, mode, request);
}

export async function acquireExclusive(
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
  if (entry === undefined) {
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
    if (modeEntry === undefined) {
      const priorState = await readMode(owner, mode);
      modeEntry = {
        mode,
        priorState,
        order: owner.nextOrder,
        count: 0,
        suspended: false,
      };
      owner.nextOrder += 1;
      owner.modes.set(mode, modeEntry);
    }
    entry = {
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
  }
  if (modeEntry === undefined) {
    modeEntry = findMode(owner, mode);
    if (modeEntry === undefined) {
      throw new ModeLeaseError(
        "SYTUI_MODE_CONTROLLER_FAILURE",
        "a tracked terminal mode",
        mode,
        "restore the mode manager through a fresh terminal route",
      );
    }
  }
  if (modeEntry.count === 0 && !modeEntry.suspended) await setMode(owner, modeEntry.mode, true);
  entry.count += 1;
  modeEntry.count += 1;
  entry.suspended = modeEntry.suspended;
  entry.state = "acquired";
  owner.suspended = false;
  owner.epoch += 1n;
  const tokenState: TokenState = { result: null, operation: null };
  return Object.freeze({
    mode,
    surfaceId: request.surfaceId,
    surfaceKind: request.surfaceKind,
    release: () => release(owner, entry, modeEntry, tokenState, request.surfaceId),
  });
}

export function acquireExclusiveSync(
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
  if (entry === undefined) {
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
    if (modeEntry === undefined) {
      const priorState = readModeSync(owner, mode);
      modeEntry = {
        mode,
        priorState,
        order: owner.nextOrder,
        count: 0,
        suspended: false,
      };
      owner.nextOrder += 1;
      owner.modes.set(mode, modeEntry);
    }
    entry = {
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
  }
  if (modeEntry === undefined) {
    throw new ModeLeaseError(
      "SYTUI_MODE_CONTROLLER_FAILURE",
      "a tracked terminal mode",
      mode,
      "restore the mode manager through a fresh terminal route",
    );
  }
  if (modeEntry.count === 0 && !modeEntry.suspended) setModeSync(owner, modeEntry.mode, true);
  entry.count += 1;
  modeEntry.count += 1;
  entry.suspended = modeEntry.suspended;
  entry.state = "acquired";
  owner.suspended = false;
  owner.epoch += 1n;
  const tokenState: TokenState = { result: null, operation: null };
  return Object.freeze({
    mode,
    surfaceId: request.surfaceId,
    surfaceKind: request.surfaceKind,
    release: () => release(owner, entry, modeEntry, tokenState, request.surfaceId),
  });
}
