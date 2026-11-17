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
import type { InputParserEvent } from "./index.ts";
import type {
  NativeOutputCorrelation,
  NativeOutputWatermarkInput,
} from "./native-output.ts";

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
    registerTerminalPresentationWriter(
      this,
      this.#capabilities.presentationWriter(),
    );
  }

  get snapshot(): NodeTerminalHostSnapshot {
    return this.#runtime.snapshot;
  }

  open(): Promise<NodeTerminalHostSnapshot> {
    return this.#lifecycle.open();
  }

  async read(): Promise<NodeHostReadReceipt> {
    return this.#lifecycle.read();
  }

  /**
   * Route physical terminal bytes through the native session. The returned
   * release function prevents a disposed facade from receiving late reads.
   */
  attachNativeInputIngress(
    ingress: NodeTerminalNativeInputIngress,
  ): () => void {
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

  inputArrivalWatermark(): bigint | null {
    return this.#runtime.handle.inputArrivalWatermark?.() ?? null;
  }

  stopNativeInputAdmissions = (): Promise<void> =>
    this.#capabilities.stopNativeInputAdmissions();

  /** Enable barriers for renders submitted after native startup has drained. */
  markNativeOutputReady = (): void =>
    this.#capabilities.markNativeOutputReady();

  /** Defer native render barriers until the public bridge has started. */
  deferNativeOutputBarriers = (): void =>
    this.#capabilities.deferNativeOutputBarriers();

  /** Stage the public frame/root witness before its native transaction is admitted. */
  stageNativeOutputCorrelation = (correlation: NativeOutputCorrelation): void =>
    this.#capabilities.stageNativeOutputCorrelation(correlation);

  cancelNativeOutputCorrelation = (
    correlation: NativeOutputCorrelation,
  ): void => this.#capabilities.cancelNativeOutputCorrelation(correlation);

  /** Bind the applied native witness to a staged public output barrier. */
  bindNativeOutputCorrelation = (watermark: NativeOutputWatermarkInput): void =>
    this.#capabilities.bindNativeOutputCorrelation(watermark);

  /** Acknowledge an applied native commit after its output record has drained. */
  acknowledgeNativeOutput = (watermark?: NativeOutputWatermarkInput): void =>
    this.#capabilities.acknowledgeNativeOutput(watermark);

  /**
   * Enable native frame authority before opening. Host-authored frame writes
   * become suppressed; native bytes may still be written directly by the
   * native session or forwarded through `writeNativeOutput`.
   */
  enableNativeOutputAuthority(): void {
    this.#capabilities.enableNativeOutputAuthority();
  }

  /** Attach the bridge that can admit native output for native-only renders. */
  attachNativeOutputAuthority(starter: () => void | Promise<void>): () => void {
    return this.#capabilities.attachNativeOutputAuthority(starter);
  }

  /** Whether a native bridge is attached to admit and acknowledge native frames. */
  get nativeOutputAuthorityAttached(): boolean {
    return this.#capabilities.nativeOutputAuthorityAttached;
  }

  /** Reject native-only renders when their bridge reports a later failure. */
  rejectNativeOutputAuthority = (cause: unknown): void =>
    this.#capabilities.rejectNativeOutputAuthority(cause);

  resize(columns: number, rows: number): readonly InputParserEvent[] {
    return this.#capabilities.resize(columns, rows);
  }

  async write(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    return this.#capabilities.write(transaction);
  }

  /** Admit a native-only render and wait for its applied output acknowledgement. */
  async writeNativeOnly(
    transaction: TerminalTransaction,
  ): Promise<NodeHostWriteReceipt> {
    return this.#capabilities.writeNativeOnly(transaction);
  }

  /**
   * Serialize host-forwarded native frame bytes through the injected output
   * stream. Native-direct output bypasses this method.
   */
  async writeNativeOutput(
    bytes: Uint8Array,
    watermark?: NativeOutputWatermarkInput,
  ): Promise<NodeHostWriteReceipt> {
    return this.#capabilities.writeNativeOutput(bytes, watermark);
  }

  close(): Promise<NodeHostCloseReport> {
    return this.#lifecycle.close();
  }
}
