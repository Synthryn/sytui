import { isStaleGenerationRefusal } from "../host/native-stale-generation.ts";
import type { NativeSessionHandle } from "../host/native-public-types.ts";

const WRITE_ATTEMPTS = 3;

/** Holds a write back while another program has the terminal. */
interface TerminalWriteGate {
  /** Another program has the terminal. */
  readonly lent: boolean;
  write<Outcome>(
    send: () => Promise<Outcome>,
    accepted: Outcome,
    dropped: Outcome,
  ): Promise<Outcome>;
}

/** The part of the native bridge a terminal sequence write needs: whichever session is current. */
export interface SequenceSessionSource {
  readonly session: Pick<NativeSessionHandle, "writeTerminalSequence"> | null;
  readonly gate?: TerminalWriteGate | undefined;
}

export type SequenceWriteOutcome =
  | Readonly<{ readonly written: true }>
  | Readonly<{ readonly written: false; readonly available: boolean; readonly message: string }>;

const WRITTEN: SequenceWriteOutcome = Object.freeze({ written: true });
const DROPPED: SequenceWriteOutcome = Object.freeze({
  written: false,
  available: false,
  message: "the app closed before the terminal was back",
});

/** Write through the bridge's current native session, serialized with frames. */
export function writeSequence(
  bridge: SequenceSessionSource,
  sequence: Uint8Array,
): Promise<SequenceWriteOutcome> {
  const send = (): Promise<SequenceWriteOutcome> => sendSequence(bridge, sequence);
  return bridge.gate === undefined ? send() : bridge.gate.write(send, WRITTEN, DROPPED);
}

async function sendSequence(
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
      return WRITTEN;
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
