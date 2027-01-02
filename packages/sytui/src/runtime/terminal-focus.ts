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

/** How long a key press or click stands for a focus report a terminal never sent. */
const INPUT_MEANS_FOCUS_MS = 10_000;
let lastInput: number | null = null;

/** A key press or click reached the app, so the person is at this window. */
export function noteTerminalInput(): void {
  lastInput = performance.now();
}

export function typedRecently(): boolean {
  return lastInput !== null && performance.now() - lastInput < INPUT_MEANS_FOCUS_MS;
}

/** A new app starts with no report. */
export function resetTerminalFocus(): void {
  focused = null;
  lastInput = null;
}

export function onTerminalFocusChange(listener: (focused: boolean) => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
