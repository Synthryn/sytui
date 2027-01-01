import { retryWhileNativeBackpressured } from "../host/native-backpressure.ts";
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
const NO_TERMINAL: SequenceWriteOutcome = Object.freeze({
  written: false,
  available: false,
  message: "terminal writes need a native physical terminal",
});
const DROPPED: SequenceWriteOutcome = Object.freeze({
  written: false,
  available: false,
  message: "the app closed before the terminal was back",
});

/** The end of a write that sets something, such as the title, which a later one of its kind sets anew. */
interface SequenceState {
  readonly kind: "progress" | "title";
  /** Where that part starts: what comes before is sent in any case. */
  readonly from: number;
}

interface BridgeWrites {
  /** Settles once the last write that waits for room is given to the session or refused for good. */
  waiting: Promise<void> | null;
  /** The newest write of each kind. */
  readonly newest: Map<SequenceState["kind"], object>;
}

const bridgeWrites = new WeakMap<SequenceSessionSource, BridgeWrites>();

/** Write through the bridge's current native session, serialized with frames. */
export function writeSequence(
  bridge: SequenceSessionSource,
  sequence: Uint8Array,
  state?: SequenceState,
): Promise<SequenceWriteOutcome> {
  const send = (): Promise<SequenceWriteOutcome> => sendSequence(bridge, sequence, state);
  return bridge.gate === undefined ? send() : bridge.gate.write(send, WRITTEN, DROPPED);
}

async function sendSequence(
  bridge: SequenceSessionSource,
  sequence: Uint8Array,
  state: SequenceState | undefined,
): Promise<SequenceWriteOutcome> {
  const writes = bridgeWrites.get(bridge) ?? { waiting: null, newest: new Map() };
  bridgeWrites.set(bridge, writes);
  const own = {};
  if (state !== undefined) writes.newest.set(state.kind, own);
  // What was set anew before its turn came is not sent any more.
  const wanted = (): Uint8Array =>
    state !== undefined && writes.newest.get(state.kind) !== own
      ? sequence.subarray(0, state.from)
      : sequence;
  // A resize landing while the write waits makes the session refuse it; ask again, a few
  // times at most so a terminal that keeps resizing cannot hold the caller forever.
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await writeInTurn(bridge, writes, wanted);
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

/**
 * Gives a write to the session at once, or after those that wait for room in the native queue: an
 * older title or copy would undo a newer one.
 */
async function writeInTurn(
  bridge: SequenceSessionSource,
  writes: BridgeWrites,
  wanted: () => Uint8Array,
): Promise<SequenceWriteOutcome> {
  let outcome = WRITTEN;
  let written: Promise<void> | undefined;
  const give = (): void => {
    const write = bridge.session?.writeTerminalSequence;
    const bytes = wanted();
    if (write === undefined) outcome = NO_TERMINAL;
    else if (bytes.byteLength > 0) written = write.call(bridge.session, bytes);
  };
  const given =
    writes.waiting === null
      ? retryWhileNativeBackpressured(give)
      : writes.waiting.then(() => retryWhileNativeBackpressured(give));
  if (given !== undefined) {
    const settled = given.catch(() => undefined);
    writes.waiting = settled;
    try {
      await given;
    } finally {
      if (writes.waiting === settled) writes.waiting = null;
    }
  }
  await written;
  return outcome;
}
