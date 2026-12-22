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
 * A zero-byte host transaction correlating a public frame with the native renderer, which admits
 * the output itself: TypeScript must never manufacture terminal bytes here.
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
