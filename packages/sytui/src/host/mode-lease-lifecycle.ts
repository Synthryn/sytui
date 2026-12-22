import {
  ModeLeaseError,
  type ModeLeaseRecord,
  type ModeRestoreReport,
  type ModePriorState,
  type TerminalMode,
} from "./mode-lease-types.ts";
import {
  enqueue,
  entriesFor,
  hasSuspendedLeases,
  hasUnsuspendedLeases,
  type LeaseEntry,
  type ModeEntry,
  type ModeLeaseOwnership,
  pruneReleased,
  record,
} from "./mode-lease-ownership.ts";
import { assertOpen, assertSynchronous, toModeError } from "./mode-lease-validation.ts";
import { isPromiseLike } from "../runtime/guards.ts";

function report(
  restored: readonly ModeLeaseRecord[],
  errors: readonly ModeLeaseError[],
): ModeRestoreReport {
  return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
}

function beginRestoring(entries: readonly LeaseEntry[]): void {
  for (const entry of entries) {
    if (entry.count > 0) entry.state = "restoring";
  }
}

function markSuspended(entries: readonly LeaseEntry[], suspended: ModeLeaseRecord[]): void {
  for (const entry of entries.toReversed()) {
    if (entry.count === 0) continue;
    entry.suspended = true;
    entry.state = "released";
    suspended.push(record(entry));
  }
}

function markResumed(entries: readonly LeaseEntry[], resumed: ModeLeaseRecord[]): void {
  for (const entry of entries) {
    if (entry.count === 0) continue;
    entry.suspended = false;
    entry.state = "acquired";
    resumed.push(record(entry));
  }
}

/** A failed restore leaves its entries "restoring" so that the next restore retries them. */
function beginFullRestore(entries: readonly LeaseEntry[]): void {
  for (const entry of entries) {
    if (entry.count > 0 || entry.state === "restoring") entry.state = "restoring";
  }
}

function needsRestore(modeEntry: ModeEntry, entries: readonly LeaseEntry[]): boolean {
  return modeEntry.count > 0 || entries.some((entry) => entry.state === "restoring");
}

function markRestored(
  modeEntry: ModeEntry,
  entries: readonly LeaseEntry[],
  restored: ModeLeaseRecord[],
): void {
  modeEntry.count = 0;
  modeEntry.suspended = false;
  for (const entry of entries.toReversed()) {
    entry.count = 0;
    entry.suspended = false;
    entry.state = "released";
    restored.push(record(entry));
  }
}

export function suspend(owner: ModeLeaseOwnership): Promise<ModeRestoreReport> {
  return enqueue(owner, async () => {
    assertOpen(owner);
    return suspendExclusive(owner);
  });
}

export function suspendSync(owner: ModeLeaseOwnership): ModeRestoreReport {
  assertOpen(owner);
  assertSynchronous(owner);
  return suspendExclusiveSync(owner);
}

async function suspendExclusive(owner: ModeLeaseOwnership): Promise<ModeRestoreReport> {
  if (!hasUnsuspendedLeases(owner)) return report([], []);
  const restored: ModeLeaseRecord[] = [];
  const errors: ModeLeaseError[] = [];
  for (const modeEntry of [...owner.modes.values()].toReversed()) {
    if (modeEntry.count === 0 || modeEntry.suspended) continue;
    const entries = entriesFor(owner, modeEntry);
    beginRestoring(entries);
    try {
      await restoreMode(owner, modeEntry);
      modeEntry.suspended = true;
      markSuspended(entries, restored);
    } catch (cause: unknown) {
      for (const entry of entries) {
        if (entry.count > 0) entry.state = "acquired";
      }
      errors.push(toModeError(cause, "suspend", modeEntry.mode));
    }
  }
  owner.suspended = hasSuspendedLeases(owner);
  owner.epoch += 1n;
  return report(restored, errors);
}

function suspendExclusiveSync(owner: ModeLeaseOwnership): ModeRestoreReport {
  if (!hasUnsuspendedLeases(owner)) return report([], []);
  const restored: ModeLeaseRecord[] = [];
  const errors: ModeLeaseError[] = [];
  for (const modeEntry of [...owner.modes.values()].toReversed()) {
    if (modeEntry.count === 0 || modeEntry.suspended) continue;
    const entries = entriesFor(owner, modeEntry);
    beginRestoring(entries);
    try {
      setModeSync(owner, modeEntry.mode, modeEntry.priorState === "enabled");
      modeEntry.suspended = true;
      markSuspended(entries, restored);
    } catch (cause: unknown) {
      for (const entry of entries) {
        if (entry.count > 0) entry.state = "acquired";
      }
      errors.push(toModeError(cause, "suspend", modeEntry.mode));
    }
  }
  owner.suspended = hasSuspendedLeases(owner);
  owner.epoch += 1n;
  return report(restored, errors);
}

export function resume(owner: ModeLeaseOwnership): Promise<ModeRestoreReport> {
  return enqueue(owner, async () => {
    assertOpen(owner);
    return resumeExclusive(owner);
  });
}

export function resumeSync(owner: ModeLeaseOwnership): ModeRestoreReport {
  assertOpen(owner);
  assertSynchronous(owner);
  return resumeExclusiveSync(owner);
}

export async function resumeExclusive(owner: ModeLeaseOwnership): Promise<ModeRestoreReport> {
  if (!hasSuspendedLeases(owner)) return report([], []);
  const restored: ModeLeaseRecord[] = [];
  const errors: ModeLeaseError[] = [];
  for (const modeEntry of owner.modes.values()) {
    if (modeEntry.count === 0 || !modeEntry.suspended) continue;
    const entries = entriesFor(owner, modeEntry);
    beginRestoring(entries);
    try {
      await setMode(owner, modeEntry.mode, true);
      modeEntry.suspended = false;
      markResumed(entries, restored);
    } catch (cause: unknown) {
      for (const entry of entries) {
        if (entry.count > 0) {
          entry.suspended = true;
          entry.state = "released";
        }
      }
      errors.push(toModeError(cause, "resume", modeEntry.mode));
    }
  }
  owner.suspended = hasSuspendedLeases(owner);
  owner.epoch += 1n;
  return report(restored, errors);
}

export function resumeExclusiveSync(owner: ModeLeaseOwnership): ModeRestoreReport {
  if (!hasSuspendedLeases(owner)) return report([], []);
  const restored: ModeLeaseRecord[] = [];
  const errors: ModeLeaseError[] = [];
  for (const modeEntry of owner.modes.values()) {
    if (modeEntry.count === 0 || !modeEntry.suspended) continue;
    const entries = entriesFor(owner, modeEntry);
    beginRestoring(entries);
    try {
      setModeSync(owner, modeEntry.mode, true);
      modeEntry.suspended = false;
      markResumed(entries, restored);
    } catch (cause: unknown) {
      for (const entry of entries) {
        if (entry.count > 0) {
          entry.suspended = true;
          entry.state = "released";
        }
      }
      errors.push(toModeError(cause, "resume", modeEntry.mode));
    }
  }
  owner.suspended = hasSuspendedLeases(owner);
  owner.epoch += 1n;
  return report(restored, errors);
}

export function restoreAll(owner: ModeLeaseOwnership): Promise<ModeRestoreReport> {
  return enqueue(owner, () => restoreAllExclusive(owner));
}

export function restoreModeSync(owner: ModeLeaseOwnership, mode: TerminalMode): ModeRestoreReport {
  if (owner.closed) return report([], []);
  assertSynchronous(owner);
  const modeEntry = owner.modes.get(mode);
  if (modeEntry === undefined) return report([], []);
  const result = restoreModeEntrySync(owner, modeEntry);
  owner.suspended = hasSuspendedLeases(owner);
  if (result.restored.length > 0) owner.epoch += 1n;
  pruneReleased(owner);
  return result;
}

export function closeSync(owner: ModeLeaseOwnership): ModeRestoreReport {
  if (owner.closed) return report([], []);
  assertSynchronous(owner);
  owner.closing = true;
  const result = restoreAllSync(owner);
  if (result.errors.length === 0) owner.closed = true;
  return result;
}

function restoreAllSync(owner: ModeLeaseOwnership): ModeRestoreReport {
  const restored: ModeLeaseRecord[] = [];
  const errors: ModeLeaseError[] = [];
  for (const modeEntry of [...owner.modes.values()].toReversed()) {
    const result = restoreModeEntrySync(owner, modeEntry);
    restored.push(...result.restored);
    errors.push(...result.errors);
  }
  owner.suspended = hasSuspendedLeases(owner);
  if (restored.length > 0) owner.epoch += 1n;
  pruneReleased(owner);
  return report(restored, errors);
}

function restoreModeEntrySync(owner: ModeLeaseOwnership, modeEntry: ModeEntry): ModeRestoreReport {
  const entries = entriesFor(owner, modeEntry);
  if (!needsRestore(modeEntry, entries)) return report([], []);
  beginFullRestore(entries);
  try {
    if (!modeEntry.suspended)
      setModeSync(owner, modeEntry.mode, modeEntry.priorState === "enabled");
    const restored: ModeLeaseRecord[] = [];
    markRestored(modeEntry, entries, restored);
    return report(restored, []);
  } catch (cause: unknown) {
    beginFullRestore(entries);
    return report([], [toModeError(cause, "restore", modeEntry.mode)]);
  }
}

async function restoreAllExclusive(owner: ModeLeaseOwnership): Promise<ModeRestoreReport> {
  const restored: ModeLeaseRecord[] = [];
  const errors: ModeLeaseError[] = [];
  for (const modeEntry of [...owner.modes.values()].toReversed()) {
    const entries = entriesFor(owner, modeEntry);
    if (!needsRestore(modeEntry, entries)) continue;
    beginFullRestore(entries);
    try {
      await restoreMode(owner, modeEntry);
      markRestored(modeEntry, entries, restored);
    } catch (cause: unknown) {
      beginFullRestore(entries);
      errors.push(toModeError(cause, "restore", modeEntry.mode));
    }
  }
  owner.suspended = hasSuspendedLeases(owner);
  if (restored.length > 0) owner.epoch += 1n;
  pruneReleased(owner);
  return report(restored, errors);
}

export function close(owner: ModeLeaseOwnership): Promise<ModeRestoreReport> {
  if (owner.closeOperation !== null) return owner.closeOperation;
  owner.closing = true;
  const operation = enqueue(owner, async () => {
    if (owner.closed) return report([], []);
    const result = await restoreAllExclusive(owner);
    if (result.errors.length === 0) owner.closed = true;
    return result;
  });
  owner.closeOperation = operation;
  void operation.then(
    (result) => {
      if (owner.closeOperation === operation && result.errors.length > 0) {
        owner.closeOperation = null;
      }
      return undefined;
    },
    () => {
      if (owner.closeOperation === operation) owner.closeOperation = null;
      return undefined;
    },
  );
  return operation;
}

export function restoreMode(owner: ModeLeaseOwnership, modeEntry: ModeEntry): Promise<void> {
  return setMode(owner, modeEntry.mode, modeEntry.priorState === "enabled");
}

function normalizedModeState(state: unknown): ModePriorState {
  if (state === "disabled" || state === "enabled" || state === "unknown") return state;
  throw new ModeLeaseError(
    "SYTUI_MODE_CONTROLLER_FAILURE",
    "disabled, enabled, or unknown mode state",
    String(state),
    "return a normalized mode state",
  );
}

function asyncControllerError(mode: TerminalMode): ModeLeaseError {
  return new ModeLeaseError(
    "SYTUI_MODE_CONTROLLER_FAILURE",
    "a synchronous mode controller",
    `${mode} controller returned a promise`,
    "use acquire() for asynchronous mode controllers",
  );
}

export async function readMode(
  owner: ModeLeaseOwnership,
  mode: TerminalMode,
): Promise<ModePriorState> {
  try {
    return normalizedModeState(await owner.controller.read(mode));
  } catch (cause: unknown) {
    throw toModeError(cause, "read", mode);
  }
}

export function readModeSync(owner: ModeLeaseOwnership, mode: TerminalMode): ModePriorState {
  try {
    const state = owner.controller.read(mode);
    if (isPromiseLike(state)) throw asyncControllerError(mode);
    return normalizedModeState(state);
  } catch (cause: unknown) {
    throw toModeError(cause, "read", mode);
  }
}

export async function setMode(
  owner: ModeLeaseOwnership,
  mode: TerminalMode,
  enabled: boolean,
): Promise<void> {
  try {
    await owner.controller.set(mode, enabled);
  } catch (cause: unknown) {
    throw toModeError(cause, enabled ? "acquire" : "restore", mode);
  }
}

export function setModeSync(owner: ModeLeaseOwnership, mode: TerminalMode, enabled: boolean): void {
  try {
    if (isPromiseLike(owner.controller.set(mode, enabled))) throw asyncControllerError(mode);
  } catch (cause: unknown) {
    throw toModeError(cause, enabled ? "acquire" : "restore", mode);
  }
}
