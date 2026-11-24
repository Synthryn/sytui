import type { NativeTerminalObservation } from "./host/index.ts";

/**
 * The terminal a remote color proof was made for. Once the host has proven a color depth for it,
 * the depth stays decided while this identity holds: a transient mismatch of the proof's witnesses
 * (a probe epoch moving between two reads) is not a change of terminal and must not drop the
 * depth, since each flip repaints the whole screen.
 */
const PROVEN = new WeakMap<object, string>();

function terminalIdentity(observation: NativeTerminalObservation): string {
  return JSON.stringify([
    observation.route,
    observation.columns,
    observation.rows,
    observation.colorDepth,
    observation.inputIsTerminal,
    observation.outputIsTerminal,
    observation.headless,
    observation.hostRoute,
    observation.hostRouteGeneration,
    observation.nativeSessionGeneration,
    observation.nativeRouteGeneration,
    observation.resizeGeneration,
  ]);
}

/** Whether `owner` proved a depth for the terminal `observation` describes. */
export function colorProofHolds(owner: object, observation: NativeTerminalObservation): boolean {
  return PROVEN.get(owner) === terminalIdentity(observation);
}

export function recordColorProof(owner: object, observation: NativeTerminalObservation): void {
  PROVEN.set(owner, terminalIdentity(observation));
}

/** A real signal (resize, suspend and resume, a different terminal): prove again. */
export function dropColorProof(owner: object): void {
  PROVEN.delete(owner);
}
