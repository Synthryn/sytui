import { registerTerminalPresentationWriter } from "./render-publication-private.ts";
import type { TerminalTransaction } from "../spec/index.ts";

import { NodeTerminalHostCapabilities } from "./host-node-capabilities.ts";
import { NodeTerminalHostRuntime } from "./host-node-construction.ts";
import type {
  NodeHostCloseReport,
  NodeHostReadReceipt,
  NodeHostWriteReceipt,
  NodeTerminalHostOptions,
  NodeTerminalHostSnapshot,
  NodeTerminalNativeInputIngress,
} from "./host-node-contracts.ts";
import { NodeTerminalHostLifecycle } from "./host-node-lifecycle.ts";
import type { InputEvent } from "./index.ts";
import type { NativeOutputCorrelation, NativeOutputWatermarkInput } from "./native-output.ts";

export type {
  NativeOutputCorrelation,
  NativeOutputWatermark,
  NativeOutputWatermarkInput,
} from "./native-output.ts";

export type {
  NodeHostClock,
  NodeHostCloseReport,
  NodeHostReadReceipt,
  NodeHostTeardownIssue,
  NodeHostTeardownScheduler,
  NodeHostTeardownStage,
  NodeHostTeardownStep,
  NodeHostTeardownTimer,
  NodeHostWriteReceipt,
  NativeInputDeadline,
  NodeTerminalHandle,
  NodeTerminalHandleCloseResult,
  NodeTerminalHandleOpenResult,
  NodeTerminalNativeInputIngress,
  NodeTerminalNativeInputResult,
  NodeTerminalHandleReadResult,
  NodeTerminalHostErrorCode,
  NodeTerminalHostOptions,
  NodeTerminalHostSnapshot,
  NodeTerminalHostState,
} from "./host-node-contracts.ts";
export { NodeTerminalHostError } from "./host-node-contracts.ts";

export class NodeTerminalHost {
  readonly #runtime: NodeTerminalHostRuntime;
  readonly #capabilities: NodeTerminalHostCapabilities;
  readonly #lifecycle: NodeTerminalHostLifecycle;

  constructor(options: NodeTerminalHostOptions) {
    this.#runtime = new NodeTerminalHostRuntime(options);
    this.#capabilities = new NodeTerminalHostCapabilities(this.#runtime);
    this.#lifecycle = new NodeTerminalHostLifecycle(this.#runtime);
    registerTerminalPresentationWriter(this, this.#capabilities.presentationWriter());
  }

  get snapshot(): NodeTerminalHostSnapshot {
    return this.#runtime.snapshot;
  }

  open(): Promise<NodeTerminalHostSnapshot> {
    return this.#lifecycle.open();
  }

  read(): Promise<NodeHostReadReceipt> {
    return this.#lifecycle.read();
  }

  /** The returned release function keeps a disposed facade from receiving late reads. */
  attachNativeInputIngress(ingress: NodeTerminalNativeInputIngress): () => void {
    return this.#capabilities.attachNativeInputIngress(ingress);
  }

  /** Begin the next input read so replies arriving before the first `read()` are ingested. */
  primeInputRead(): void {
    this.#lifecycle.primeRead();
  }

  /** Whether native input is still being routed to handlers; renders wait for the read's receipt. */
  get nativeInputRouting(): boolean {
    return this.#runtime.reader.nativeInputRouting;
  }

  /** The app closes: see {@link NodeTerminalHandle.keepInput}. */
  keepInput(): void {
    this.#runtime.handle.keepInput?.();
  }

  frameDrawn(): void {
    this.#runtime.handle.frameDrawn?.();
  }

  inputHandled(): void {
    this.#runtime.handle.inputHandled?.();
  }

  /** Whether input that may hold a Ctrl+C has arrived and `read()` has not returned it yet. */
  get interruptWaiting(): boolean {
    const { handle, interruptReads } = this.#runtime;
    return interruptReads.size > 0 || (handle.interruptWaiting?.() ?? false);
  }

  inputArrivalWatermark(): bigint | null {
    return this.#runtime.handle.inputArrivalWatermark?.() ?? null;
  }

  stopNativeInputAdmissions = (): Promise<void> => this.#capabilities.stopNativeInputAdmissions();

  markNativeOutputReady = (): void => this.#capabilities.markNativeOutputReady();

  deferNativeOutputBarriers = (): void => this.#capabilities.deferNativeOutputBarriers();

  stageNativeOutputCorrelation = (correlation: NativeOutputCorrelation): void =>
    this.#capabilities.stageNativeOutputCorrelation(correlation);

  cancelNativeOutputCorrelation = (correlation: NativeOutputCorrelation): void =>
    this.#capabilities.cancelNativeOutputCorrelation(correlation);

  bindNativeOutputCorrelation = (watermark: NativeOutputWatermarkInput): void =>
    this.#capabilities.bindNativeOutputCorrelation(watermark);

  acknowledgeNativeOutput = (watermark?: NativeOutputWatermarkInput): void =>
    this.#capabilities.acknowledgeNativeOutput(watermark);

  /**
   * Call before `open()`. Host-authored frame writes are suppressed from then on; native bytes are
   * written by the native session or forwarded through `writeNativeOutput`.
   */
  enableNativeOutputAuthority(): void {
    this.#capabilities.enableNativeOutputAuthority();
  }

  attachNativeOutputAuthority(starter: () => void | Promise<void>): () => void {
    return this.#capabilities.attachNativeOutputAuthority(starter);
  }

  get nativeOutputAuthorityAttached(): boolean {
    return this.#capabilities.nativeOutputAuthorityAttached;
  }

  rejectNativeOutputAuthority = (cause: unknown): void =>
    this.#capabilities.rejectNativeOutputAuthority(cause);

  resize(columns: number, rows: number): readonly InputEvent[] {
    return this.#capabilities.resize(columns, rows);
  }

  write(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    return this.#capabilities.write(transaction);
  }

  writeNativeOnly(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    return this.#capabilities.writeNativeOnly(transaction);
  }

  /** For host-forwarded native frames; native-direct output bypasses this. */
  writeNativeOutput(
    bytes: Uint8Array,
    watermark?: NativeOutputWatermarkInput,
  ): Promise<NodeHostWriteReceipt> {
    return this.#capabilities.writeNativeOutput(bytes, watermark);
  }

  close(): Promise<NodeHostCloseReport> {
    return this.#lifecycle.close();
  }
}
