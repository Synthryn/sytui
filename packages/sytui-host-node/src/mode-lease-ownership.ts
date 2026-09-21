import type {
  ModeController,
  ModeLeaseRecord,
  ModeLeaseResult,
  ModeLeaseSnapshot,
  ModeLeaseState,
  ModePriorState,
  ModeRestoreReport,
  ModeSurfaceKind,
  TerminalMode,
} from "./mode-lease-types.ts";

export interface ModeEntry {
  readonly mode: TerminalMode;
  readonly priorState: ModePriorState;
  readonly order: number;
  count: number;
  suspended: boolean;
}

export interface LeaseEntry {
  readonly modeEntry: ModeEntry;
  readonly surfaceId: string;
  readonly surfaceKind: ModeSurfaceKind;
  readonly order: number;
  count: number;
  state: ModeLeaseState;
  suspended: boolean;
}

export interface TokenState {
  result: ModeLeaseResult | null;
  operation: Promise<ModeLeaseResult> | null;
}

export interface ModeLeaseOwnership {
  readonly controller: ModeController;
  readonly maxLeases: number;
  readonly maxSurfaceEntries: number;
  readonly entries: LeaseEntry[];
  readonly modes: Map<TerminalMode, ModeEntry>;
  nextOrder: number;
  epoch: bigint;
  suspended: boolean;
  closed: boolean;
  closing: boolean;
  activeOperations: number;
  operationTail: Promise<void>;
  closeOperation: Promise<ModeRestoreReport> | null;
}

export function createModeLeaseOwnership(
  controller: ModeController,
  maxLeases: number,
  maxSurfaceEntries: number,
): ModeLeaseOwnership {
  return {
    controller,
    maxLeases,
    maxSurfaceEntries,
    entries: [],
    modes: new Map<TerminalMode, ModeEntry>(),
    nextOrder: 0,
    epoch: 0n,
    suspended: false,
    closed: false,
    closing: false,
    activeOperations: 0,
    operationTail: Promise.resolve(),
    closeOperation: null,
  };
}

export function snapshot(owner: ModeLeaseOwnership): ModeLeaseSnapshot {
  return Object.freeze({
    epoch: owner.epoch.toString(10),
    suspended: owner.suspended,
    leases: Object.freeze(owner.entries.map((entry) => record(entry))),
  });
}

export function findEntry(
  owner: ModeLeaseOwnership,
  modeEntry: ModeEntry | undefined,
  surfaceId: string,
): LeaseEntry | undefined {
  if (modeEntry === undefined) return undefined;
  return owner.entries.find(
    (entry) => entry.modeEntry === modeEntry && entry.surfaceId === surfaceId,
  );
}

export function findMode(owner: ModeLeaseOwnership, mode: TerminalMode): ModeEntry | undefined {
  return owner.modes.get(mode);
}

export function entriesFor(owner: ModeLeaseOwnership, modeEntry: ModeEntry): LeaseEntry[] {
  return owner.entries.filter((entry) => entry.modeEntry === modeEntry);
}

export function hasUnsuspendedLeases(owner: ModeLeaseOwnership): boolean {
  return owner.entries.some((entry) => entry.count > 0 && !entry.suspended);
}

export function hasSuspendedLeases(owner: ModeLeaseOwnership): boolean {
  return owner.entries.some((entry) => entry.count > 0 && entry.suspended);
}

export function enqueue<Value>(
  owner: ModeLeaseOwnership,
  operation: () => Value | PromiseLike<Value>,
): Promise<Value> {
  owner.activeOperations += 1;
  const run = owner.operationTail.then(operation, operation);
  owner.operationTail = run.then(
    () => {
      owner.activeOperations -= 1;
      return undefined;
    },
    () => {
      owner.activeOperations -= 1;
      return undefined;
    },
  );
  return run;
}

export function removeEntry(owner: ModeLeaseOwnership, entry: LeaseEntry): void {
  const index = owner.entries.indexOf(entry);
  if (index >= 0) owner.entries.splice(index, 1);
  if (!owner.entries.some((candidate) => candidate.modeEntry === entry.modeEntry)) {
    owner.modes.delete(entry.modeEntry.mode);
  }
}

export function pruneReleased(owner: ModeLeaseOwnership): void {
  for (let index = owner.entries.length - 1; index >= 0; index -= 1) {
    const entry = owner.entries[index];
    if (entry !== undefined && entry.count === 0 && entry.state === "released") {
      removeEntry(owner, entry);
    }
  }
}

export function record(entry: LeaseEntry): ModeLeaseRecord {
  return Object.freeze({
    mode: entry.modeEntry.mode,
    surfaceId: entry.surfaceId,
    surfaceKind: entry.surfaceKind,
    count: entry.count,
    priorState: entry.modeEntry.priorState,
    targetState: "enabled" as const,
    state: entry.state,
  });
}
