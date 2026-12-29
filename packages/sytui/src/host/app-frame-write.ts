import type { TerminalTransaction } from "../spec/index.ts";
import { TerminalAppError } from "./app-error.ts";
import { describeCause } from "./app-support.ts";
import type { NodeHostWriteReceipt, NodeTerminalHost } from "./host-node.ts";
import { isOwnedNativeCursorCapabilityError } from "./native-cell-opacity-error.ts";

/** Write one encoded frame, reporting a refusal by the host as an app error. */
/** The host's own message names no system error (EPIPE, EIO); what it wraps does. */
function describeWriteFailure(cause: unknown): string {
  const inner = cause instanceof Error && cause.cause instanceof Error ? cause.cause.message : "";
  return inner === "" ? describeCause(cause) : `${describeCause(cause)} (${inner})`;
}

export async function writeAppFrame(
  host: NodeTerminalHost,
  transaction: TerminalTransaction,
): Promise<NodeHostWriteReceipt> {
  try {
    return await host.write(transaction);
  } catch (cause: unknown) {
    if (isOwnedNativeCursorCapabilityError(cause)) throw cause;
    throw new TerminalAppError(
      "SYTUI_APP_WRITE_FAILURE",
      "a terminal host that accepts the encoded transaction",
      describeWriteFailure(cause),
      "repair the terminal host transaction boundary before writing again",
      { cause },
    );
  }
}
