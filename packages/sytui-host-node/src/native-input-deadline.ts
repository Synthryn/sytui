import type { NativeInputDeadline, NodeTerminalNativeInputIngress } from "./host-node-contracts.ts";

export interface NativeInputDeadlineState {
  generation: string | null;
  atMs: number | null;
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
}

export function nativeInputDeadlineExpired(
  state: NativeInputDeadlineState,
  ingress: NodeTerminalNativeInputIngress,
  timestamp: number,
  canContinue: () => boolean,
): boolean {
  if (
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
  state.startedAtMs ??= timestamp;
  state.generation = deadline.generation;
  state.atMs = state.startedAtMs + deadline.timeoutMs;
}
