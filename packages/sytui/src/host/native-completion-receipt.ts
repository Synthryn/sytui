import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";
import type { NativeCompletionReceipt, NativeSessionHandle } from "./native-public-types.ts";

type NativeArtifactError = (message: string, artifactPath: string) => Error;

export function nativeOptionalCompletionReceipts(
  value: Readonly<Record<string, unknown>>,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactError,
): Pick<NativeSessionHandle, "completionReceipt" | "enableCompletionReceipts"> {
  const enable = value.enableCompletionReceipts;
  const read = value.completionReceipt;
  return {
    ...(typeof enable === "function"
      ? {
          enableCompletionReceipts(this: unknown): void {
            receiverGuard(this);
            enable.call(value);
          },
        }
      : {}),
    ...(typeof read === "function"
      ? {
          completionReceipt(this: unknown, transaction: string): NativeCompletionReceipt | null {
            receiverGuard(this);
            return nativeCompletionReceipt(
              read.call(value, transaction),
              artifactPath,
              invalidArtifact,
            );
          },
        }
      : {}),
  };
}

function nativeCompletionReceipt(
  value: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactError,
): NativeCompletionReceipt | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") {
    throw invalidArtifact("the artifact returned an invalid completion receipt", artifactPath);
  }
  const phase = (name: string): number =>
    phaseMicros(Reflect.get(value, name), artifactPath, invalidArtifact);
  const receipt: NativeCompletionReceipt = {
    applyMicros: phase("applyMicros"),
    styleMicros: phase("styleMicros"),
    layoutMicros: phase("layoutMicros"),
    compositionMicros: phase("compositionMicros"),
    damageMicros: phase("damageMicros"),
    outputMicros: phase("outputMicros"),
    receiptMicros: phase("receiptMicros"),
    schedulingMicros: phase("schedulingMicros"),
    totalMicros: phase("totalMicros"),
  };
  const phaseSum =
    receipt.applyMicros +
    receipt.styleMicros +
    receipt.layoutMicros +
    receipt.compositionMicros +
    receipt.damageMicros +
    receipt.outputMicros +
    receipt.receiptMicros +
    receipt.schedulingMicros;
  if (phaseSum !== receipt.totalMicros) {
    throw invalidArtifact("the artifact returned an inconsistent completion receipt", artifactPath);
  }
  return Object.freeze(receipt);
}

function phaseMicros(
  raw: unknown,
  artifactPath: string,
  invalidArtifact: NativeArtifactError,
): number {
  if (typeof raw === "string" && /^(?:0|[1-9]\d{0,15})$/u.test(raw)) return Number(raw);
  throw invalidArtifact("the artifact returned an invalid completion receipt", artifactPath);
}
