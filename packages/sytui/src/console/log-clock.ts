import { startTimer, type Timer } from "../runtime/timers.ts";

export interface ConsoleClock {
  now(): Date;
  after(ms: number, callback: () => void): Timer;
}

/** Its timers never keep the process alive. */
export const REAL_CLOCK: ConsoleClock = {
  now: () => new Date(),
  after: (ms, callback) => startTimer(callback, ms, { unref: true }),
};
