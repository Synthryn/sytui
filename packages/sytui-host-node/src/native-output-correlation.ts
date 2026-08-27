import { NodeTerminalHostError } from "./host-node-contracts.ts";
import type { NativeOutputCorrelation } from "./native-output.ts";

const MAX_NATIVE_OUTPUT_CORRELATIONS = 256;

/** Retains public frame/root witnesses until their native transaction applies. */
export class NativeOutputCorrelationRegistry {
  readonly #values = new Map<string, string>();

  stage(correlation: NativeOutputCorrelation): void {
    if (
      typeof correlation.frame !== "string" ||
      correlation.frame.length === 0 ||
      typeof correlation.rootEpoch !== "string" ||
      correlation.rootEpoch.length === 0
    ) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "a non-empty native output frame and root epoch",
        "native output correlation was incomplete",
        "stage the public frame and root epoch before writing it",
      );
    }
    if (this.#values.size >= MAX_NATIVE_OUTPUT_CORRELATIONS) {
      const oldest = this.#values.keys().next().value;
      if (oldest !== undefined) this.#values.delete(oldest);
    }
    this.#values.set(correlation.frame, correlation.rootEpoch);
  }

  rootEpoch(frame: string): string | undefined {
    return this.#values.get(frame);
  }
}
