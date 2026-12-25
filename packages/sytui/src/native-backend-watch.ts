import { startTimer, type Timer } from "./runtime/timers.ts";

/** Past the native pending-frame window (100 ms) that follows the first frame. */
const PENDING_FRAME_CHECK_MS = 150;
/** The native worker thread may not have consumed the reply yet when the read callback runs. */
const AFTER_READ_CHECK_MS: readonly number[] = [25, 250];

/**
 * Looks for the native backend upgrade without polling: one check past the pending frame, then a
 * bounded re-check after each read (a proof reply is a read), so an idle app never wakes.
 */
export function createBackendWatch(
  check: () => void,
  settled: () => boolean,
): Readonly<{ readonly afterFirstFrame: () => void; readonly afterRead: () => void }> {
  let timer: Timer | null = null;
  const run = (step: number): void => {
    timer = null;
    check();
    const delay = AFTER_READ_CHECK_MS[step];
    if (delay !== undefined && !settled()) arm(delay, step + 1);
  };
  const arm = (delay: number, step: number): void => {
    timer = startTimer(() => run(step), delay, { unref: true });
  };
  return Object.freeze({
    afterFirstFrame: (): void => {
      timer?.cancel();
      arm(PENDING_FRAME_CHECK_MS, AFTER_READ_CHECK_MS.length);
    },
    afterRead: (): void => {
      check();
      if (timer === null && !settled()) arm(AFTER_READ_CHECK_MS[0] ?? 0, 1);
    },
  });
}

/** A proof that settles on cells changes no backend, so no commit reports it: calls `onChange` then. */
export function createCellSettleWatch(onChange: () => void): (unavailable: boolean) => void {
  let last = false;
  return (unavailable) => {
    if (unavailable === last) return;
    last = unavailable;
    onChange();
  };
}
