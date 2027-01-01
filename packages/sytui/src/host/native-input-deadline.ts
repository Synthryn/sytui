import { startImmediate } from "../runtime/timers.ts";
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
    (input !== undefined && continuesEscapeSequence(input)) ||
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
 * Whether `input` may be the rest of an escape sequence whose ESC was read earlier: it begins an
 * APC, DCS or OSC string, or is a CSI sequence with parameters that ends inside `input`. Such a
 * read is fed without first flushing an expired deadline, even when it is handled after the
 * Escape window: the event loop was late, not the terminal. The native parser then decides. A
 * string that ends is a reply; one that never ends within a second of its ESC was typed after
 * Escape, and the parser delivers the key and the held bytes then.
 */
export function continuesEscapeSequence(input: Uint8Array): boolean {
  const introducer = input[0];
  if (introducer === 0x5f || introducer === 0x50 || introducer === 0x5d) return true;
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
 * The event loop read the terminal once more. An immediate alone may run before it does, and a zero
 * timer may too: in a busy app it is due before the timers that run now are through.
 */
function terminalRead(): Promise<void> {
  return new Promise((resolve) => void startImmediate(() => void startImmediate(resolve)));
}

/**
 * A deadline that fired while the event loop was late precedes input that is already readable:
 * wait one more scheduler turn and one more read of the terminal, and return the read when it
 * settled with input. Anything else keeps its place behind the deadline. Only the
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
    // No late-continuation turn is available; the deadline keeps its place.
    return null;
  }
  try {
    return await Promise.race([
      operation.then(({ kind, value }) =>
        kind === "fulfilled" && value?.outcome === "input"
          ? Object.freeze({ kind: "fulfilled" as const, value })
          : null,
      ),
      turn.expired.then(terminalRead).then(() => null),
    ]);
  } catch {
    // The read's own rejection is surfaced by its owner; here a failed read just loses to the deadline.
    return null;
  } finally {
    turn.cancel();
  }
}
