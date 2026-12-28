import { useCallback, useLayoutEffect, useState } from "react";
import type { QueuedToast } from "react-stately";
import { onSuspensionChange } from "../../runtime/suspension.ts";

type Timer = NonNullable<QueuedToast<unknown>["timer"]>;

interface Clock {
  /** Milliseconds left when it was last started or stopped. */
  left: number;
  /** When it was started, or null while it is stopped. */
  since: number | null;
}

function stop(timer: Timer, clock: Clock): void {
  if (clock.since === null) return;
  timer.pause();
  clock.left -= performance.now() - clock.since;
  clock.since = null;
}

/**
 * Runs the timeout of every toast on screen while none is held. Each timer is started and stopped on
 * its own, so that a toast that comes or goes leaves the others running.
 */
export function useToastTimers<Content>(
  toasts: readonly QueuedToast<Content>[],
  held: boolean,
  close: (key: string) => void,
): void {
  const [clocks] = useState(() => new WeakMap<Timer, Clock>());
  const [running] = useState(() => new Set<Timer>());
  useLayoutEffect(() => {
    const wanted = new Set<Timer>();
    for (const { key, timer, timeout } of toasts) {
      if (timer === undefined || timeout === undefined) continue;
      const clock = clocks.get(timer) ?? { left: timeout, since: null };
      clocks.set(timer, clock);
      if (held) continue;
      wanted.add(timer);
      if (clock.since !== null) continue;
      // A timer stopped at its deadline never starts again.
      if (clock.left <= 0) close(key);
      else {
        timer.resume();
        clock.since = performance.now();
        running.add(timer);
      }
    }
    for (const timer of running) {
      const clock = clocks.get(timer);
      if (wanted.has(timer) || clock === undefined) continue;
      stop(timer, clock);
      running.delete(timer);
    }
  });
  // Time the process spends stopped by Ctrl+Z does not count.
  const [, setResumed] = useState(0);
  const stopAll = useCallback((): void => {
    for (const timer of running) {
      const clock = clocks.get(timer);
      if (clock !== undefined) stop(timer, clock);
    }
    running.clear();
  }, [clocks, running]);
  useLayoutEffect(() => {
    const unsubscribe = onSuspensionChange((suspended) => {
      if (suspended) stopAll();
      else setResumed((count) => count + 1);
    });
    return () => {
      unsubscribe();
      stopAll();
    };
  }, [stopAll]);
}
