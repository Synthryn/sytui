import { startTimer, type Timer } from "./runtime/timers.ts";

/** Past the native pending-frame window (100 ms) that follows the first frame. */
const PENDING_FRAME_CHECK_MS = 150;
/**
 * The startup proof lands on a native worker thread that may not have consumed the reply yet when
 * the host's read callback runs, so each read is followed by a short bounded re-check.
 */
const AFTER_READ_CHECK_MS: readonly number[] = [25, 250];

/**
 * Looks for the native backend upgrade without a poll: one check past the pending frame, then a
 * bounded re-check after each read (a proof reply is a read). With no reads and no pending check
 * no timer exists, so an idle app on a terminal that never upgrades never wakes.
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
