import { startEngineTimer } from "./timers.ts";

/** Waits for `work`, at most `waitMs`, and says whether it settled in that time. */
export async function settlesWithin(work: Promise<unknown>, waitMs: number): Promise<boolean> {
  const { promise: expired, resolve } = Promise.withResolvers<boolean>();
  const timer = startEngineTimer(() => resolve(false), waitMs);
  try {
    return await Promise.race([work.then(() => true), expired]);
  } finally {
    timer.cancel();
  }
}
