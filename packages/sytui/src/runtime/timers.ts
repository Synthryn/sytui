/** The one place `src` starts clock-driven work; every other module goes through these. */

/** A started timer that can be cancelled; cancelling after it fired is a no-op. */
export interface Timer {
  cancel(): void;
}

export interface TimerOptions {
  /** Do not keep the process alive for this timer. */
  readonly unref?: boolean;
}

export function startTimer(
  callback: () => void,
  delayMs: number,
  options: TimerOptions = {},
): Timer {
  const handle = setTimeout(callback, delayMs);
  if (options.unref === true) handle.unref();
  return { cancel: () => clearTimeout(handle) };
}

// Captured at load: a test that fakes the global timers after importing SyTUI must not move the
// engine's own frame scheduling onto a clock nobody advances, or a settle waits forever.
const engineSetTimeout = setTimeout;
const engineClearTimeout = clearTimeout;

/**
 * Engine follow-up work (frame slices, pending-frame checks) on the real clock. Component timers
 * keep `startTimer` so tests can drive them with fake timers.
 */
export function startEngineTimer(
  callback: () => void,
  delayMs: number,
  options: TimerOptions = {},
): Timer {
  const handle = engineSetTimeout(callback, delayMs);
  if (options.unref === true) handle.unref();
  return { cancel: () => engineClearTimeout(handle) };
}

export function startInterval(
  callback: () => void,
  intervalMs: number,
  options: TimerOptions = {},
): Timer {
  const handle = setInterval(callback, intervalMs);
  if (options.unref === true) handle.unref();
  return { cancel: () => clearInterval(handle) };
}

/** Run `callback` after the current I/O phase, before any timer. */
export function startImmediate(callback: () => void): Timer {
  const handle = setImmediate(callback);
  return { cancel: () => clearImmediate(handle) };
}

/** Resolve after `delayMs`. */
export function sleep(delayMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    startTimer(resolve, delayMs);
  });
}
