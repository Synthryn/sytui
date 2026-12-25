/**
 * A resize that arrives while a frame is being built waits for that frame instead of aborting it,
 * so a drag faster than one frame still draws. The newest size replaces a waiting one.
 */
import { startTimer, type Timer } from "../runtime/timers.ts";

const HOLD_LIMIT_MS = 2_000;
const building = new WeakMap<object, Promise<void>>();

/** Note the frame `owner` is building; resizes for the same owner wait for it. */
export function trackFrame<Output>(owner: object, frame: Promise<Output>): Promise<Output> {
  const settled: Promise<void> = frame.then(release, release);
  building.set(owner, settled);
  function release(): void {
    if (building.get(owner) === settled) building.delete(owner);
  }
  return frame;
}

/** Wait for the frame in progress, but never longer than the limit: a stuck frame is aborted. */
export async function holdResizeForFrame(owner: object | undefined): Promise<void> {
  const frame = owner === undefined ? undefined : building.get(owner);
  if (frame === undefined) return;
  let timer: Timer | undefined;
  const limit = new Promise<void>((resolve) => {
    timer = startTimer(resolve, HOLD_LIMIT_MS);
  });
  await Promise.race([frame, limit]);
  timer?.cancel();
}
