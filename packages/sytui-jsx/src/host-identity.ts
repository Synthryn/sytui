import {
  SLICE_PROTOCOL_REVISION,
  type SliceHandle,
  type SlicePropertyValue,
  type SliceMutation,
  type SliceMutationBatch,
} from "./mutation-slice.ts";
import { encodeSliceMutationCommit } from "./host-identity-commit.ts";
import { componentIdentityFor, type UIComponentIdentity } from "./elements.ts";
import {
  retryPendingElementUnmounts,
  unmountRecords,
  unmountReplacedElements,
  type ElementUnmountQueue,
} from "./element-lifecycle.ts";
import { childIdentityFor } from "./child-identity.ts";
import { classNameSource, submittedClassName } from "./class-names.ts";
import { hostPropertiesFor } from "./host-values.ts";
import { boundedMutationOperations } from "./mutation-batching.ts";
import { emitCreatesAndUpdates, emitOrder, emitRemovals } from "./host-identity-mutations.ts";
import { StyleRetention, type StyleRetentionOptions } from "./style-retention.ts";
import {
  nativeMotionIntents,
  type MutationTransactionAllocator,
  type NativeMotionIntent,
} from "./native-motion-intent.ts";
import {
  resolveLifecycleMotion,
  retainLifecycleTombstones,
  callbackWasRemoved,
  maxBigInt,
  sameHandle,
  sameHostKind,
  textValue,
} from "./host-lifecycle-motion.ts";
import type { MotionCompilation } from "@sytui/core";
import type { UIElement, UIElementKind } from "./types.ts";
export interface HostRecord {
  readonly handle: SliceHandle;
  readonly kind: UIElementKind;
  readonly component: UIComponentIdentity | null;
  readonly element: UIElement;
  readonly identity: string;
  readonly parentIdentity: string | null;
  readonly childIdentities: readonly string[];
  readonly text: string | null;
  readonly callbackToken: bigint | null;
  readonly nativeReplacement: boolean;
  readonly properties: ReadonlyMap<string, SlicePropertyValue>;
  readonly styles: ReadonlyMap<string, SlicePropertyValue>;
  readonly motion: MotionCompilation | null;
  readonly lifecycleMotion: ResolvedLifecycleMotion | null;
  readonly tombstone: boolean;
  readonly tombstoneOwner: string | null;
  readonly className: string | null;
  readonly styleKey: string;
}

interface AllocationState {
  nextNode: bigint;
  nextGeneration: bigint;
  nextTransaction: bigint;
}
export interface HostIdentityResult {
  readonly batch: SliceMutationBatch;
  readonly encoded: Uint8Array;
  readonly handles: ReadonlyMap<string, SliceHandle>;
  readonly motionIntents: readonly NativeMotionIntent[];
}

export interface LifecycleMotionSettlement {
  readonly identity: string;
  readonly handle: SliceHandle;
}

export interface ResolvedLifecycleMotionPhase {
  readonly styles: ReadonlyMap<string, SlicePropertyValue>;
}

export interface ResolvedLifecycleMotion {
  readonly enter: ResolvedLifecycleMotionPhase | null;
  readonly exit: ResolvedLifecycleMotionPhase | null;
}

export interface HostIdentityOptions extends StyleRetentionOptions {
  /** Use Rust's complete class-list runtime instead of the compatibility resolver. */
  readonly styleRuntime?: "rust" | "typescript";
  readonly session?: bigint;
  /** Maximum number of fresh element drafts inspected by one reconciliation. */
  readonly maxDraftLookups?: number;
  /** Optional lifecycle observer invoked only after a batch encodes successfully. */
  readonly lifecycle?: HostIdentityLifecycle;
  /** Host-owned allocator shared with native motion frame commits. */
  readonly transactionAllocator?: MutationTransactionAllocator;
}

export type HostIdentityLifecyclePhase = "mount" | "update" | "unmount" | "replace";

export interface HostIdentityLifecycleEvent {
  readonly phase: HostIdentityLifecyclePhase;
  readonly identity: string;
  readonly element: UIElement;
  readonly handle: SliceHandle;
  readonly previousHandle: SliceHandle | null;
  readonly component: UIComponentIdentity;
}

export interface HostIdentityErrorEvent {
  readonly phase: "error";
  readonly error: unknown;
  readonly identity: string | null;
  readonly element: UIElement | null;
}

export interface HostIdentityLifecycle {
  readonly onMount?: (event: HostIdentityLifecycleEvent) => void;
  readonly onUpdate?: (event: HostIdentityLifecycleEvent) => void;
  readonly onUnmount?: (event: HostIdentityLifecycleEvent) => void;
  readonly onReplace?: (event: HostIdentityLifecycleEvent) => void;
  readonly onError?: (event: HostIdentityErrorEvent) => void;
}

export interface HostIdentityStats {
  readonly reconciliations: number;
  readonly visitedElements: number;
  readonly reusedElements: number;
  readonly reusedSubtrees: number;
  readonly draftLookups: number;
  readonly createdNodes: number;
  readonly updatedNodes: number;
  readonly removedNodes: number;
}

export type HostIdentityErrorCode =
  | "duplicate-key"
  | "host-identity-disposed"
  | "host-identity-invalid";

export class HostIdentityError extends Error {
  readonly code: HostIdentityErrorCode;

  constructor(code: HostIdentityErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "HostIdentityError";
    this.code = code;
  }
}

const ROOT_IDENTITY = "root";
const MAX_U64 = (1n << 64n) - 1n;
const MAX_DRAFT_LOOKUPS = 65_536;

/**
 * Maps TypeScript element identity to opaque host handles and emits one
 * logical commit per render, split to wire limits. Component functions and keys are
 * retained only in this table; neither is part of the host protocol.
 */
export class HostIdentityReconciler {
  readonly #session: bigint;
  readonly #maxDraftLookups: number;
  readonly #lifecycle: HostIdentityLifecycle | undefined;
  readonly #transactionAllocator: MutationTransactionAllocator | undefined;
  #nextNode = 1n;
  #nextGeneration = 1n;
  #nextTransaction = 1n;
  #records = new Map<string, HostRecord>();
  readonly #styleRetention: StyleRetention;
  readonly #styleRuntime: "rust" | "typescript";
  #disposed = false;
  #disposalResult: HostIdentityResult | null = null;
  #lifecyclePublishing = false;
  readonly #pendingUnmounts: ElementUnmountQueue = new Map();
  readonly #releasedTombstones = new Set<string>();
  #stats: HostIdentityStats = emptyStats();

  constructor(options: HostIdentityOptions = {}) {
    this.#session = options.session ?? 1n;
    this.#lifecycle = options.lifecycle;
    this.#transactionAllocator = options.transactionAllocator;
    this.#styleRuntime =
      options.styleRuntime === "rust" &&
      options.theme === undefined &&
      options.styleEnvironment === undefined &&
      options.motionAuthoring === undefined
        ? "rust"
        : "typescript";
    this.#maxDraftLookups = options.maxDraftLookups ?? MAX_DRAFT_LOOKUPS;
    if (
      !Number.isSafeInteger(this.#maxDraftLookups) ||
      this.#maxDraftLookups < 1 ||
      this.#maxDraftLookups > MAX_DRAFT_LOOKUPS
    ) {
      throw new HostIdentityError(
        "host-identity-invalid",
        `max draft lookups must be an integer between 1 and ${MAX_DRAFT_LOOKUPS}`,
      );
    }
    if (this.#session <= 0n || this.#session > MAX_U64) {
      throw new HostIdentityError(
        "host-identity-invalid",
        "host identity session must be an unsigned non-zero 64-bit value",
      );
    }
    this.#styleRetention = new StyleRetention(options);
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /** Number of bounded resolved styles retained for subsequent commits. */
  get styleCacheSize(): number {
    return this.#styleRetention.size;
  }

  /** Drop resolved style state without changing the retained host tree. */
  clearStyleCache(): void {
    this.#styleRetention.clear();
  }

  get stats(): HostIdentityStats {
    return this.#stats;
  }

  reconcile(
    root: UIElement,
    callbackTokens: ReadonlyMap<string, bigint> = new Map(),
  ): HostIdentityResult {
    assertHostIdentityActive(this.#disposed);
    this.#assertLifecycleMutationAllowed("reconcile");
    assertHostIdentityActive(this.#disposed);
    if (typeof callbackTokens.get !== "function") {
      throw new HostIdentityError("host-identity-invalid", "callback tokens must be map-like");
    }

    const allocation: AllocationState = {
      nextNode: this.#nextNode,
      nextGeneration: this.#nextGeneration,
      nextTransaction: this.#nextTransaction,
    };
    const stats = createStats(this.#stats.reconciliations + 1);
    const previousRecords = this.#records;
    const nextRecords = new Map<string, HostRecord>();
    try {
      this.#validateElement(root);
      this.#visit(root, ROOT_IDENTITY, null, true, nextRecords, callbackTokens, allocation, stats);
      retainLifecycleTombstones(
        previousRecords,
        nextRecords,
        this.#transactionAllocator,
        this.#releasedTombstones,
        this.#styleRetention.reducedMotion,
      );

      const operations: SliceMutation[] = [];
      emitRemovals(this.#records, nextRecords, operations, stats);
      emitCreatesAndUpdates(
        this.#records,
        nextRecords,
        this.#styleRuntime,
        operations,
        stats,
        (record) => this.#parentHandle(record, nextRecords),
      );
      emitOrder(this.#records, nextRecords, operations);
      operations.push({ kind: "commit", transaction: this.#allocateTransaction(allocation) });
      const result = this.#finish(
        nextRecords,
        operations,
        allocation,
        this.#transactionAllocator === undefined
          ? Object.freeze([])
          : nativeMotionIntents(previousRecords, nextRecords),
      );
      this.#records = nextRecords;
      this.#nextNode = allocation.nextNode;
      this.#nextGeneration = allocation.nextGeneration;
      this.#nextTransaction = allocation.nextTransaction;
      this.#stats = freezeStats(stats);
      this.#releasedTombstones.clear();
      this.#publishLifecycle(previousRecords, nextRecords);
      return result;
    } catch (cause: unknown) {
      this.#reportError(cause, root);
      throw cause;
    }
  }

  /**
   * Deletes the current native tree exactly once. A repeated call returns the
   * same batch so callers can safely retry submission without reallocating IDs.
   */
  dispose(): HostIdentityResult {
    if (this.#disposalResult !== null && !this.#lifecyclePublishing)
      this.#assertLifecycleMutationAllowed("dispose");
    if (this.#disposalResult !== null) return this.#disposalResult;
    this.#assertLifecycleMutationAllowed("dispose");
    const allocation: AllocationState = {
      nextNode: this.#nextNode,
      nextGeneration: this.#nextGeneration,
      nextTransaction: this.#nextTransaction,
    };
    const operations: SliceMutation[] = [];
    const previousRecords = this.#records;
    const root = previousRecords.get(ROOT_IDENTITY);
    if (root !== undefined) operations.push({ kind: "delete", handle: root.handle });
    operations.push({ kind: "commit", transaction: this.#allocateTransaction(allocation) });
    const result = this.#finish(
      new Map(),
      operations,
      allocation,
      this.#transactionAllocator === undefined
        ? Object.freeze([])
        : nativeMotionIntents(previousRecords, new Map()),
    );
    this.#disposed = true;
    this.#disposalResult = result;
    this.#records = new Map();
    this.#releasedTombstones.clear();
    this.#nextNode = allocation.nextNode;
    this.#nextGeneration = allocation.nextGeneration;
    this.#nextTransaction = allocation.nextTransaction;
    this.#publishDisposalLifecycle(previousRecords);
    return result;
  }

  snapshot(): ReadonlyMap<string, SliceHandle> {
    return new Map(
      [...this.#records]
        .filter(([, record]) => !record.tombstone)
        .map(([identity, record]) => [identity, record.handle]),
    );
  }

  handleFor(identity: string): SliceHandle | null {
    const record = this.#records.get(identity);
    return record === undefined || record.tombstone ? null : record.handle;
  }

  /** Return the retained native motion artifact for one host identity. */
  motionFor(identity: string): MotionCompilation | null {
    const record = this.#records.get(identity);
    return record === undefined || record.tombstone ? null : record.motion;
  }

  /** Mark a completed native exit so the next reconciliation can delete it. */
  settleLifecycleMotion(settlement: LifecycleMotionSettlement): boolean {
    assertHostIdentityActive(this.#disposed);
    const record = this.#records.get(settlement.identity);
    if (
      record === undefined ||
      !record.tombstone ||
      record.tombstoneOwner !== settlement.identity ||
      this.#releasedTombstones.has(settlement.identity) ||
      !sameHandle(record.handle, settlement.handle)
    ) {
      return false;
    }
    this.#releasedTombstones.add(settlement.identity);
    return true;
  }

  #visit(
    element: UIElement,
    identity: string,
    parentIdentity: string | null,
    parentSurvives: boolean,
    nextRecords: Map<string, HostRecord>,
    callbackTokens: ReadonlyMap<string, bigint>,
    allocation: AllocationState,
    stats: MutableHostIdentityStats,
  ): HostRecord {
    this.#validateElement(element);
    const previous = this.#records.get(identity);
    const component = componentIdentityFor(element);
    const styleKey = this.#styleRetention.resolutionKey(element);
    const className = classNameSource(element.props.className);
    const nativeClassName = submittedClassName(this.#styleRuntime, className, element.props.style);
    const includeClassNameInRetention = this.#styleRuntime !== "rust" || nativeClassName === null;
    const callbackToken = callbackTokens.get(identity) ?? null;
    this.#assertDraftLookup(stats);
    if (
      parentSurvives &&
      previous !== undefined &&
      !previous.tombstone &&
      Object.isFrozen(element) &&
      previous.element === element &&
      sameHostKind(previous, element.kind, component) &&
      previous.styleKey === styleKey &&
      this.#styleRetention.hasCachedResolution(element, includeClassNameInRetention) &&
      !this.#hasCallbackRemoval(previous, callbackTokens, callbackToken)
    ) {
      stats.reusedElements += 1;
      stats.reusedSubtrees += 1;
      this.#copySubtree(previous, nextRecords, callbackTokens);
      return nextRecords.get(identity) ?? previous;
    }
    stats.visitedElements += 1;
    const properties = hostPropertiesFor(element);
    const { styles, motion } = this.#resolveStyle(element, includeClassNameInRetention);
    const lifecycleMotion = this.#resolveLifecycleMotion(element);
    const preservesChildren =
      parentSurvives && previous !== undefined && sameHostKind(previous, element.kind, component);
    const nativeReplacement = preservesChildren && callbackWasRemoved(previous, callbackToken);
    const survives = preservesChildren && !nativeReplacement;
    const record = survives
      ? {
          ...previous,
          component,
          element,
          parentIdentity,
          childIdentities: Object.freeze([]),
          text: textValue(element),
          callbackToken,
          nativeReplacement: false,
          properties,
          styles,
          motion,
          lifecycleMotion,
          tombstone: false,
          tombstoneOwner: null,
          className: nativeClassName,
          styleKey,
        }
      : this.#newRecord(
          identity,
          element.kind,
          component,
          element,
          parentIdentity,
          previous?.handle.generation ?? null,
          callbackToken,
          nativeReplacement,
          textValue(element),
          properties,
          styles,
          motion,
          lifecycleMotion,
          nativeClassName,
          styleKey,
          allocation,
        );
    nextRecords.set(identity, record);
    const keys = new Set<string>();
    const childIdentities: string[] = [];
    for (const [index, child] of element.children.entries()) {
      this.#validateElement(child);
      if (child.key !== null) {
        if (keys.has(child.key)) {
          throw new HostIdentityError(
            "duplicate-key",
            `sibling key ${JSON.stringify(child.key)} occurs more than once under ${identity}`,
          );
        }
        keys.add(child.key);
      }
      const childIdentity = childIdentityFor(identity, child, index);
      if (nextRecords.has(childIdentity)) {
        throw new HostIdentityError(
          "host-identity-invalid",
          `sibling identity ${JSON.stringify(childIdentity)} is ambiguous`,
        );
      }
      childIdentities.push(childIdentity);
      this.#visit(
        child,
        childIdentity,
        identity,
        preservesChildren,
        nextRecords,
        callbackTokens,
        allocation,
        stats,
      );
    }
    const finalized = Object.freeze({
      ...record,
      childIdentities: Object.freeze(childIdentities),
    });
    nextRecords.set(identity, finalized);
    return finalized;
  }

  #resolveStyle(
    element: UIElement,
    includeClassName: boolean,
  ): {
    readonly styles: ReadonlyMap<string, SlicePropertyValue>;
    readonly motion: MotionCompilation | null;
  } {
    try {
      return {
        styles: this.#styleRetention.resolveForHost(element, undefined, includeClassName),
        motion: this.#styleRetention.resolveMotion(element, undefined, includeClassName),
      };
    } catch (cause: unknown) {
      throw new HostIdentityError(
        "host-identity-invalid",
        cause instanceof Error ? cause.message : "style authoring could not be resolved",
      );
    }
  }

  #resolveLifecycleMotion(element: UIElement): ResolvedLifecycleMotion | null {
    try {
      return resolveLifecycleMotion(element, this.#styleRetention);
    } catch (cause: unknown) {
      throw new HostIdentityError(
        "host-identity-invalid",
        cause instanceof Error ? cause.message : "lifecycle motion authoring could not be resolved",
      );
    }
  }

  #newRecord(
    identity: string,
    kind: UIElementKind,
    component: UIComponentIdentity | null,
    element: UIElement,
    parentIdentity: string | null,
    previousGeneration: bigint | null,
    callbackToken: bigint | null,
    nativeReplacement: boolean,
    text: string | null,
    properties: ReadonlyMap<string, SlicePropertyValue>,
    styles: ReadonlyMap<string, SlicePropertyValue>,
    motion: MotionCompilation | null,
    lifecycleMotion: ResolvedLifecycleMotion | null,
    className: string | null,
    styleKey: string,
    allocation: AllocationState,
  ): HostRecord {
    const minimumGeneration = previousGeneration === null ? 1n : previousGeneration + 1n;
    const generation = maxBigInt(allocation.nextGeneration, minimumGeneration);
    const node = allocation.nextNode;
    if (node > MAX_U64 || generation > MAX_U64) {
      throw new HostIdentityError(
        "host-identity-invalid",
        "host handle allocation exceeded 64 bits",
      );
    }
    allocation.nextNode = node + 1n;
    allocation.nextGeneration = generation + 1n;
    const handle: SliceHandle = Object.freeze({
      session: this.#session,
      node,
      generation,
    });
    return {
      handle,
      kind,
      component,
      element,
      identity,
      parentIdentity,
      childIdentities: Object.freeze([]),
      text,
      callbackToken,
      nativeReplacement,
      properties,
      styles,
      motion,
      lifecycleMotion,
      tombstone: false,
      tombstoneOwner: null,
      className,
      styleKey,
    };
  }

  #copySubtree(
    previous: HostRecord,
    nextRecords: Map<string, HostRecord>,
    callbackTokens: ReadonlyMap<string, bigint>,
  ): void {
    const callbackToken = callbackTokens.get(previous.identity) ?? null;
    const record =
      callbackToken === previous.callbackToken
        ? Object.freeze({ ...previous, nativeReplacement: false })
        : Object.freeze({ ...previous, callbackToken, nativeReplacement: false });
    nextRecords.set(record.identity, record);
    for (const childIdentity of record.childIdentities) {
      const child = this.#records.get(childIdentity);
      if (child === undefined) {
        throw new HostIdentityError(
          "host-identity-invalid",
          `retained child ${JSON.stringify(childIdentity)} is missing from the identity table`,
        );
      }
      this.#copySubtree(child, nextRecords, callbackTokens);
    }
  }

  #assertDraftLookup(stats: MutableHostIdentityStats): void {
    stats.draftLookups += 1;
    if (stats.draftLookups > this.#maxDraftLookups) {
      throw new HostIdentityError(
        "host-identity-invalid",
        `reconciliation draft lookup limit ${this.#maxDraftLookups} was exceeded: count ${stats.draftLookups}`,
      );
    }
  }

  #hasCallbackRemoval(
    previous: HostRecord,
    callbackTokens: ReadonlyMap<string, bigint>,
    callbackToken: bigint | null = callbackTokens.get(previous.identity) ?? null,
  ): boolean {
    if (callbackWasRemoved(previous, callbackToken)) return true;
    for (const childIdentity of previous.childIdentities) {
      const child = this.#records.get(childIdentity);
      if (child === undefined) {
        throw new HostIdentityError(
          "host-identity-invalid",
          `retained child ${JSON.stringify(childIdentity)} is missing from the identity table`,
        );
      }
      if (this.#hasCallbackRemoval(child, callbackTokens)) return true;
    }
    return false;
  }

  #publishLifecycle(
    previousRecords: ReadonlyMap<string, HostRecord>,
    nextRecords: ReadonlyMap<string, HostRecord>,
  ): void {
    const lifecycle = this.#lifecycle;
    this.#lifecyclePublishing = true;
    try {
      unmountReplacedElements(
        previousRecords,
        nextRecords,
        this.#pendingUnmounts,
        (identity, previous) => {
          if (lifecycle === undefined || previous.component === null) return;
          this.#invokeLifecycle(lifecycle.onUnmount, lifecycleEvent("unmount", previous, null));
        },
        (identity, previous, cause) => this.#reportError(cause, previous.element, identity),
        (_identity, _previous, next) => !next.nativeReplacement,
      );
      if (lifecycle === undefined) return;
      for (const [identity, next] of nextRecords) {
        if (next.component === null) continue;
        const previous = previousRecords.get(identity);
        if (
          previous === undefined ||
          (previous.handle !== next.handle && !next.nativeReplacement)
        ) {
          this.#invokeLifecycle(
            lifecycle.onMount,
            lifecycleEvent("mount", next, previous?.handle ?? null),
          );
          if (previous !== undefined) {
            this.#invokeLifecycle(
              lifecycle.onReplace,
              lifecycleEvent("replace", next, previous.handle),
            );
          }
        } else if (previous.element !== next.element) {
          this.#invokeLifecycle(
            lifecycle.onUpdate,
            lifecycleEvent("update", next, previous.handle),
          );
        }
      }
    } finally {
      this.#lifecyclePublishing = false;
    }
  }

  #publishDisposalLifecycle(previousRecords: ReadonlyMap<string, HostRecord>): void {
    const lifecycle = this.#lifecycle;
    const onError = (previous: HostRecord, cause: unknown): void =>
      this.#reportError(cause, previous.element, previous.identity);
    if (lifecycle?.onUnmount === undefined) {
      unmountRecords(previousRecords.values(), this.#pendingUnmounts, undefined, onError);
      return;
    }

    this.#lifecyclePublishing = true;
    try {
      unmountRecords(
        previousRecords.values(),
        this.#pendingUnmounts,
        (previous) => {
          if (previous.component !== null)
            this.#invokeLifecycle(lifecycle.onUnmount, lifecycleEvent("unmount", previous, null));
        },
        onError,
      );
    } finally {
      this.#lifecyclePublishing = false;
    }
  }

  #invokeLifecycle(
    callback: ((event: HostIdentityLifecycleEvent) => void) | undefined,
    event: HostIdentityLifecycleEvent,
  ): void {
    if (callback === undefined) return;
    try {
      callback(event);
    } catch (cause: unknown) {
      this.#reportError(cause, event.element, event.identity);
    }
  }

  #assertLifecycleMutationAllowed(operation: "reconcile" | "dispose"): void {
    if (this.#lifecyclePublishing)
      throw new HostIdentityError(
        "host-identity-invalid",
        `${operation} cannot run while lifecycle callbacks are publishing`,
      );
    this.#lifecyclePublishing = true;
    try {
      retryPendingElementUnmounts(this.#pendingUnmounts);
    } finally {
      this.#lifecyclePublishing = false;
    }
  }

  #reportError(cause: unknown, element: UIElement, identity: string | null = ROOT_IDENTITY): void {
    const onError = this.#lifecycle?.onError;
    if (onError === undefined) return;
    try {
      onError(
        Object.freeze({
          phase: "error" as const,
          error: cause,
          identity,
          element,
        }),
      );
    } catch (observerError: unknown) {
      void observerError;
    }
  }

  #parentHandle(record: HostRecord, nextRecords: ReadonlyMap<string, HostRecord>): SliceHandle {
    if (record.parentIdentity === null) {
      throw new HostIdentityError("host-identity-invalid", "a non-root host record has no parent");
    }
    const parent = nextRecords.get(record.parentIdentity);
    if (parent === undefined) {
      throw new HostIdentityError("host-identity-invalid", "a host record parent is missing");
    }
    return parent.handle;
  }

  #validateElement(element: UIElement): void {
    if (element === null || typeof element !== "object") {
      throw new HostIdentityError(
        "host-identity-invalid",
        "reconciliation requires a UIElement root",
      );
    }
    if (element.kind === "text" && element.children.length > 0)
      throw new HostIdentityError("host-identity-invalid", "text elements cannot contain children");
  }

  #finish(
    records: ReadonlyMap<string, HostRecord>,
    operations: readonly SliceMutation[],
    allocation: AllocationState,
    motionIntents: readonly NativeMotionIntent[],
  ): HostIdentityResult {
    const batch: SliceMutationBatch = Object.freeze({
      revision: SLICE_PROTOCOL_REVISION,
      operations: Object.freeze([...boundedMutationOperations(operations)]),
    });
    const encoded = encodeSliceMutationCommit(batch);
    if (this.#transactionAllocator === undefined) allocation.nextTransaction += 1n;
    return Object.freeze({
      batch,
      encoded,
      handles: new Map(
        [...records]
          .filter(([, record]) => !record.tombstone)
          .map(([identity, record]) => [identity, record.handle]),
      ),
      motionIntents,
    });
  }

  #allocateTransaction(allocation: AllocationState): bigint {
    const transaction = this.#transactionAllocator?.allocate() ?? allocation.nextTransaction;
    if (transaction <= 0n || transaction > MAX_U64) {
      throw new HostIdentityError(
        "host-identity-invalid",
        "host transaction allocation must be an unsigned non-zero 64-bit value",
      );
    }
    return transaction;
  }
}

function assertHostIdentityActive(disposed: boolean): void {
  if (!disposed) return;
  throw new HostIdentityError(
    "host-identity-disposed",
    "cannot reconcile a disposed host identity table",
  );
}

export interface MutableHostIdentityStats {
  reconciliations: number;
  visitedElements: number;
  reusedElements: number;
  reusedSubtrees: number;
  draftLookups: number;
  createdNodes: number;
  updatedNodes: number;
  removedNodes: number;
}

function emptyStats(): HostIdentityStats {
  return Object.freeze({
    reconciliations: 0,
    visitedElements: 0,
    reusedElements: 0,
    reusedSubtrees: 0,
    draftLookups: 0,
    createdNodes: 0,
    updatedNodes: 0,
    removedNodes: 0,
  });
}

function createStats(reconciliations: number): MutableHostIdentityStats {
  return {
    reconciliations,
    visitedElements: 0,
    reusedElements: 0,
    reusedSubtrees: 0,
    draftLookups: 0,
    createdNodes: 0,
    updatedNodes: 0,
    removedNodes: 0,
  };
}

function freezeStats(stats: MutableHostIdentityStats): HostIdentityStats {
  return Object.freeze({ ...stats });
}

function lifecycleEvent(
  phase: HostIdentityLifecyclePhase,
  record: HostRecord,
  previousHandle: SliceHandle | null,
): HostIdentityLifecycleEvent {
  if (record.component === null) {
    throw new HostIdentityError(
      "host-identity-invalid",
      `lifecycle event ${phase} requires a component boundary`,
    );
  }
  return Object.freeze({
    phase,
    identity: record.identity,
    element: record.element,
    handle: record.handle,
    previousHandle,
    component: record.component,
  });
}
