import type { TerminalTransaction } from "../spec/index.ts";

import { SYNCHRONIZED_OUTPUT_DISABLE_BYTES } from "./writer.ts";
import {
  assertActiveHost,
  assertValidTerminalTransaction,
  decodeBase64,
  toHostError,
} from "./host-node-validation.ts";
import {
  NodeTerminalHostError,
  type NodeHostWriteReceipt,
  type NodeTerminalNativeInputIngress,
} from "./host-node-contracts.ts";
import type { InputParserEvent } from "./input-parser-types.ts";
import {
  normalizeNativeOutputWatermark,
  type NativeOutputCorrelation,
  type NativeOutputWatermarkInput,
} from "./native-output.ts";
import type { NodeTerminalHostRuntime } from "./host-node-construction.ts";
import {
  nativeOutputWrite,
  nativeSuppressedWrite,
  reserveNativePresentation,
} from "./native-output-host.ts";
import type { TerminalPresentationWriter } from "./render-publication-private.ts";
import type { CapabilityLedgerSnapshot } from "./capability.ts";
import type { PlatformAdapterAccepted } from "./platform-adapter.ts";
import type { ProbeBrokerSnapshot } from "./probe.ts";
import type { SessionOutputReceipt, TerminalSessionSnapshot } from "./session.ts";
import { teardownIssue } from "./host-node-teardown.ts";

/** Owns native input/output capability wiring for the host facade. */
export class NodeTerminalHostCapabilities {
  readonly #runtime: NodeTerminalHostRuntime;

  constructor(runtime: NodeTerminalHostRuntime) {
    this.#runtime = runtime;
  }

  presentationWriter(): TerminalPresentationWriter {
    const runtime = this.#runtime;
    const enqueue = <T>(run: () => T | Promise<T>): Promise<T> => {
      const operation = runtime.writeTail.then(run);
      runtime.writeTail = operation.then(
        () => undefined,
        () => undefined,
      );
      return operation;
    };
    const assert = (guard: () => string): string => {
      assertActiveHost(runtime.state);
      if (
        !runtime.nativeOutputAuthoritative ||
        !runtime.nativeOutputAuthorityRequested ||
        !this.nativeOutputAuthorityAttached
      )
        throw new Error("native presentation requires already-started host output authority");
      const route = guard();
      if (route !== runtime.session.snapshot.routeGeneration)
        throw new Error("native presentation route changed before output admission");
      return route;
    };
    const writer: TerminalPresentationWriter = {
      cancelCorrelation: (frame, rootEpoch) => {
        runtime.nativeOutputCorrelations.cancel({ frame, rootEpoch });
      },
      reserve: (transaction, rootEpoch, guard) =>
        enqueue(() => {
          assert(guard);
          assertValidTerminalTransaction(transaction, this.transactionContext(runtime), true);
          return reserveNativePresentation(
            transaction,
            rootEpoch,
            runtime.session,
            runtime.nativeOutputCorrelations,
            runtime.nativeOutputBarriers,
          );
        }),
      write: (bytes, watermark, reservation, guard) => {
        const ownedBytes = new Uint8Array(bytes);
        return enqueue(async () => {
          const admission = (): string => {
            reservation.assert(watermark);
            return assert(guard);
          };
          try {
            return await nativeOutputWrite(
              ownedBytes,
              watermark,
              runtime.session,
              ++runtime.nativeOutputSequence,
              (sequence) => {
                runtime.nativeOutputSequence = sequence;
              },
              runtime.nativeOutputBarriers,
              admission,
            );
          } catch (cause: unknown) {
            reservation.cancel(cause);
            throw cause;
          }
        });
      },
      settle: (watermark, reservation, guard) =>
        enqueue(() => {
          try {
            reservation.assert(watermark);
            assert(guard);
            reservation.complete(watermark);
          } catch (cause: unknown) {
            reservation.cancel(cause);
            throw cause;
          }
        }),
    };
    return Object.freeze(writer);
  }

  attachNativeInputIngress(ingress: NodeTerminalNativeInputIngress): () => void {
    const runtime = this.#runtime;
    if (runtime.state !== "new" && runtime.state !== "opening" && runtime.state !== "active") {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "a host before terminal teardown",
        runtime.state,
        "attach native input before closing the terminal host",
      );
    }
    if (runtime.nativeInputIngress !== null) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "a host without another native input ingress",
        "native input ingress is already attached",
        "release the existing native input ingress before attaching another",
      );
    }
    runtime.nativeInputIngress = ingress;
    const token = Object.freeze({});
    runtime.nativeInputIngressToken = token;
    runtime.reader.attachNativeInputIngress(ingress, token);
    let active = true;
    return (): void => {
      if (!active) return;
      active = false;
      if (runtime.nativeInputIngress === ingress && runtime.nativeInputIngressToken === token) {
        runtime.nativeInputIngress = null;
        runtime.nativeInputIngressToken = null;
        runtime.reader.attachNativeInputIngress(null, token);
      }
    };
  }

  stopNativeInputAdmissions(): Promise<void> {
    return this.#runtime.reader.stopNativeInputAdmissions();
  }

  markNativeOutputReady(): void {
    this.#runtime.nativeOutputBarriers.markReady();
  }

  deferNativeOutputBarriers(): void {
    this.#runtime.nativeOutputBarriers.deferUntilReady();
  }

  stageNativeOutputCorrelation(correlation: NativeOutputCorrelation): void {
    this.#runtime.nativeOutputCorrelations.stage(correlation);
  }

  cancelNativeOutputCorrelation(correlation: NativeOutputCorrelation): void {
    this.#runtime.nativeOutputCorrelations.cancel(correlation);
    this.#runtime.nativeOutputBarriers.cancel(correlation.frame, correlation.rootEpoch);
  }

  bindNativeOutputCorrelation(watermark: NativeOutputWatermarkInput): void {
    this.#runtime.nativeOutputBarriers.bind(watermark);
  }

  acknowledgeNativeOutput(watermark?: NativeOutputWatermarkInput): void {
    if (watermark === undefined) return;
    const runtime = this.#runtime;
    const normalized = normalizeNativeOutputWatermark(watermark);
    const stagedRootEpoch = runtime.nativeOutputCorrelations.peek(normalized.frame);
    if (stagedRootEpoch === normalized.rootEpoch) {
      runtime.nativeOutputCorrelations.consume(normalized.frame);
      return;
    }
    runtime.nativeOutputBarriers.complete(normalized);
  }

  enableNativeOutputAuthority(): void {
    const runtime = this.#runtime;
    if (runtime.state !== "new") {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "a new host before native output authority is enabled",
        runtime.state,
        "enable native output authority before opening the terminal host",
      );
    }
    runtime.nativeOutputAuthoritative = true;
  }

  attachNativeOutputAuthority(starter: () => void | Promise<void>): () => void {
    const runtime = this.#runtime;
    if (runtime.state !== "new") {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "a new host before native output authority is attached",
        runtime.state,
        "attach native output authority before opening the terminal host",
      );
    }
    if (!runtime.nativeOutputAuthoritative) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "a host with native output authority enabled",
        "native output authority is not enabled",
        "enable native output authority before attaching its native bridge",
      );
    }
    if (runtime.nativeOutputAuthorityStarter !== null) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_INVALID_STATE",
        "a host without another native output authority",
        "native output authority is already attached",
        "release the existing native output authority before attaching another",
      );
    }
    runtime.nativeOutputAuthorityStarter = starter;
    let active = true;
    return (): void => {
      if (!active) return;
      active = false;
      if (runtime.nativeOutputAuthorityStarter === starter) {
        runtime.nativeOutputAuthorityStarter = null;
      }
    };
  }

  get nativeOutputAuthorityAttached(): boolean {
    const runtime = this.#runtime;
    return runtime.nativeOutputAuthoritative && runtime.nativeOutputAuthorityStarter !== null;
  }

  rejectNativeOutputAuthority(cause: unknown): void {
    this.#runtime.nativeOutputBarriers.rejectAll(cause);
  }

  resize(columns: number, rows: number): readonly InputParserEvent[] {
    const runtime = this.#runtime;
    assertActiveHost(runtime.state);
    if (runtime.reader.nativeInputIngress !== null) {
      runtime.session.resize(columns, rows, runtime.readClock());
      const result = runtime.reader.resizeNativeInput(columns, rows);
      if (result instanceof Promise) {
        void result.catch((cause: unknown) => {
          runtime.lateTeardownIssues.push(
            teardownIssue("session", "failed", toHostError("resize native terminal input", cause)),
          );
        });
      }
      return [];
    }
    return runtime.session.resize(columns, rows, runtime.readClock());
  }

  async write(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    const runtime = this.#runtime;
    assertActiveHost(runtime.state);
    const operation = runtime.writeTail.then(() =>
      runtime.nativeOutputAuthoritative
        ? this.finishNativeSuppressedWrite(transaction)
        : this.finishWrite(transaction),
    );
    runtime.writeTail = operation.then(
      () => undefined,
      () => undefined,
    );
    if (!runtime.nativeOutputAuthoritative) return operation;
    return operation.then((receipt) =>
      runtime.nativeOutputBarriers.wait(transaction.transactionId).then(() => receipt),
    );
  }

  async writeNativeOnly(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    const runtime = this.#runtime;
    assertActiveHost(runtime.state);
    if (!this.nativeOutputAuthorityAttached) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "an attached native output authority",
        "native-only render has no attached native output authority",
        "attach a native output bridge before writing a native-only render",
      );
    }
    const operation = runtime.writeTail.then(() =>
      this.finishNativeSuppressedWrite(transaction, true),
    );
    runtime.writeTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation.then((receipt) =>
      runtime.nativeOutputBarriers.wait(transaction.transactionId).then(() => receipt),
    );
  }

  async writeNativeOutput(
    bytes: Uint8Array,
    watermark?: NativeOutputWatermarkInput,
  ): Promise<NodeHostWriteReceipt> {
    const runtime = this.#runtime;
    assertActiveHost(runtime.state);
    if (runtime.nativeOutputAuthoritative && watermark === undefined) {
      const error = new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "native output with an applied frame and root epoch watermark",
        "native output was submitted without its frame/root receipt",
        "drain a commit-framed native output record and forward its complete watermark",
      );
      runtime.nativeOutputBarriers.rejectAll(error);
      throw error;
    }
    const operation = runtime.writeTail.then(() =>
      this.finishNativeOutput(new Uint8Array(bytes), watermark),
    );
    runtime.writeTail = operation.then(
      () => undefined,
      () => undefined,
    );
    return operation;
  }

  private async finishWrite(transaction: TerminalTransaction): Promise<NodeHostWriteReceipt> {
    const runtime = this.#runtime;
    assertActiveHost(runtime.state);
    assertValidTerminalTransaction(transaction, this.transactionContext(runtime));
    let session: SessionOutputReceipt;
    try {
      const bytes = decodeBase64(transaction.encodedBase64);
      const synchronizedOutput = transaction.operations.some(
        (operation) =>
          operation.kind === "feature" && operation.feature === "sync-output" && operation.enabled,
      );
      session = await runtime.session.send({
        transactionId: transaction.transactionId,
        targetFrameId: transaction.targetFrameId,
        bytes,
        routeGeneration: transaction.routeEvidence.routeGeneration,
        completeFrame: transaction.baselineFrameId === null,
        ...(synchronizedOutput
          ? { recoveryBytes: Uint8Array.from(SYNCHRONIZED_OUTPUT_DISABLE_BYTES) }
          : {}),
      });
    } catch (cause: unknown) {
      throw toHostError("write terminal transaction", cause);
    }
    if (session.outcome !== "completed" || runtime.state !== "active") {
      return Object.freeze({ probeError: null, probeReadiness: "not-requested", session });
    }
    try {
      const readiness = runtime.probes.markFirstUsableFrame(
        transaction.routeEvidence.routeGeneration,
      );
      return Object.freeze({ probeError: null, probeReadiness: readiness, session });
    } catch (cause: unknown) {
      return Object.freeze({
        probeError: toHostError("mark first usable frame", cause),
        probeReadiness: "failed",
        session,
      });
    }
  }

  private finishNativeSuppressedWrite(
    transaction: TerminalTransaction,
    waitForOutput = false,
  ): Promise<NodeHostWriteReceipt> {
    const runtime = this.#runtime;
    assertActiveHost(runtime.state);
    assertValidTerminalTransaction(transaction, this.transactionContext(runtime), true);
    const receipt = nativeSuppressedWrite(
      transaction,
      runtime.session,
      runtime.nativeOutputCorrelations,
      runtime.nativeOutputBarriers,
      waitForOutput,
    );
    if (waitForOutput) this.requestNativeOutputAuthority();
    return receipt;
  }

  private requestNativeOutputAuthority(): void {
    const runtime = this.#runtime;
    if (runtime.nativeOutputAuthorityStarter === null || runtime.nativeOutputAuthorityRequested) {
      return;
    }
    runtime.nativeOutputAuthorityRequested = true;
    try {
      const operation = runtime.nativeOutputAuthorityStarter();
      if (operation !== undefined) {
        void operation.catch((cause: unknown) => runtime.nativeOutputBarriers.rejectAll(cause));
      }
    } catch (cause: unknown) {
      runtime.nativeOutputBarriers.rejectAll(cause);
      throw cause;
    }
  }

  private async finishNativeOutput(
    bytes: Uint8Array,
    watermark?: NativeOutputWatermarkInput,
  ): Promise<NodeHostWriteReceipt> {
    const runtime = this.#runtime;
    assertActiveHost(runtime.state);
    const sequence = ++runtime.nativeOutputSequence;
    return nativeOutputWrite(
      bytes,
      watermark,
      runtime.session,
      sequence,
      (nextSequence) => {
        runtime.nativeOutputSequence = nextSequence;
      },
      runtime.nativeOutputBarriers,
    );
  }

  private transactionContext(runtime: NodeTerminalHostRuntime): {
    readonly accepted: PlatformAdapterAccepted | null;
    readonly capabilities: CapabilityLedgerSnapshot;
    readonly probes: ProbeBrokerSnapshot;
    readonly session: TerminalSessionSnapshot;
  } {
    return {
      accepted: runtime.accepted,
      capabilities: runtime.capabilities.snapshot,
      probes: runtime.probes.snapshot,
      session: runtime.session.snapshot,
    };
  }
}
