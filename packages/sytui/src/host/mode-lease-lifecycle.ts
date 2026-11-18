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
  type ModeEntry,
  type ModeLeaseOwnership,
  pruneReleased,
  record,
} from "./mode-lease-ownership.ts";
import { assertOpen, assertSynchronous, toModeError } from "./mode-lease-validation.ts";
import { isPromiseLike } from "../runtime/guards.ts";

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
  if (!hasUnsuspendedLeases(owner)) return Object.freeze({ restored: [], errors: [] });
  const restored: ModeLeaseRecord[] = [];
  const errors: ModeLeaseError[] = [];
  const modes = [...owner.modes.values()];
  for (let index = modes.length - 1; index >= 0; index -= 1) {
    const modeEntry = modes[index];
    if (modeEntry === undefined || modeEntry.count === 0 || modeEntry.suspended) continue;
    const entries = entriesFor(owner, modeEntry);
    for (const entry of entries) {
      if (entry.count > 0) entry.state = "restoring";
    }
    try {
      if (!modeEntry.suspended) await restoreMode(owner, modeEntry);
      modeEntry.suspended = true;
      for (let entryIndex = entries.length - 1; entryIndex >= 0; entryIndex -= 1) {
        const entry = entries[entryIndex];
        if (entry === undefined || entry.count === 0) continue;
        entry.suspended = true;
        entry.state = "released";
        restored.push(record(entry));
      }
    } catch (cause: unknown) {
      for (const entry of entries) {
        if (entry.count > 0) entry.state = "acquired";
      }
      errors.push(toModeError(cause, "suspend", modeEntry.mode));
    }
  }
  owner.suspended = hasSuspendedLeases(owner);
  owner.epoch += 1n;
  return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
}

function suspendExclusiveSync(owner: ModeLeaseOwnership): ModeRestoreReport {
  if (!hasUnsuspendedLeases(owner)) return Object.freeze({ restored: [], errors: [] });
  const restored: ModeLeaseRecord[] = [];
  const errors: ModeLeaseError[] = [];
  const modes = [...owner.modes.values()];
  for (let index = modes.length - 1; index >= 0; index -= 1) {
    const modeEntry = modes[index];
    if (modeEntry === undefined || modeEntry.count === 0 || modeEntry.suspended) continue;
    const entries = entriesFor(owner, modeEntry);
    for (const entry of entries) {
      if (entry.count > 0) entry.state = "restoring";
    }
    try {
      restoreModeSyncPhysical(owner, modeEntry);
      modeEntry.suspended = true;
      for (let entryIndex = entries.length - 1; entryIndex >= 0; entryIndex -= 1) {
        const entry = entries[entryIndex];
        if (entry === undefined || entry.count === 0) continue;
        entry.suspended = true;
        entry.state = "released";
        restored.push(record(entry));
      }
    } catch (cause: unknown) {
      for (const entry of entries) {
        if (entry.count > 0) entry.state = "acquired";
      }
      errors.push(toModeError(cause, "suspend", modeEntry.mode));
    }
  }
  owner.suspended = hasSuspendedLeases(owner);
  owner.epoch += 1n;
  return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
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
  if (!hasSuspendedLeases(owner)) return Object.freeze({ restored: [], errors: [] });
  const restored: ModeLeaseRecord[] = [];
  const errors: ModeLeaseError[] = [];
  for (const modeEntry of owner.modes.values()) {
    if (modeEntry.count === 0 || !modeEntry.suspended) continue;
    const entries = entriesFor(owner, modeEntry);
    for (const entry of entries) {
      if (entry.count > 0) entry.state = "restoring";
    }
    try {
      await setMode(owner, modeEntry.mode, true);
      modeEntry.suspended = false;
      for (const entry of entries) {
        if (entry.count === 0) continue;
        entry.suspended = false;
        entry.state = "acquired";
        restored.push(record(entry));
      }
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
  return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
}

export function resumeExclusiveSync(owner: ModeLeaseOwnership): ModeRestoreReport {
  if (!hasSuspendedLeases(owner)) return Object.freeze({ restored: [], errors: [] });
  const restored: ModeLeaseRecord[] = [];
  const errors: ModeLeaseError[] = [];
  for (const modeEntry of owner.modes.values()) {
    if (modeEntry.count === 0 || !modeEntry.suspended) continue;
    const entries = entriesFor(owner, modeEntry);
    for (const entry of entries) {
      if (entry.count > 0) entry.state = "restoring";
    }
    try {
      setModeSync(owner, modeEntry.mode, true);
      modeEntry.suspended = false;
      for (const entry of entries) {
        if (entry.count === 0) continue;
        entry.suspended = false;
        entry.state = "acquired";
        restored.push(record(entry));
      }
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
  return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
}

export function restoreAll(owner: ModeLeaseOwnership): Promise<ModeRestoreReport> {
  return enqueue(owner, () => restoreAllExclusive(owner));
}

export function restoreModeSync(owner: ModeLeaseOwnership, mode: TerminalMode): ModeRestoreReport {
  if (owner.closed) return Object.freeze({ restored: [], errors: [] });
  assertSynchronous(owner);
  return restoreModeExclusiveSync(owner, mode);
}

export function closeSync(owner: ModeLeaseOwnership): ModeRestoreReport {
  if (owner.closed) return Object.freeze({ restored: [], errors: [] });
  assertSynchronous(owner);
  owner.closing = true;
  const report = restoreAllSync(owner);
  if (report.errors.length === 0) owner.closed = true;
  return report;
}

function restoreAllSync(owner: ModeLeaseOwnership): ModeRestoreReport {
  const restored: ModeLeaseRecord[] = [];
  const errors: ModeLeaseError[] = [];
  const modes = [...owner.modes.values()];
  for (let index = modes.length - 1; index >= 0; index -= 1) {
    const modeEntry = modes[index];
    if (modeEntry === undefined) continue;
    const report = restoreModeEntrySync(owner, modeEntry, "restore");
    restored.push(...report.restored);
    errors.push(...report.errors);
  }
  owner.suspended = hasSuspendedLeases(owner);
  if (restored.length > 0) owner.epoch += 1n;
  pruneReleased(owner);
  return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
}

function restoreModeExclusiveSync(
  owner: ModeLeaseOwnership,
  mode: TerminalMode,
): ModeRestoreReport {
  const modeEntry = owner.modes.get(mode);
  if (modeEntry === undefined) return Object.freeze({ restored: [], errors: [] });
  const report = restoreModeEntrySync(owner, modeEntry, "restore");
  owner.suspended = hasSuspendedLeases(owner);
  if (report.restored.length > 0) owner.epoch += 1n;
  pruneReleased(owner);
  return report;
}

function restoreModeEntrySync(
  owner: ModeLeaseOwnership,
  modeEntry: ModeEntry,
  operation: "restore",
): ModeRestoreReport {
  const entries = entriesFor(owner, modeEntry);
  const needsRestore = modeEntry.count > 0 || entries.some((entry) => entry.state === "restoring");
  if (!needsRestore) return Object.freeze({ restored: [], errors: [] });
  for (const entry of entries) {
    if (entry.count > 0 || entry.state === "restoring") entry.state = "restoring";
  }
  try {
    if (!modeEntry.suspended) restoreModeSyncPhysical(owner, modeEntry);
    modeEntry.count = 0;
    modeEntry.suspended = false;
    const restored: ModeLeaseRecord[] = [];
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry === undefined) continue;
      entry.count = 0;
      entry.suspended = false;
      entry.state = "released";
      restored.push(record(entry));
    }
    return Object.freeze({ restored: Object.freeze(restored), errors: [] });
  } catch (cause: unknown) {
    for (const entry of entries) {
      if (entry.count > 0 || entry.state === "restoring") entry.state = "restoring";
    }
    return Object.freeze({
      restored: [],
      errors: Object.freeze([toModeError(cause, operation, modeEntry.mode)]),
    });
  }
}

async function restoreAllExclusive(owner: ModeLeaseOwnership): Promise<ModeRestoreReport> {
  const restored: ModeLeaseRecord[] = [];
  const errors: ModeLeaseError[] = [];
  const modes = [...owner.modes.values()];
  for (let index = modes.length - 1; index >= 0; index -= 1) {
    const modeEntry = modes[index];
    if (modeEntry === undefined) continue;
    const entries = entriesFor(owner, modeEntry);
    const needsRestore =
      modeEntry.count > 0 || entries.some((entry) => entry.state === "restoring");
    if (!needsRestore) continue;
    for (const entry of entries) {
      if (entry.count > 0 || entry.state === "restoring") entry.state = "restoring";
    }
    try {
      await restoreMode(owner, modeEntry);
      modeEntry.count = 0;
      modeEntry.suspended = false;
      for (let entryIndex = entries.length - 1; entryIndex >= 0; entryIndex -= 1) {
        const entry = entries[entryIndex];
        if (entry === undefined) continue;
        entry.count = 0;
        entry.suspended = false;
        entry.state = "released";
        restored.push(record(entry));
      }
    } catch (cause: unknown) {
      for (const entry of entries) {
        if (entry.count > 0 || entry.state === "restoring") entry.state = "restoring";
      }
      errors.push(toModeError(cause, "restore", modeEntry.mode));
    }
  }
  owner.suspended = hasSuspendedLeases(owner);
  if (restored.length > 0) owner.epoch += 1n;
  pruneReleased(owner);
  return Object.freeze({ restored: Object.freeze(restored), errors: Object.freeze(errors) });
}

export function close(owner: ModeLeaseOwnership): Promise<ModeRestoreReport> {
  if (owner.closeOperation !== null) return owner.closeOperation;
  owner.closing = true;
  const operation = enqueue(owner, async () => {
    if (owner.closed) return Object.freeze({ restored: [], errors: [] });
    const report = await restoreAllExclusive(owner);
    if (report.errors.length === 0) owner.closed = true;
    return report;
  });
  owner.closeOperation = operation;
  void operation.then(
    (report) => {
      if (owner.closeOperation === operation && report.errors.length > 0) {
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

export async function restoreMode(owner: ModeLeaseOwnership, modeEntry: ModeEntry): Promise<void> {
  if (modeEntry.priorState === "enabled") {
    await setMode(owner, modeEntry.mode, true);
    return;
  }
  await setMode(owner, modeEntry.mode, false);
}

export async function readMode(
  owner: ModeLeaseOwnership,
  mode: TerminalMode,
): Promise<ModePriorState> {
  try {
    const state = await owner.controller.read(mode);
    if (state === "disabled" || state === "enabled" || state === "unknown") return state;
    throw new ModeLeaseError(
      "SYTUI_MODE_CONTROLLER_FAILURE",
      "disabled, enabled, or unknown mode state",
      String(state),
      "return a normalized mode state",
    );
  } catch (cause: unknown) {
    throw toModeError(cause, "read", mode);
  }
}

export function readModeSync(owner: ModeLeaseOwnership, mode: TerminalMode): ModePriorState {
  try {
    const state = owner.controller.read(mode);
    if (isPromiseLike(state)) {
      throw new ModeLeaseError(
        "SYTUI_MODE_CONTROLLER_FAILURE",
        "a synchronous mode controller",
        `${mode} controller returned a promise`,
        "use acquire() for asynchronous mode controllers",
      );
    }
    if (state === "disabled" || state === "enabled" || state === "unknown") return state;
    throw new ModeLeaseError(
      "SYTUI_MODE_CONTROLLER_FAILURE",
      "disabled, enabled, or unknown mode state",
      String(state),
      "return a normalized mode state",
    );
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
    const result = owner.controller.set(mode, enabled);
    if (isPromiseLike(result)) {
      throw new ModeLeaseError(
        "SYTUI_MODE_CONTROLLER_FAILURE",
        "a synchronous mode controller",
        `${mode} controller returned a promise`,
        "use acquire() for asynchronous mode controllers",
      );
    }
  } catch (cause: unknown) {
    throw toModeError(cause, enabled ? "acquire" : "restore", mode);
  }
}

function restoreModeSyncPhysical(owner: ModeLeaseOwnership, modeEntry: ModeEntry): void {
  if (modeEntry.priorState === "enabled") {
    setModeSync(owner, modeEntry.mode, true);
    return;
  }
  setModeSync(owner, modeEntry.mode, false);
}
