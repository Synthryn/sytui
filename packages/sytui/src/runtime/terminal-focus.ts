/**
 * Whether the terminal window has the focus, as its focus reports say. One app runs per process.
 * `null` until the first report: a terminal without focus reports never leaves it.
 */
let focused: boolean | null = null;
const listeners = new Set<(focused: boolean) => void>();

export function terminalFocus(): boolean | null {
  return focused;
}

export function reportTerminalFocus(value: boolean): void {
  if (value === focused) return;
  focused = value;
  for (const listener of listeners) listener(value);
}

/** A new app starts with no report. */
export function resetTerminalFocus(): void {
  focused = null;
}

export function onTerminalFocusChange(listener: (focused: boolean) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
