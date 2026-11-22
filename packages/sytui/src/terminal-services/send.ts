import { isStaleGenerationRefusal } from "../host/native-stale-generation.ts";
import type { NativeSessionHandle } from "../host/native-public-types.ts";

const WRITE_ATTEMPTS = 3;

/** The part of the native bridge a terminal sequence write needs: whichever session is current. */
export interface SequenceSessionSource {
  readonly session: Pick<NativeSessionHandle, "writeTerminalSequence"> | null;
}

export type SequenceWriteOutcome =
  | Readonly<{ readonly written: true }>
  | Readonly<{ readonly written: false; readonly available: boolean; readonly message: string }>;

/** Write through the bridge's current native session, serialized with frames. */
export async function writeSequence(
  bridge: SequenceSessionSource,
  sequence: Uint8Array,
): Promise<SequenceWriteOutcome> {
  const write = bridge.session?.writeTerminalSequence;
  if (write === undefined) {
    return Object.freeze({
      written: false,
      available: false,
      message: "terminal writes need a native physical terminal",
    });
  }
  // A resize landing while the write waits makes the session refuse it; ask again, a few
  // times at most so a terminal that keeps resizing cannot hold the caller forever.
  for (let attempt = 1; ; attempt += 1) {
    try {
      await write.call(bridge.session, sequence);
      return Object.freeze({ written: true });
    } catch (cause: unknown) {
      if (attempt < WRITE_ATTEMPTS && isStaleGenerationRefusal(cause)) continue;
      return Object.freeze({
        written: false,
        available: true,
        message: cause instanceof Error ? cause.message : "native terminal write failed",
      });
    }
  }
}
