import type { NativeInputDeadline, NodeTerminalNativeInputIngress } from "./host-node-contracts.ts";

export interface NativeInputDeadlineState {
  generation: string | null;
  atMs: number | null;
  origin?: string;
  startedAtMs?: number;
}

export interface InputDeadlineTimer {
  readonly expired: Promise<void>;
  readonly cancel: () => void;
}

export function clearNativeInputDeadline(state: NativeInputDeadlineState): void {
  state.generation = null;
  state.atMs = null;
  delete state.startedAtMs;
  delete state.origin;
}

export function nativeInputDeadlineExpired(
  state: NativeInputDeadlineState,
  ingress: NodeTerminalNativeInputIngress,
  timestamp: number,
  canContinue: () => boolean,
  input?: Uint8Array,
): boolean {
  if (
    (input !== undefined && completesEscapeSequence(input)) ||
    ingress.pendingDeadline === undefined ||
    state.generation === null ||
    state.atMs === null ||
    timestamp < state.atMs ||
    !canContinue()
  ) {
    return false;
  }
  const deadline = ingress.pendingDeadline();
  return deadline.pending && deadline.generation === state.generation;
}

/**
 * Whether `input` starts with the rest of an escape sequence whose ESC was read earlier and that
 * ends inside `input`: a terminated APC, DCS or OSC string, or a CSI sequence with parameters.
 * Such a read continues a pending ESC even when it is handled after the Escape window: the event
 * loop was late, not the terminal. Typing after an Escape key press has neither shape. Mirrors
 * `completes_escape_sequence` in the native parser.
 */
export function completesEscapeSequence(input: Uint8Array): boolean {
  const introducer = input[0];
  if (introducer === 0x5f || introducer === 0x50 || introducer === 0x5d) {
    for (let index = 1; index < input.byteLength; index += 1) {
      if (input[index] === 0x1b) return input[index + 1] === 0x5c;
      if (input[index] === 0x07 && introducer === 0x5d) return true;
    }
    return false;
  }
  if (introducer !== 0x5b) return false;
  let index = 1;
  while (inRange(input[index], 0x30, 0x3f)) index += 1;
  if (index === 1) return false;
  while (inRange(input[index], 0x20, 0x2f)) index += 1;
  return inRange(input[index], 0x40, 0x7e);
}

function inRange(byte: number | undefined, low: number, high: number): boolean {
  return byte !== undefined && byte >= low && byte <= high;
}

export function refreshNativeInputDeadline(
  state: NativeInputDeadlineState,
  ingress: NodeTerminalNativeInputIngress,
  timestamp: number,
): void {
  if (ingress.pendingDeadline === undefined) return;
  const deadline: NativeInputDeadline = ingress.pendingDeadline();
  if (!deadline.pending) {
    clearNativeInputDeadline(state);
    return;
  }
  if (state.origin !== deadline.origin) state.startedAtMs = timestamp;
  state.origin = deadline.origin;
  state.generation = deadline.generation;
  state.atMs = (state.startedAtMs ?? timestamp) + deadline.timeoutMs;
}

type Fulfilled<Value> = Readonly<{ kind: "fulfilled"; value: Value }>;

/**
 * A deadline that fired while the event loop was late precedes input that is already readable:
 * wait one more scheduler turn (a zero timer runs after the next I/O poll) and return the read
 * when it settled with input. Anything else keeps its place behind the deadline. Only the
 * native parser joins such a late continuation; the host parser flushes by timestamp.
 */
export async function settledInput<Value extends Readonly<{ outcome: string }>>(
  operation: Promise<Readonly<{ kind: string; value?: Value }>>,
  createTurn: () => InputDeadlineTimer,
): Promise<Fulfilled<Value> | null> {
  let turn: InputDeadlineTimer;
  try {
    turn = createTurn();
  } catch {
    return null;
  }
  try {
    return await Promise.race([
      operation.then(({ kind, value }) =>
        kind === "fulfilled" && value?.outcome === "input"
          ? Object.freeze({ kind: "fulfilled" as const, value })
          : null,
      ),
      turn.expired.then(() => null),
    ]);
  } catch {
    return null;
  } finally {
    turn.cancel();
  }
}
