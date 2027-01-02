export const INTERRUPTS = ["SIGINT", "SIGQUIT"] as const;

export interface IgnoredInterrupts {
  /** Put the earlier listeners back, in order, while the signals stay harmless without them. */
  readonly reattach: () => void;
  /** Put the earlier listeners back and stop ignoring. */
  readonly release: () => void;
}

export const ignore = (): void => undefined;

/** What the loans under way took off the process and will put back. */
const takenOff = new Set<{
  readonly signal: string;
  readonly listeners: NodeJS.SignalsListener[];
}>();

/** An app that ends while another has lent the terminal: its listener is not put back. */
export function forgetListener(signal: string, listener: unknown): void {
  for (const taken of takenOff) {
    if (taken.signal !== signal) continue;
    const at = taken.listeners.findIndex((candidate) => candidate === listener);
    if (at >= 0) taken.listeners.splice(at, 1);
  }
}

/**
 * Ctrl+C and Ctrl+\ reach every process on the terminal: while another program has it, they are
 * that program's to handle.
 */
export function ignoreInterrupts(): IgnoredInterrupts {
  const earlier = INTERRUPTS.map((signal) => {
    const listeners = process.rawListeners(signal).filter(isSignalListener);
    process.on(signal, ignore);
    for (const listener of listeners) process.removeListener(signal, listener);
    const taken = { signal, listeners };
    takenOff.add(taken);
    return taken;
  });
  let attached = false;
  const reattach = (): void => {
    if (attached) return;
    attached = true;
    for (const taken of earlier) {
      const { signal, listeners } = taken;
      takenOff.delete(taken);
      for (const listener of listeners) process.on(signal, listener);
    }
  };
  return Object.freeze({
    reattach,
    release(): void {
      reattach();
      for (const { signal } of earlier) process.removeListener(signal, ignore);
    },
  });
}

function isSignalListener(listener: unknown): listener is NodeJS.SignalsListener {
  return typeof listener === "function";
}
