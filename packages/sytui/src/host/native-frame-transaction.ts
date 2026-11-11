import {
  validateContractValue,
  type CellFrame,
  type ResourceProfile,
  type TerminalTransaction,
} from "../spec/index.ts";

interface NativeFrameTransactionInput {
  readonly transactionId: string;
  readonly frame: CellFrame;
  readonly routeEvidence: TerminalTransaction["routeEvidence"];
  readonly capabilitySnapshot: TerminalTransaction["capabilitySnapshot"];
  readonly resourceProfile: ResourceProfile;
  readonly modeEpoch: string;
}

interface NativeOutputTransactionInput {
  readonly transactionId: string;
  readonly targetFrameId: string;
  readonly routeEvidence: TerminalTransaction["routeEvidence"];
  readonly capabilitySnapshot: TerminalTransaction["capabilitySnapshot"];
  readonly resourceProfile: ResourceProfile;
  readonly modeEpoch: string;
}

/**
 * Build the zero-byte host transaction used to correlate a public frame with
 * the native renderer. Native output is admitted separately by the native
 * facade; this record must never manufacture terminal bytes in TypeScript.
 */
export function createNativeFrameTransaction(
  input: NativeFrameTransactionInput,
): TerminalTransaction {
  const frameValidation = validateContractValue("CellFrame", input.frame);
  if (!frameValidation.ok) {
    throw new TypeError(`native frame contract is invalid: ${frameValidation.error.code}`);
  }
  return createNativeOutputTransaction({
    ...input,
    targetFrameId: input.frame.frameId,
  });
}

/** Build the zero-byte host transaction that waits for one applied native frame. */
export function createNativeOutputTransaction(
  input: NativeOutputTransactionInput,
): TerminalTransaction {
  const transaction = Object.freeze({
    spec: Object.freeze({ contractId: "TerminalTransaction" as const, revision: "0.6" as const }),
    transactionId: input.transactionId,
    baselineFrameId: null,
    targetFrameId: input.targetFrameId,
    routeEvidence: input.routeEvidence,
    capabilitySnapshot: input.capabilitySnapshot,
    resourceProfile: input.resourceProfile,
    modeEpoch: input.modeEpoch,
    operations: Object.freeze([]),
    encodedBase64: "",
    writeBoundaries: Object.freeze([]),
    acceptedByteOffset: 0,
    writerState: "idle" as const,
    recoveryState: "none" as const,
    modeLeases: Object.freeze([]),
    outcome: "pending" as const,
  });
  const validation = validateContractValue("TerminalTransaction", transaction);
  if (!validation.ok) {
    throw new TypeError(`native frame transaction is invalid: ${validation.error.code}`);
  }
  return transaction;
}
