/**
 * Tells clock-driven work that the process is about to stop (Ctrl+Z) or has continued. Listeners
 * run synchronously: nothing else runs between the notice and the stop.
 */
const listeners = new Set<(suspended: boolean) => void>();

export function onSuspensionChange(listener: (suspended: boolean) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function noteSuspension(suspended: boolean): void {
  for (const listener of listeners) listener(suspended);
}
