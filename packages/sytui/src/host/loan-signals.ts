export const INTERRUPTS = ["SIGINT", "SIGQUIT"] as const;

export interface IgnoredInterrupts {
  /** Put the earlier listeners back, in order, while the signals stay harmless without them. */
  readonly reattach: () => void;
  /** Put the earlier listeners back and stop ignoring. */
  readonly release: () => void;
}

export const ignore = (): void => undefined;

/**
 * Ctrl+C and Ctrl+\ reach every process on the terminal: while another program has it, they are
 * that program's to handle.
 */
export function ignoreInterrupts(): IgnoredInterrupts {
  const earlier = INTERRUPTS.map((signal) => {
    const listeners = process.rawListeners(signal).filter(isSignalListener);
    process.on(signal, ignore);
    for (const listener of listeners) process.removeListener(signal, listener);
    return { signal, listeners };
  });
  let attached = false;
  const reattach = (): void => {
    if (attached) return;
    attached = true;
    for (const { signal, listeners } of earlier) {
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
