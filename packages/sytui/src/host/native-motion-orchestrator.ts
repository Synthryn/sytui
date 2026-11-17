import { startTimer } from "../runtime/timers.ts";
import {
  SLICE_PROTOCOL_REVISION,
  type MutationTransactionAllocator,
  type NativeMotionIntent,
  type SliceHandle,
} from "../jsx/index.ts";

import type {
  NativeCommitAcknowledgement,
  NativeCommitContext,
  NativeCommitSubmission,
  NativeSessionHandle,
} from "./native.ts";
import { isNativeBackpressure, nativeBackpressureWait } from "./native-backpressure.ts";
import { nativeMotionSession, type NativeMotionFrame } from "./native-motion-session.ts";
import { snapshotNativeCommitSubmission } from "./native-recovery-snapshot.ts";
import {
  createNativeMotionFrameTransaction,
  createNativeMotionStartRequest,
  type NativeMotionFrameTransaction,
} from "./native-motion-transaction.ts";
import type {
  NativeMotionSettlement,
  NativeCommitAdmissionKind,
  NativeOrchestratorReconcileReason,
} from "./native-orchestrator-contract.ts";

const DEFAULT_FRAME_DRAIN = 32;
const DEFAULT_WAKE_MS = 16;
const MOTION_BACKPRESSURE_RETRY_MS = 4;
const MOTION_REASON: NativeOrchestratorReconcileReason = Object.freeze({
  kind: "native",
  events: Object.freeze([]),
});

interface MotionOwner {
  readonly identity: string;
  readonly generation: string;
  readonly handle: SliceHandle;
  readonly ownerTransaction: string;
  readonly lifecycle: "enter" | "exit" | null;
}

interface MotionFrameAdmission {
  readonly transaction: string;
  readonly frame: NativeMotionFrameTransaction;
  readonly identity: string;
}

export interface NativeMotionOrchestratorOptions {
  readonly session: NativeSessionHandle;
  readonly allocator: MutationTransactionAllocator;
  readonly maxDrain?: number;
  readonly scheduleWake?: (delayMs: number, task: () => void) => () => void;
  readonly isClosed: () => boolean;
  readonly commit: (submission: NativeCommitSubmission | Uint8Array) => NativeCommitAcknowledgement;
  readonly getCommitContext?: () => NativeCommitContext | undefined;
  readonly recordAdmission: (
    acknowledgement: NativeCommitAcknowledgement,
    reason: NativeOrchestratorReconcileReason,
    submission: NativeCommitSubmission | Uint8Array,
    kind: NativeCommitAdmissionKind,
  ) => void;
  readonly assertCapacity: () => void;
  readonly onError: (error: unknown) => void;
  readonly onFatal: (error: unknown) => void;
  readonly onSettled?: (settlement: NativeMotionSettlement) => void;
}

/** Owns native motion timelines and their frame transaction gates. */
export class NativeMotionOrchestrator {
  readonly #adapter: ReturnType<typeof nativeMotionSession>;
  readonly #allocator: MutationTransactionAllocator;
  readonly #maxDrain: number;
  readonly #scheduleWake: NonNullable<NativeMotionOrchestratorOptions["scheduleWake"]>;
  readonly #isClosed: () => boolean;
  readonly #commit: NativeMotionOrchestratorOptions["commit"];
  readonly #getCommitContext: NonNullable<NativeMotionOrchestratorOptions["getCommitContext"]>;
  readonly #recordAdmission: NativeMotionOrchestratorOptions["recordAdmission"];
  readonly #assertCapacity: NativeMotionOrchestratorOptions["assertCapacity"];
  readonly #onError: NativeMotionOrchestratorOptions["onError"];
  readonly #onFatal: NativeMotionOrchestratorOptions["onFatal"];
  readonly #onSettled: NativeMotionOrchestratorOptions["onSettled"];
  #wake: (() => void) | null = null;
  readonly #owners = new Map<string, MotionOwner>();
  readonly #frames = new Map<string, MotionFrameAdmission>();
  readonly #ownerTransactions = new Map<string, Set<string>>();
  readonly #retries = new Set<() => void>();

  constructor(options: NativeMotionOrchestratorOptions) {
    this.#adapter = nativeMotionSession(options.session);
    this.#allocator = options.allocator;
    this.#maxDrain = options.maxDrain ?? DEFAULT_FRAME_DRAIN;
    this.#scheduleWake =
      options.scheduleWake ??
      ((delayMs, task) => {
        const timer = startTimer(task, delayMs);
        return () => timer.cancel();
      });
    this.#isClosed = options.isClosed;
    this.#commit = options.commit;
    this.#getCommitContext = options.getCommitContext ?? (() => undefined);
    this.#recordAdmission = options.recordAdmission;
    this.#assertCapacity = options.assertCapacity;
    this.#onError = options.onError;
    this.#onFatal = options.onFatal;
    this.#onSettled = options.onSettled;
  }

  get available(): boolean {
    return this.#adapter !== undefined;
  }

  settleIntents(ownerTransaction: string, intents: readonly NativeMotionIntent[]): void {
    if (intents.length === 0) return;
    if (this.#adapter === undefined) {
      for (const intent of intents) {
        if (intent.kind === "start" && intent.lifecycle === "exit") {
          try {
            this.#onSettled?.({
              identity: intent.identity,
              handle: intent.handle,
              lifecycle: "exit",
            });
          } catch (error: unknown) {
            this.#onError(error);
          }
        }
      }
      return;
    }
    if (this.#isClosed()) {
      this.cancelAll();
      return;
    }
    try {
      for (const intent of intents) {
        if (intent.kind === "cancel") this.#cancelIdentity(intent.identity, intent.handle);
        else this.#start(intent, ownerTransaction);
      }
    } catch (error: unknown) {
      this.cancelForCommit(ownerTransaction);
      this.#onFatal(error);
      throw error;
    }
  }

  cancelForCommit(transaction: string | null): void {
    if (transaction === null) {
      this.cancelAll();
      return;
    }
    const owners = this.#ownerTransactions.get(transaction);
    if (owners !== undefined) {
      const identities = Array.from(owners);
      for (const identity of identities) this.#cancelIdentity(identity);
      this.#ownerTransactions.delete(transaction);
    }
    const frame = this.#frames.get(transaction);
    if (frame !== undefined) {
      this.#frames.delete(transaction);
      this.#cancelFrame(frame);
    }
  }

  settleCommit(transaction: string): void {
    this.#frames.delete(transaction);
    this.#ownerTransactions.delete(transaction);
  }

  cancelAll(): void {
    this.#wake?.();
    this.#wake = null;
    for (const cancel of this.#retries) cancel();
    this.#retries.clear();
    for (const [transaction, frame] of this.#frames) {
      this.#frames.delete(transaction);
      this.#cancelFrame(frame);
    }
    for (const owner of this.#owners.values()) {
      this.#cancelNative(owner.identity, owner.generation);
    }
    this.#owners.clear();
    this.#ownerTransactions.clear();
  }

  #start(
    intent: Extract<NativeMotionIntent, { readonly kind: "start" }>,
    ownerTransaction: string,
  ): void {
    const identity = intent.handle.node.toString(10);
    this.#cancelIdentity(intent.identity);
    const start = this.#adapter?.start(createNativeMotionStartRequest(intent));
    if (start === null || start === undefined) return;
    if (
      start.identity !== identity ||
      start.frame.identity !== identity ||
      start.frame.generation !== start.generation
    ) {
      throw new Error("native motion start returned an invalid owning frame");
    }
    const owner: MotionOwner = Object.freeze({
      identity: start.identity,
      generation: start.generation,
      handle: intent.handle,
      ownerTransaction,
      lifecycle: intent.lifecycle ?? null,
    });
    this.#owners.set(intent.identity, owner);
    let owners = this.#ownerTransactions.get(ownerTransaction);
    if (owners === undefined) {
      owners = new Set<string>();
      this.#ownerTransactions.set(ownerTransaction, owners);
    }
    owners.add(intent.identity);
    this.#submit(start.frame, owner, ownerTransaction);
  }

  #submit(frame: NativeMotionFrame, owner: MotionOwner, _ownerTransaction: string): void {
    if (this.#adapter === undefined) return;
    if (this.#isClosed()) {
      this.#cancelNative(frame.identity, frame.generation);
      return;
    }
    let transaction: NativeMotionFrameTransaction | undefined;
    try {
      transaction = createNativeMotionFrameTransaction({
        allocator: this.#allocator,
        adapter: this.#adapter,
        frame,
        handle: owner.handle,
        revision: SLICE_PROTOCOL_REVISION,
      });
      const admission: MotionFrameAdmission = Object.freeze({
        transaction: transaction.transaction,
        frame: transaction,
        identity: owner.identity,
      });
      this.#frames.set(transaction.transaction, admission);
      this.#assertCapacity();
      const context = this.#getCommitContext();
      const submission =
        context === undefined
          ? transaction.encoded
          : snapshotNativeCommitSubmission({
              bytes: transaction.encoded,
              context: motionCommitContext(context),
            }).submission;
      this.#admitFrame(transaction, submission, owner, nativeBackpressureWait());
    } catch (error: unknown) {
      this.#abandonFrame(transaction, owner);
      throw error;
    }
  }

  #abandonFrame(transaction: NativeMotionFrameTransaction | undefined, owner: MotionOwner): void {
    if (transaction === undefined) {
      this.#cancelNative(owner.identity, owner.generation);
      return;
    }
    this.#frames.delete(transaction.transaction);
    try {
      transaction.cancel();
    } catch (cancelError: unknown) {
      this.#onError(cancelError);
    }
  }

  /**
   * A deferred frame holds a transaction older than any commit admitted meanwhile, and the
   * worker drops an older transaction as stale; reconciliation waits until it is admitted.
   */
  get hasDeferredFrames(): boolean {
    return this.#retries.size > 0;
  }

  /** Commits a motion frame; a full native queue defers it to a later wake instead of failing. */
  #admitFrame(
    transaction: NativeMotionFrameTransaction,
    submission: NativeCommitSubmission | Uint8Array,
    owner: MotionOwner,
    backpressure: ReturnType<typeof nativeBackpressureWait>,
  ): void {
    if (this.#adapter === undefined) return;
    let acknowledgement: NativeCommitAcknowledgement;
    try {
      acknowledgement = this.#commit(submission);
    } catch (error: unknown) {
      if (!isNativeBackpressure(error) || backpressure.expired()) throw error;
      const cancel = this.#scheduleWake(MOTION_BACKPRESSURE_RETRY_MS, () => {
        this.#retries.delete(cancel);
        if (this.#isClosed() || !this.#frames.has(transaction.transaction)) return;
        try {
          this.#admitFrame(transaction, submission, owner, backpressure);
        } catch (retryError: unknown) {
          this.#abandonFrame(transaction, owner);
          this.#onFatal(retryError);
        }
      });
      this.#retries.add(cancel);
      return;
    }
    if (!acknowledgement.accepted || acknowledgement.transaction !== transaction.transaction) {
      transaction.rejected();
      throw new Error("native motion frame admission was rejected");
    }
    this.#recordAdmission(acknowledgement, MOTION_REASON, submission, "motion");
    if (this.#isClosed()) {
      this.#frames.delete(transaction.transaction);
      transaction.cancel();
      return;
    }
    const settled = transaction.accepted();
    if (settled.kind !== "accepted")
      throw new Error("native motion frame did not settle as accepted");
    if (settled.acknowledgement.active) this.#armWake(this.#adapter.nextWakeDelay());
    else {
      this.#removeOwner(owner);
      this.#armWake(this.#adapter.nextWakeDelay());
      if (owner.lifecycle !== null) {
        try {
          this.#onSettled?.({
            identity: owner.identity,
            handle: owner.handle,
            lifecycle: owner.lifecycle,
          });
        } catch (error: unknown) {
          this.#onError(error);
        }
      }
    }
  }

  #poll(): void {
    if (this.#isClosed() || this.#adapter === undefined) return;
    try {
      for (const frame of this.#adapter.poll(this.#maxDrain)) {
        const owner = this.#ownerFor(frame.identity);
        if (owner === null) this.#cancelNative(frame.identity, frame.generation);
        else this.#submit(frame, owner, owner.ownerTransaction);
      }
      this.#armWake(this.#adapter.nextWakeDelay());
    } catch (error: unknown) {
      this.#onFatal(error);
    }
  }

  #armWake(delayMicros: string | null): void {
    this.#wake?.();
    this.#wake = null;
    if (this.#isClosed() || this.#adapter === undefined) return;
    let delay: bigint | null = null;
    try {
      if (delayMicros !== null) {
        if (!/^(?:0|[1-9][0-9]*)$/u.test(delayMicros))
          throw new TypeError("native motion wake delay is not an unsigned decimal");
        delay = BigInt(delayMicros);
      } else if (this.#adapter.nextWake() !== null) {
        delay = BigInt(DEFAULT_WAKE_MS * 1_000);
      }
    } catch (error: unknown) {
      this.#onFatal(error);
      return;
    }
    if (delay === null) return;
    const delayMs = Math.max(1, Math.min(2_147_483_647, Number((delay + 999n) / 1_000n)));
    this.#wake = this.#scheduleWake(delayMs, () => {
      this.#wake = null;
      this.#poll();
    });
  }

  #ownerFor(identity: string): MotionOwner | null {
    for (const owner of this.#owners.values()) if (owner.identity === identity) return owner;
    return null;
  }

  #cancelIdentity(identity: string, expectedHandle?: SliceHandle): void {
    const owner = this.#owners.get(identity);
    if (owner === undefined) return;
    if (expectedHandle !== undefined && !sameHandle(owner.handle, expectedHandle)) return;
    for (const [transaction, frame] of this.#frames) {
      if (frame.identity !== owner.identity) continue;
      this.#frames.delete(transaction);
      this.#cancelFrame(frame);
    }
    if (this.#owners.has(identity)) this.#cancelNative(owner.identity, owner.generation);
    this.#owners.delete(identity);
    const owners = this.#ownerTransactions.get(owner.ownerTransaction);
    owners?.delete(identity);
    if (owners?.size === 0) this.#ownerTransactions.delete(owner.ownerTransaction);
    this.#armWake(this.#adapter?.nextWakeDelay() ?? null);
  }

  #cancelFrame(admission: MotionFrameAdmission): void {
    let cancelled = false;
    try {
      cancelled = admission.frame.cancel().kind === "cancelled";
    } catch (error: unknown) {
      this.#onError(error);
    }
    const owner = this.#ownerFor(admission.identity);
    if (owner === null) return;
    if (!cancelled) this.#cancelNative(owner.identity, owner.generation);
    this.#removeOwner(owner);
  }

  #cancelNative(identity: string, generation: string): void {
    try {
      this.#adapter?.cancel(identity, generation);
    } catch (error: unknown) {
      this.#onError(error);
    }
  }

  #removeOwner(owner: MotionOwner): void {
    for (const [identity, candidate] of this.#owners) {
      if (candidate !== owner) continue;
      this.#owners.delete(identity);
      const owners = this.#ownerTransactions.get(owner.ownerTransaction);
      owners?.delete(identity);
      if (owners?.size === 0) this.#ownerTransactions.delete(owner.ownerTransaction);
      return;
    }
  }
}

function sameHandle(first: SliceHandle, second: SliceHandle): boolean {
  return (
    first.session === second.session &&
    first.node === second.node &&
    first.generation === second.generation
  );
}

function motionCommitContext(context: NativeCommitContext): NativeCommitContext {
  const { fullFrame, recoveryOfTransaction, revealFocus, scroll, ...sceneContext } = context;
  void fullFrame;
  void recoveryOfTransaction;
  void revealFocus;
  void scroll;
  return sceneContext;
}
