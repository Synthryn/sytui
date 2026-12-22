import {
  decodeSemanticEventBatch,
  type NodeTerminalNativeInputIngress,
  type NativeAppliedCommit,
  type NativeCommitContext,
  type NativeInteractionGeometry,
  type NativeOutputWatermark,
  type NativeOutputChunk,
  type NativeFrameSnapshot,
  type NativeSemanticEvent,
  type NativeSessionHandle,
  type NativeInputAdmission,
} from "../src/host/index.ts";
import { decodeSliceMutationCommit } from "../src/jsx/index.ts";
import type { DirectInstance } from "../src/react/index.ts";
import type { UIElement } from "../src/public-types.ts";
import type { FrameSource } from "../src/host-source.ts";

export const element: UIElement = Object.freeze({
  kind: "view",
  key: null,
  props: Object.freeze({}),
  children: Object.freeze([]),
});
export const NEVER = new Promise<void>(() => undefined);

export function requireNativeIngress(
  ingress: NodeTerminalNativeInputIngress | null,
): NodeTerminalNativeInputIngress {
  if (ingress === null) throw new Error("native input ingress was not attached");
  return ingress;
}

export function requireNativeOutputWatermark(
  watermark: NativeOutputWatermark | undefined,
): NativeOutputWatermark {
  if (watermark === undefined) throw new Error("native output watermark missing");
  return watermark;
}

export function overlayNodes(source: FrameSource<null>): string[] {
  const nodes: string[] = [];
  const visit = (instance: DirectInstance): void => {
    nodes.push(instance.handle.node.toString(10));
    for (const child of instance.children) visit(child);
  };
  for (const request of source.direct.overlays()) {
    for (const root of request.overlays.roots) visit(root);
  }
  return nodes;
}

/** The mutation transaction a real native session would admit: the batch's terminal commit. */
function commitTransaction(bytes: Uint8Array): string {
  const commit = decodeSliceMutationCommit(bytes).operations.find(
    (operation) => operation.kind === "commit",
  );
  if (commit === undefined || commit.kind !== "commit")
    throw new Error("native batch has no commit");
  return commit.transaction.toString(10);
}

export class FakeNativeSession implements NativeSessionHandle {
  readonly headless: boolean;
  readonly commits: Uint8Array[] = [];
  readonly #preparedOutput = new Map<string, Uint8Array>();
  #deferredPresentation = false;
  readonly contexts: NativeCommitContext[] = [];
  readonly fedInput: Uint8Array[] = [];
  readonly resizes: Array<readonly [number, number]> = [];
  readonly output: Uint8Array[] = [];
  throwOnCommit = false;
  recoveryAdmission: "accept" | "throw" | "reject" = "accept";
  emitAppliedCommit = true;
  appliedCommitFactory:
    | ((transaction: string, context: NativeCommitContext) => NativeAppliedCommit)
    | null = null;
  nativeFrameFactory:
    | ((transaction: string, context: NativeCommitContext) => NativeFrameSnapshot)
    | null = null;
  reuseCommitTransactions = false;
  /** Native nodes the reported geometry places beyond the target bindings (an overlay plan needs its roots placed). */
  placedNodes: () => readonly string[] = () => [];
  delayNextCommit = false;
  failNextDrainWithRecovery = false;
  disposeError: Error | null = null;
  feedAdmission: {
    readonly count: number;
    readonly admissionId: string | null;
  } | null = null;
  #events: NativeSemanticEvent[] = [];
  #wake: (() => void) | null = null;
  #input: Uint8Array[] = [];
  #delayedCommit: {
    readonly event: NativeSemanticEvent;
    readonly output: Uint8Array;
  } | null = null;
  #disposed = false;
  #revision = 0;
  #lastApplied: NativeAppliedCommit | null = null;
  #failedCommitTransaction: string | null = null;
  #failedCommitRequiresRecovery = false;
  #disposeCalls = 0;

  constructor(headless = false) {
    this.headless = headless;
  }

  readonly terminalControl: string[] = [];

  suspendTerminal(): void {
    if (this.headless) throw new Error("native terminal suspend requires a physical terminal");
    this.terminalControl.push("suspend");
  }

  resumeTerminal(): void {
    if (this.headless) throw new Error("native terminal suspend requires a physical terminal");
    this.terminalControl.push("resume");
  }

  dispose(): void {
    this.#disposeCalls += 1;
    this.#disposed = true;
    this.#wake = null;
    this.#delayedCommit = null;
    this.#preparedOutput.clear();
    if (this.disposeError !== null) throw this.disposeError;
  }

  close(): void {
    this.dispose();
  }

  isDisposed(): boolean {
    return this.#disposed;
  }

  disposeCalls(): number {
    return this.#disposeCalls;
  }

  deferPresentation(): void {
    this.#deferredPresentation = true;
  }

  presentCommit(transaction: string, discard: boolean): Promise<void> {
    const output = this.#preparedOutput.get(transaction);
    if (output === undefined) throw new Error("fixture presentation transaction is stale");
    this.#preparedOutput.delete(transaction);
    if (!discard) this.output.push(output);
    return Promise.resolve();
  }

  commit(bytes: Uint8Array) {
    return this.#commit(bytes);
  }

  commitWithContext(bytes: Uint8Array, context: NativeCommitContext) {
    return this.#commit(bytes, context);
  }

  #commit(bytes: Uint8Array, context?: NativeCommitContext) {
    if (this.throwOnCommit) throw new Error("native commit failed");
    if (context?.recoveryOfTransaction !== undefined) {
      if (this.recoveryAdmission === "throw") {
        throw new Error("native recovery admission failed");
      }
      if (this.recoveryAdmission === "reject") {
        return {
          accepted: false,
          transaction: "rejected",
          queued: 0,
          woke: false,
        };
      }
    }
    this.commits.push(new Uint8Array(bytes));
    if (context !== undefined) this.contexts.push(context);
    this.#revision += 1;
    const transaction = this.reuseCommitTransactions ? "1" : commitTransaction(bytes);
    const appliedContext = context ?? {
      sessionGeneration: "1",
      sceneRevision: "0",
      rootEpoch: "0",
      columns: 80,
      rows: 24,
    };
    const applied = this.emitAppliedCommit
      ? (this.appliedCommitFactory?.(transaction, appliedContext) ??
        this.#appliedCommit(transaction, appliedContext))
      : undefined;
    if (applied !== undefined) this.#lastApplied = applied;
    const event: NativeSemanticEvent = {
      kind: "commit",
      transaction,
      nodeCount: 1,
      ...(applied === undefined ? {} : { applied }),
    };
    const output = Uint8Array.from([this.#revision]);
    if (this.delayNextCommit) {
      this.delayNextCommit = false;
      this.#delayedCommit = { event, output };
    } else {
      this.#events.push(event);
      if (this.#deferredPresentation) this.#preparedOutput.set(transaction, output);
      else this.output.push(output);
      this.#wake?.();
    }
    return { accepted: true, transaction, queued: 1, woke: true };
  }

  #appliedCommit(transaction: string, context: NativeCommitContext): NativeAppliedCommit {
    const bound = (context.targetBindings ?? []).map(({ nativeNode, generation }) => ({
      nativeNode,
      generation,
    }));
    const extra = this.placedNodes().map((nativeNode) => ({
      nativeNode,
      generation: "1",
    }));
    const placements = [...bound, ...extra].map((binding, index) => {
      const rect = { column: 0, row: index, width: 1, height: 1 };
      return {
        node: binding.nativeNode,
        generation: binding.generation,
        owner: null,
        nativeNode: binding.nativeNode,
        nativeOwner: null,
        rect,
        contentRect: rect,
        clippedRect: rect,
        scrollExtent: { width: 1, height: 1 },
        scrollOffset: { columns: 0, rows: 0 },
        visible: true,
        isOverlay: false,
        zIndex: 0,
        sourceOrder: index,
      };
    });
    const geometry: NativeInteractionGeometry = {
      geometryHash: transaction,
      witness: { transaction, ...context },
      placements,
      hitRegions: placements.map(({ node, generation, nativeNode, rect }, paintOrder) => {
        const target = { node, generation, nativeNode };
        return {
          target,
          owner: target,
          rect,
          clipRect: rect,
          ownerSpan: rect,
          scrollOffset: { columns: 0, rows: 0 },
          visible: true,
          paintOrder,
        };
      }),
    };
    return {
      transaction,
      ...context,
      frame: context.frame ?? `native-${transaction}`,
      geometry,
      ...(this.nativeFrameFactory === null
        ? {}
        : { nativeFrame: this.nativeFrameFactory(transaction, context) }),
    };
  }

  drainEvents(maximum: number) {
    if (this.failNextDrainWithRecovery) {
      this.failNextDrainWithRecovery = false;
      this.#failedCommitTransaction = this.#events[0]?.transaction ?? null;
      this.#failedCommitRequiresRecovery = this.#failedCommitTransaction !== null;
      this.#events.length = 0;
      this.output.length = 0;
      throw new Error("native output failed");
    }
    return this.#events.splice(0, maximum);
  }

  failedCommitTransaction(): string | null {
    const transaction = this.#failedCommitTransaction;
    this.#failedCommitTransaction = null;
    this.#failedCommitRequiresRecovery = false;
    return transaction;
  }

  failedCommitRequiresRecovery(): boolean {
    return this.#failedCommitRequiresRecovery;
  }

  pendingEvents(): number {
    return this.#events.length + (this.#delayedCommit === null ? 0 : 1);
  }

  pendingReadyEvents(): number {
    return this.#events.length;
  }

  feedInput(bytes: Uint8Array): number {
    this.fedInput.push(new Uint8Array(bytes));
    return 0;
  }

  feedInputWithAdmission(bytes: Uint8Array) {
    this.fedInput.push(new Uint8Array(bytes));
    return this.feedAdmission ?? { count: 0, admissionId: null };
  }

  drainInputEvents(maximum: number): Uint8Array {
    return this.#input.splice(0, maximum)[0] ?? new Uint8Array();
  }

  drainInputEventsWithProvenance(maximum: number) {
    const bytes = this.drainInputEvents(maximum);
    if (bytes.byteLength === 0) return { bytes, admissions: [] as readonly NativeInputAdmission[] };
    const batch = decodeSemanticEventBatch(bytes);
    const applied = this.#lastApplied;
    const context = applied ?? {
      transaction: "0",
      sceneRevision: "0",
      rootEpoch: "0",
    };
    return {
      bytes,
      admissions: batch.events.map((event, index) => ({
        sequence: event.sequence.toString(10),
        admissionId: `fixture-${index + 1}`,
        transaction: context.transaction,
        sceneRevision: context.sceneRevision,
        rootEpoch: context.rootEpoch,
      })),
    };
  }

  pendingInputEvents(): number {
    return this.#input.length;
  }

  resize(columns: number, rows: number) {
    this.resizes.push([columns, rows]);
    return { columns, rows, sequence: String(this.#revision + 1), woke: false };
  }

  drainOutput(_maximum: number): Uint8Array {
    return this.output.shift() ?? new Uint8Array();
  }

  pendingOutput(): number {
    return this.output.length;
  }

  lastFrameRevision(): string | null {
    return this.#revision === 0 ? null : String(this.#revision);
  }

  lastAppliedCommit(): NativeAppliedCommit | null {
    return this.#lastApplied;
  }

  diagnostics() {
    return {
      disposed: this.#disposed,
      pendingEvents: this.pendingEvents(),
      pendingInputEvents: this.#input.length,
      pendingOutputBytes: this.output.length,
      wakeCount: this.#revision,
      lastFrameRevision: this.lastFrameRevision(),
      frameWarnings: [],
    };
  }

  setWakeHandler(handler: (() => void) | null): void {
    this.#wake = handler;
  }

  wakeCount(): number {
    return this.#revision;
  }

  enqueueInput(bytes: Uint8Array): void {
    this.#input.push(new Uint8Array(bytes));
    this.#wake?.();
  }

  releaseDelayedCommit(): void {
    const delayed = this.#delayedCommit;
    if (delayed === null) return;
    this.#delayedCommit = null;
    this.#events.push(delayed.event);
    if (this.#deferredPresentation)
      this.#preparedOutput.set(delayed.event.transaction, delayed.output);
    else this.output.push(delayed.output);
    this.#wake?.();
  }
}

interface MutableNativeOutputChunk {
  readonly bytes: Uint8Array;
  readonly transaction: string;
  readonly frame: string;
  readonly rootEpoch: string;
  offset: number;
}

export class FramedFakeNativeSession extends FakeNativeSession {
  readonly #records: MutableNativeOutputChunk[] = [];

  override commit(bytes: Uint8Array) {
    return this.capture(() => super.commit(bytes));
  }

  override commitWithContext(bytes: Uint8Array, context: NativeCommitContext) {
    return this.capture(() => super.commitWithContext(bytes, context));
  }

  override async presentCommit(transaction: string, discard: boolean): Promise<void> {
    await this.capture(() => super.presentCommit(transaction, discard));
  }

  override dispose(): void {
    this.#records.length = 0;
    super.dispose();
  }

  override pendingOutput(): number {
    return this.#records.reduce(
      (total, record) => total + record.bytes.byteLength - record.offset,
      super.pendingOutput(),
    );
  }

  peekOutputWithProvenance(): NativeOutputChunk | null {
    const record = this.#records[0];
    if (record === undefined) return null;
    return {
      bytes: record.bytes.slice(record.offset),
      transaction: record.transaction,
      frame: record.frame,
      rootEpoch: record.rootEpoch,
      offset: record.offset,
      total: record.bytes.byteLength,
    };
  }

  drainOutputWithProvenance(maximum: number): NativeOutputChunk | null {
    const record = this.#records[0];
    if (record === undefined || maximum <= 0) return null;
    const count = Math.min(maximum, record.bytes.byteLength - record.offset);
    const chunk = {
      bytes: record.bytes.slice(record.offset, record.offset + count),
      transaction: record.transaction,
      frame: record.frame,
      rootEpoch: record.rootEpoch,
      offset: record.offset,
      total: record.bytes.byteLength,
    };
    record.offset += count;
    if (record.offset === record.bytes.byteLength) this.#records.shift();
    return chunk;
  }

  private capture<Return>(operation: () => Return): Return {
    const result = operation();
    const applied = this.lastAppliedCommit();
    const output = this.output.splice(0);
    if (applied === null) {
      this.output.push(...output);
      return result;
    }
    for (const bytes of output) {
      this.#records.push({
        bytes,
        transaction: applied.transaction,
        frame: applied.frame ?? `native-${applied.transaction}`,
        rootEpoch: applied.rootEpoch,
        offset: 0,
      });
    }
    return result;
  }
}

export class AbortAfterNativeAdmissionSession extends FramedFakeNativeSession {
  onAdmission: (() => void) | null = null;

  override commit(bytes: Uint8Array) {
    const acknowledgement = super.commit(bytes);
    this.onAdmission?.();
    return acknowledgement;
  }

  override commitWithContext(bytes: Uint8Array, context: NativeCommitContext) {
    const acknowledgement = super.commitWithContext(bytes, context);
    this.onAdmission?.();
    return acknowledgement;
  }
}

export interface ScriptedOutputStep {
  readonly peek: NativeOutputChunk;
  readonly drain: NativeOutputChunk | null;
}

export class ScriptedFramedNativeSession extends FakeNativeSession {
  readonly #steps: readonly ScriptedOutputStep[];
  #step = 0;

  constructor(steps: readonly ScriptedOutputStep[]) {
    super();
    this.#steps = steps;
  }

  override pendingOutput(): number {
    return this.#steps
      .slice(this.#step)
      .reduce((total, step) => total + (step.peek.total - step.peek.offset), 0);
  }

  peekOutputWithProvenance(): NativeOutputChunk | null {
    return this.#steps[this.#step]?.peek ?? null;
  }

  drainOutputWithProvenance(_maximum: number): NativeOutputChunk | null {
    const step = this.#steps[this.#step];
    if (step === undefined) return null;
    this.#step += 1;
    return step.drain;
  }
}
