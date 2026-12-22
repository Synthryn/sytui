import type { NativeTerminalObservation } from "./host/index.ts";

/**
 * The terminal each owner proved a color depth for. The depth stays decided while this identity
 * holds: a proof witness that moves between two reads is not a new terminal, and dropping the depth
 * would repaint the whole screen.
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

export function colorProofHolds(owner: object, observation: NativeTerminalObservation): boolean {
  return PROVEN.get(owner) === terminalIdentity(observation);
}

export function recordColorProof(owner: object, observation: NativeTerminalObservation): void {
  PROVEN.set(owner, terminalIdentity(observation));
}

export function dropColorProof(owner: object): void {
  PROVEN.delete(owner);
}
