import { NodeTerminalHostError } from "./host-node-contracts.ts";
import type { NativeOutputCorrelation } from "./native-output.ts";

const MAX_NATIVE_OUTPUT_CORRELATIONS = 256;

/** Retains public frame/root witnesses until their native transaction applies. */
export class NativeOutputCorrelationRegistry {
  readonly #values = new Map<string, string>();

  stage = (correlation: NativeOutputCorrelation): void => {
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
    const existing = this.#values.get(correlation.frame);
    if (existing !== undefined) {
      if (existing !== correlation.rootEpoch) {
        throw new NodeTerminalHostError(
          "SYTUI_HOST_TRANSACTION_INVALID",
          "one stable root epoch for each staged native output frame",
          "native output frame correlation changed its root epoch",
          "discard the stale frame and stage a fresh public native frame",
        );
      }
      return;
    }
    if (this.#values.size >= MAX_NATIVE_OUTPUT_CORRELATIONS) {
      throw new NodeTerminalHostError(
        "SYTUI_HOST_TRANSACTION_INVALID",
        "capacity in the bounded native output correlation registry",
        "native output correlation registry is full",
        "wait for a native frame admission to consume a staged correlation before retrying",
      );
    }
    this.#values.set(correlation.frame, correlation.rootEpoch);
  };

  /** Read a staged witness before reserving the matching barrier. */
  peek(frame: string): string | undefined {
    return this.#values.get(frame);
  }

  /** Consume the public witness exactly once when its frame is admitted. */
  consume(frame: string): string | undefined {
    const rootEpoch = this.#values.get(frame);
    if (rootEpoch === undefined) return undefined;
    this.#values.delete(frame);
    return rootEpoch;
  }

  /** Cancel a prepared witness when its render never reaches host admission. */
  cancel = (correlation: NativeOutputCorrelation): boolean => {
    if (
      typeof correlation.frame !== "string" ||
      correlation.frame.length === 0 ||
      typeof correlation.rootEpoch !== "string" ||
      correlation.rootEpoch.length === 0
    ) {
      return false;
    }
    if (this.#values.get(correlation.frame) !== correlation.rootEpoch) return false;
    this.#values.delete(correlation.frame);
    return true;
  };
}
