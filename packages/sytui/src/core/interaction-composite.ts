import { displayKeySequence } from "./interaction-keymap.ts";
import { keySignature, normalizeKeyStroke } from "./interaction-commands.ts";
import { shorterPrefix } from "./interaction-commands-validation.ts";
import {
  errorRecord,
  DEFAULT_COMPOSITE_TIMEOUT_MS,
  MAX_COMPOSITE_KEYS,
  MAX_COMPOSITE_TIMEOUT_MS,
  validIdentifier,
  type InteractionResult,
  type KeyStroke,
} from "./interaction-shared.ts";
import { success, failure } from "../runtime/result.ts";
import { compareOrdinal } from "../runtime/text.ts";

export interface CompositeKeyProgress {
  readonly resolution: CompositeKeyResolution;
  readonly sequence: readonly KeyStroke[];
}

export type CompositeKeyClock = () => number;

export interface CompositeKeyRouterOptions {
  readonly maxContracts?: number;
  /** How long a pending prefix waits; 0 waits for the next stroke. A function is read per prefix. */
  readonly timeoutMs?: number | (() => number | undefined);
  /** Monotonic clock. */
  readonly now?: CompositeKeyClock;
  readonly allowOverlapping?: boolean;
}

/** `conflicts` is a lazy accessor: the overlap list is quadratic, so it is built on first read. */
export interface CompositeKeyDiagnostics {
  readonly contractCount: number;
  readonly pending: readonly KeyStroke[];
  readonly pendingSince: number | null;
  readonly pendingDeadline: number | null;
  readonly timeoutMs: number;
  readonly allowOverlapping: boolean;
  readonly conflicts: readonly CompositeKeyConflictDiagnostic[];
}

/** `contracts` is a lazy accessor like `conflicts`. */
export interface CompositeKeyInspection extends CompositeKeyDiagnostics {
  readonly contracts: readonly CompositeKeyContractInspection[];
  readonly pendingDisplay: string | null;
}

interface CompositeKeyContractInspection extends CompositeKeyContract {
  readonly signature: string;
  readonly display: string;
}

export interface CompositeKeyConflictDiagnostic {
  readonly kind: "exact" | "prefix";
  readonly signature: string;
  readonly conflictingSignature: string;
  readonly contractId: string;
  readonly conflictingContractId: string;
  readonly commandId: string;
  readonly conflictingCommandId: string;
}
export interface CompositeKeyContract {
  readonly id: string;
  readonly sequence: readonly KeyStroke[];
  readonly commandId: string;
}

export type CompositeKeyResolution =
  | Readonly<{ readonly status: "none" }>
  | Readonly<{ readonly status: "prefix"; readonly contractId: string }>
  | Readonly<{ readonly status: "match"; readonly contractId: string; readonly commandId: string }>;

type CompositeKeyEntry = Readonly<{
  readonly contract: CompositeKeyContract;
  readonly signature: string;
}>;

interface CompositeKeyDerived {
  readonly entries: ReadonlyMap<string, CompositeKeyEntry>;
  conflicts: readonly CompositeKeyConflictDiagnostic[] | null;
  inspected: readonly CompositeKeyContractInspection[] | null;
}

export class CompositeKeyRouter {
  #contracts = new Map<string, CompositeKeyEntry>();
  readonly #maxContracts: number;
  readonly #timeoutSource: CompositeKeyRouterOptions["timeoutMs"];
  readonly #now: CompositeKeyClock;
  readonly #allowOverlapping: boolean;
  #pending: readonly KeyStroke[] = Object.freeze([]);
  #pendingSince: number | null = null;
  #pendingDeadline: number | null = null;
  #lastNow = 0;
  /** Bound to the current `#contracts` map; a change of contracts drops it. */
  #derived: CompositeKeyDerived | null = null;

  constructor(options: CompositeKeyRouterOptions = {}) {
    this.#maxContracts = Math.min(
      MAX_COMPOSITE_KEYS,
      Math.max(1, Math.floor(options.maxContracts ?? MAX_COMPOSITE_KEYS)),
    );
    this.#timeoutSource = options.timeoutMs;
    this.#now = options.now ?? (() => performance.now());
    this.#allowOverlapping = options.allowOverlapping === true;
  }

  register(contract: CompositeKeyContract): InteractionResult<boolean> {
    if (!validIdentifier(contract.id) || !validIdentifier(contract.commandId)) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.composite.register",
          ["valid composite and command identifiers"],
          [contract.id, contract.commandId],
          "use bounded stable identifiers",
        ),
      );
    }
    if (this.#contracts.has(contract.id) || this.#contracts.size >= this.#maxContracts) {
      return failure(
        errorRecord(
          this.#contracts.has(contract.id)
            ? "interaction-command-invalid"
            : "interaction-limit-exceeded",
          "interaction.composite.register",
          [
            this.#contracts.has(contract.id)
              ? "an unused contract ID"
              : `at most ${this.#maxContracts} contracts`,
          ],
          [contract.id],
          "remove an existing contract or use a bounded registry",
        ),
      );
    }
    const signature = keySignature(contract.sequence);
    if (!signature.ok) return signature;
    const sequence: KeyStroke[] = [];
    for (const stroke of contract.sequence) {
      const normalized = normalizeKeyStroke(stroke);
      if (!normalized.ok) return normalized;
      sequence.push(cloneKeyStroke(normalized.value));
    }
    if (!this.#allowOverlapping) {
      for (const existing of this.#contracts.values()) {
        const sameSequence = existing.signature === signature.value;
        const hasPrefixConflict =
          existing.signature.startsWith(`${signature.value}>`) ||
          signature.value.startsWith(`${existing.signature}>`);
        if (sameSequence || hasPrefixConflict) {
          return failure(
            errorRecord(
              "interaction-command-conflict",
              "interaction.composite.register",
              ["non-overlapping composite key sequences"],
              [signature.value, existing.signature],
              "choose a distinct sequence or remove the existing contract",
            ),
          );
        }
      }
    }
    // An earlier snapshot still reads its lazy lists from the old map.
    if (this.#derived !== null) {
      this.#contracts = new Map(this.#contracts);
      this.#derived = null;
    }
    this.#contracts.set(
      contract.id,
      Object.freeze({
        contract: Object.freeze({ ...contract, sequence: Object.freeze(sequence) }),
        signature: signature.value,
      }),
    );
    return success(true);
  }

  /**
   * All or nothing: a bad contract keeps the previous keymap. Strokes already waiting stay while a
   * new contract still starts with them.
   */
  replace(contracts: readonly CompositeKeyContract[]): InteractionResult<boolean> {
    const candidate = new CompositeKeyRouter({
      maxContracts: this.#maxContracts,
      ...(this.#timeoutSource === undefined ? {} : { timeoutMs: this.#timeoutSource }),
      now: this.#now,
      allowOverlapping: this.#allowOverlapping,
    });
    for (const contract of contracts) {
      const registered = candidate.register(contract);
      if (!registered.ok) return registered;
    }
    this.#contracts = candidate.#contracts;
    this.#derived = null;
    if (!this.#awaited()) this.clearPending();
    return success(true);
  }

  /** Whether a contract goes on from the pending strokes. */
  #awaited(): boolean {
    if (this.#pending.length === 0) return false;
    const signature = keySignature(this.#pending);
    if (!signature.ok) return false;
    const prefix = `${signature.value}>`;
    for (const entry of this.#contracts.values()) {
      if (entry.signature.startsWith(prefix)) return true;
    }
    return false;
  }

  resolve(
    sequence: readonly KeyStroke[],
    eligibleCommandIds?: ReadonlySet<string>,
  ): CompositeKeyResolution {
    const signature = keySignature(sequence);
    if (!signature.ok) return Object.freeze({ status: "none" });
    const eligible = (entry: CompositeKeyEntry): boolean =>
      eligibleCommandIds === undefined || eligibleCommandIds.has(entry.contract.commandId);
    const prefixSignature = `${signature.value}>`;
    let exact: CompositeKeyEntry | undefined;
    let prefix: CompositeKeyEntry | undefined;
    for (const entry of this.#contracts.values()) {
      if (!eligible(entry)) continue;
      if (entry.signature === signature.value) {
        if (exact === undefined || compareOrdinal(entry.contract.id, exact.contract.id) < 0) {
          exact = entry;
        }
        continue;
      }
      if (
        entry.signature.startsWith(prefixSignature) &&
        (prefix === undefined || compareOrdinal(entry.contract.id, prefix.contract.id) < 0)
      ) {
        prefix = entry;
      }
    }
    if (exact !== undefined) {
      return Object.freeze({
        status: "match",
        contractId: exact.contract.id,
        commandId: exact.contract.commandId,
      });
    }
    return prefix === undefined
      ? Object.freeze({ status: "none" })
      : Object.freeze({ status: "prefix", contractId: prefix.contract.id });
  }

  /** A mismatch drops the pending prefix and retries the stroke as a new sequence. */
  advance(stroke: KeyStroke, eligibleCommandIds?: ReadonlySet<string>): CompositeKeyProgress {
    const checked = normalizeKeyStroke(stroke);
    if (!checked.ok) {
      this.clearPending();
      return Object.freeze({
        resolution: Object.freeze({ status: "none" }),
        sequence: Object.freeze([]),
      });
    }
    const now = this.readNow();
    this.expirePending(now);
    if (checked.value.key === "escape" && (checked.value.modifiers?.length ?? 0) === 0) {
      this.clearPending();
      return Object.freeze({
        resolution: Object.freeze({ status: "none" }),
        sequence: Object.freeze([checked.value]),
      });
    }
    const candidate = Object.freeze([...this.#pending, checked.value]);
    const resolution = this.resolve(candidate, eligibleCommandIds);
    if (resolution.status === "prefix") {
      this.setPending(candidate, now);
      return Object.freeze({ resolution, sequence: candidate });
    }
    if (resolution.status === "match") {
      this.clearPending();
      return Object.freeze({ resolution, sequence: candidate });
    }
    const single = Object.freeze([checked.value]);
    const retry = this.resolve(single, eligibleCommandIds);
    if (retry.status === "prefix") {
      this.setPending(single, now);
    } else this.clearPending();
    return Object.freeze({ resolution: retry, sequence: single });
  }

  get pending(): readonly KeyStroke[] {
    this.expirePending(this.readNow());
    return Object.freeze([...this.#pending]);
  }

  diagnostics(): CompositeKeyDiagnostics {
    this.expirePending(this.readNow());
    const derived = this.derived();
    return Object.freeze({
      contractCount: this.#contracts.size,
      pending: Object.freeze([...this.#pending]),
      pendingSince: this.#pendingSince,
      pendingDeadline: this.#pendingDeadline,
      timeoutMs: this.timeoutMs(),
      allowOverlapping: this.#allowOverlapping,
      get conflicts(): readonly CompositeKeyConflictDiagnostic[] {
        return derivedConflicts(derived);
      },
    });
  }

  inspect(): CompositeKeyInspection {
    this.expirePending(this.readNow());
    const derived = this.derived();
    return Object.freeze({
      contractCount: this.#contracts.size,
      pending: Object.freeze([...this.#pending]),
      pendingSince: this.#pendingSince,
      pendingDeadline: this.#pendingDeadline,
      timeoutMs: this.timeoutMs(),
      allowOverlapping: this.#allowOverlapping,
      get conflicts(): readonly CompositeKeyConflictDiagnostic[] {
        return derivedConflicts(derived);
      },
      get contracts(): readonly CompositeKeyContractInspection[] {
        return derivedInspection(derived);
      },
      pendingDisplay: this.#pending.length === 0 ? null : displayKeySequence(this.#pending),
    });
  }

  contracts(): readonly CompositeKeyContract[] {
    return Object.freeze(sortedEntries(this.#contracts).map(cloneContract));
  }

  /** Reports exact and prefix overlaps, including ones `allowOverlapping` permits. */
  conflicts(): readonly CompositeKeyConflictDiagnostic[] {
    return derivedConflicts(this.derived());
  }

  clearPending(): void {
    this.#pending = Object.freeze([]);
    this.#pendingSince = null;
    this.#pendingDeadline = null;
  }

  clear(): void {
    this.#contracts = new Map();
    this.#derived = null;
    this.clearPending();
  }

  private derived(): CompositeKeyDerived {
    return (this.#derived ??= { entries: this.#contracts, conflicts: null, inspected: null });
  }

  private readNow(): number {
    const value = this.#now();
    if (!Number.isFinite(value)) return this.#lastNow;
    const normalized = Math.max(0, value);
    if (normalized > this.#lastNow) this.#lastNow = normalized;
    return this.#lastNow;
  }

  private expirePending(now: number): void {
    if (this.#pendingDeadline !== null && now >= this.#pendingDeadline) {
      this.clearPending();
    }
  }

  private setPending(sequence: readonly KeyStroke[], now: number): void {
    this.#pending = sequence;
    this.#pendingSince = now;
    const timeoutMs = this.timeoutMs();
    if (timeoutMs === 0) {
      this.#pendingDeadline = null;
      return;
    }
    const deadline = now + timeoutMs;
    this.#pendingDeadline = Number.isFinite(deadline) ? deadline : Number.MAX_VALUE;
  }

  private timeoutMs(): number {
    const source = this.#timeoutSource;
    const value = typeof source === "function" ? source() : source;
    return value === undefined || !Number.isFinite(value)
      ? DEFAULT_COMPOSITE_TIMEOUT_MS
      : Math.min(MAX_COMPOSITE_TIMEOUT_MS, Math.max(0, value));
  }
}

function sortedEntries(entries: ReadonlyMap<string, CompositeKeyEntry>): CompositeKeyEntry[] {
  return [...entries.values()].toSorted((left, right) =>
    compareOrdinal(left.contract.id, right.contract.id),
  );
}

function cloneContract(entry: CompositeKeyEntry): CompositeKeyContract {
  return Object.freeze({
    ...entry.contract,
    sequence: Object.freeze(entry.contract.sequence.map(cloneKeyStroke)),
  });
}

function derivedInspection(
  derived: CompositeKeyDerived,
): readonly CompositeKeyContractInspection[] {
  return (derived.inspected ??= Object.freeze(
    sortedEntries(derived.entries).map((entry) =>
      Object.freeze({
        ...cloneContract(entry),
        signature: entry.signature,
        display: displayKeySequence(entry.contract.sequence),
      }),
    ),
  ));
}

function derivedConflicts(derived: CompositeKeyDerived): readonly CompositeKeyConflictDiagnostic[] {
  if (derived.conflicts !== null) return derived.conflicts;
  const entries = sortedEntries(derived.entries);
  const conflicts: CompositeKeyConflictDiagnostic[] = [];
  for (let leftIndex = 0; leftIndex < entries.length; leftIndex += 1) {
    const left = entries[leftIndex];
    if (left === undefined) continue;
    for (let rightIndex = leftIndex + 1; rightIndex < entries.length; rightIndex += 1) {
      const right = entries[rightIndex];
      if (right === undefined) continue;
      if (left.signature === right.signature) {
        conflicts.push(
          Object.freeze({
            kind: "exact",
            signature: left.signature,
            conflictingSignature: right.signature,
            contractId: left.contract.id,
            conflictingContractId: right.contract.id,
            commandId: left.contract.commandId,
            conflictingCommandId: right.contract.commandId,
          }),
        );
        continue;
      }
      const shorter = shorterPrefix(left.signature, right.signature);
      if (shorter === null) continue;
      const shortEntry = shorter === left.signature ? left : right;
      const longEntry = shorter === left.signature ? right : left;
      conflicts.push(
        Object.freeze({
          kind: "prefix",
          signature: shortEntry.signature,
          conflictingSignature: longEntry.signature,
          contractId: shortEntry.contract.id,
          conflictingContractId: longEntry.contract.id,
          commandId: shortEntry.contract.commandId,
          conflictingCommandId: longEntry.contract.commandId,
        }),
      );
    }
  }
  conflicts.sort(
    (left, right) =>
      compareOrdinal(left.signature, right.signature) ||
      conflictKindRank(left.kind) - conflictKindRank(right.kind) ||
      compareOrdinal(left.conflictingSignature, right.conflictingSignature) ||
      compareOrdinal(left.contractId, right.contractId) ||
      compareOrdinal(left.conflictingContractId, right.conflictingContractId),
  );
  return (derived.conflicts = Object.freeze(conflicts));
}

function cloneKeyStroke(stroke: KeyStroke): KeyStroke {
  return Object.freeze({
    key: stroke.key,
    modifiers: Object.freeze([...(stroke.modifiers ?? [])]),
  });
}

function conflictKindRank(kind: CompositeKeyConflictDiagnostic["kind"]): number {
  return kind === "exact" ? 0 : 1;
}
