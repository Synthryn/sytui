import type { NativeSessionReceiverGuard } from "./native-loaded-session.ts";
import type { NativeCompletionReceipt, NativeSessionHandle } from "./native-public-types.ts";

type NativeArtifactError = (message: string, artifactPath: string) => Error;

export function nativeOptionalCompletionReceipts(
  value: Readonly<Record<string, unknown>>,
  artifactPath: string,
  receiverGuard: NativeSessionReceiverGuard,
  invalidArtifact: NativeArtifactError,
): Pick<NativeSessionHandle, "completionReceipt" | "enableCompletionReceipts"> {
  const enable = value.enable_completion_receipts ?? value.enableCompletionReceipts;
  const read = value.completion_receipt ?? value.completionReceipt;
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
  const phase = (name: string, wireName: string): number =>
    phaseMicros(
      Reflect.get(value, name) ?? Reflect.get(value, wireName),
      artifactPath,
      invalidArtifact,
    );
  const receipt: NativeCompletionReceipt = {
    applyMicros: phase("applyMicros", "apply_micros"),
    styleMicros: phase("styleMicros", "style_micros"),
    layoutMicros: phase("layoutMicros", "layout_micros"),
    compositionMicros: phase("compositionMicros", "composition_micros"),
    damageMicros: phase("damageMicros", "damage_micros"),
    outputMicros: phase("outputMicros", "output_micros"),
    receiptMicros: phase("receiptMicros", "receipt_micros"),
    schedulingMicros: phase("schedulingMicros", "scheduling_micros"),
    totalMicros: phase("totalMicros", "total_micros"),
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
