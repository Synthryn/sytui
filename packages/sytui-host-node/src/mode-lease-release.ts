import type { ModeLeaseResult } from "./mode-lease-types.ts";
import {
  enqueue,
  findMode,
  hasSuspendedLeases,
  type LeaseEntry,
  type ModeEntry,
  type ModeLeaseOwnership,
  removeEntry,
  record,
  type TokenState,
} from "./mode-lease-ownership.ts";
import { restoreMode } from "./mode-lease-lifecycle.ts";
import { toModeError } from "./mode-lease-validation.ts";

export function release(
  owner: ModeLeaseOwnership,
  entry: LeaseEntry,
  modeEntry: ModeEntry,
  token: TokenState,
  surfaceId: string,
): Promise<ModeLeaseResult> {
  if (token.result !== null) return Promise.resolve(token.result);
  if (token.operation !== null) return token.operation;
  const operation = enqueue(owner, () => releaseExclusive(owner, entry, modeEntry, surfaceId));
  token.operation = operation.then((result) => {
    token.result = result;
    return result;
  });
  return token.operation;
}

async function releaseExclusive(
  owner: ModeLeaseOwnership,
  entry: LeaseEntry,
  modeEntry: ModeEntry,
  surfaceId: string,
): Promise<ModeLeaseResult> {
  const currentModeEntry = findMode(owner, modeEntry.mode);
  if (currentModeEntry !== modeEntry || !owner.entries.includes(entry)) {
    entry.count = 0;
    entry.suspended = false;
    entry.state = "released";
    return Object.freeze({
      mode: modeEntry.mode,
      surfaceId,
      restored: true,
      record: record(entry),
      error: null,
    });
  }
  if (entry.count > 0) entry.count -= 1;
  if (modeEntry.count > 0) modeEntry.count -= 1;
  if (modeEntry.count > 0) {
    entry.state = entry.count > 0 ? "acquired" : "released";
    entry.suspended = modeEntry.suspended;
    owner.epoch += 1n;
    const leaseRecord = record(entry);
    if (entry.count === 0) removeEntry(owner, entry);
    owner.suspended = hasSuspendedLeases(owner);
    return Object.freeze({
      mode: modeEntry.mode,
      surfaceId,
      restored: false,
      record: leaseRecord,
      error: null,
    });
  }
  if (modeEntry.suspended || entry.state === "released") {
    entry.suspended = false;
    entry.state = "released";
    removeEntry(owner, entry);
    owner.suspended = hasSuspendedLeases(owner);
    return Object.freeze({
      mode: modeEntry.mode,
      surfaceId,
      restored: true,
      record: record(entry),
      error: null,
    });
  }
  entry.state = "restoring";
  try {
    await restoreMode(owner, modeEntry);
    modeEntry.suspended = false;
    entry.state = "released";
    entry.suspended = false;
    const leaseRecord = record(entry);
    removeEntry(owner, entry);
    owner.suspended = hasSuspendedLeases(owner);
    return Object.freeze({
      mode: modeEntry.mode,
      surfaceId,
      restored: true,
      record: leaseRecord,
      error: null,
    });
  } catch (cause: unknown) {
    const error = toModeError(cause, "release", modeEntry.mode);
    return Object.freeze({
      mode: modeEntry.mode,
      surfaceId,
      restored: false,
      record: record(entry),
      error,
    });
  } finally {
    owner.epoch += 1n;
  }
}
