/** The one place `src` starts clock-driven work; every other module goes through these. */

/** A started timer that can be cancelled; cancelling after it fired is a no-op. */
export interface Timer {
  cancel(): void;
}

export interface RestartableTimer extends Timer {
  /** Count the whole delay again from now. Cheaper than a new timer; only while it runs. */
  restart(): void;
}

export interface TimerOptions {
  /** Do not keep the process alive for this timer. */
  readonly unref?: boolean;
}

// Captured at load: a test that fakes the clock must not move the deadlines of driven timers.
const realNow = performance.now.bind(performance);

/** The timers a test can move forward, while something drives them. */
const driven = new Set<{ due: number; readonly run: () => void }>();
let drivers = 0;
let advanced = 0;

export function startTimer(
  callback: () => void,
  delayMs: number,
  options: TimerOptions = {},
): RestartableTimer {
  // A timer that does not keep the process alive watches the outside world, not the interface.
  if (drivers === 0 || options.unref === true) {
    const handle = setTimeout(callback, delayMs);
    if (options.unref === true) handle.unref();
    return { cancel: () => clearTimeout(handle), restart: () => void handle.refresh() };
  }
  const entry = {
    due: realNow() + advanced + delayMs,
    run: (): void => {
      cancel();
      callback();
    },
  };
  const handle = setTimeout(entry.run, delayMs);
  const cancel = (): void => {
    driven.delete(entry);
    clearTimeout(handle);
  };
  const restart = (): void => {
    entry.due = realNow() + advanced + delayMs;
    driven.add(entry);
    handle.refresh();
  };
  driven.add(entry);
  return { cancel, restart };
}

/**
 * Component timers started from now on still run on their own, and also fall due by the time a test
 * moves this clock forward.
 */
export interface TimerDriver {
  /**
   * Run the earliest timer due within `millis` and return the whole milliseconds that passed to
   * reach it; null when none is due.
   */
  runNext: (millis: number) => number | null;
  /** Let time pass without running anything. */
  pass: (millis: number) => void;
  release: () => void;
}

export function driveTimers(): TimerDriver {
  drivers += 1;
  let released = false;
  return {
    runNext: (millis) => {
      const now = realNow() + advanced;
      let next: { readonly due: number; readonly run: () => void } | undefined;
      for (const entry of driven) {
        if (next === undefined || entry.due < next.due) next = entry;
      }
      if (next === undefined || next.due > now + millis) return null;
      const passed = Math.min(millis, Math.max(0, Math.ceil(next.due - now)));
      advanced += passed;
      next.run();
      return passed;
    },
    pass: (millis) => {
      advanced += millis;
    },
    release: () => {
      if (released) return;
      released = true;
      drivers -= 1;
      if (drivers === 0) driven.clear();
    },
  };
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

// A native session's wake handle does not keep the process alive, so that "beforeExit" can tell
// that no work is left. These holds do it instead, until something waits for that.
const processHolds = new Set<ReturnType<typeof setTimeout>>();
let draining = 0;
// A test releases the holds too, but keeps drawing: only a run that waits to end stops its frames.
let idleWaits = 0;
let wakes = 0;

/** Keep the process alive for a native session; returns the release. */
export function holdProcess(): () => void {
  const handle = engineSetTimeout(() => undefined, 2 ** 31 - 1);
  if (draining > 0) handle.unref();
  processHolds.add(handle);
  return () => {
    engineClearTimeout(handle);
    processHolds.delete(handle);
  };
}

/** Whether a redirected run is waiting to end: animation frames would hold it open for ever. */
export function awaitingProcessIdle(): boolean {
  return idleWaits > 0;
}

/** Stop native sessions from keeping the process alive until the returned call. */
export function releaseSessionHolds(): () => void {
  draining += 1;
  for (const handle of processHolds) handle.unref();
  return () => {
    draining -= 1;
    if (draining === 0) for (const handle of processHolds) handle.ref();
  };
}

/** A native session woke: it may still change the screen. */
export function noteNativeWake(): void {
  wakes += 1;
}

const WAKE_SETTLE_MS = 100;

/**
 * Bun emits no "beforeExit" while a top-level `await` is pending and does not list what the process
 * holds, so other pending work cannot be seen there: only the native sessions are waited for.
 */
function whenSessionsQuiet(idle: () => void): Timer {
  let seen = -1;
  const timer = startInterval(() => {
    if (seen !== wakes) {
      seen = wakes;
      return;
    }
    timer.cancel();
    idle();
  }, WAKE_SETTLE_MS);
  return timer;
}

/** Run `idle` once no work is left in the process but native sessions that stay quiet. */
export function whenProcessIdle(idle: () => void): Timer {
  if (process.versions["bun"] !== undefined) return whenSessionsQuiet(idle);
  const release = releaseSessionHolds();
  idleWaits += 1;
  let seen = -1;
  let done = false;
  const cancel = () => {
    if (done) return;
    done = true;
    process.off("beforeExit", onBeforeExit);
    idleWaits -= 1;
    release();
  };
  const onBeforeExit = () => {
    if (seen === wakes) {
      cancel();
      idle();
      return;
    }
    seen = wakes;
    // A frame in the native worker announces itself with a wake: wait for it.
    engineSetTimeout(() => undefined, WAKE_SETTLE_MS);
  };
  process.on("beforeExit", onBeforeExit);
  return { cancel };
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
