import { executionAsyncResource } from "node:async_hooks";

/** What changed the interface since the last look, while something waits for an event's effects. */
export interface UpdateWatch {
  /** Whether repeating timers made every update since the last look, and there was one. */
  onlyClocks: () => boolean;
  end: () => void;
}

/** Timers that brought an update before: one that does so again repeats. */
const clocks = new WeakSet<object>();
let watches = 0;
let clockUpdates = 0;
let otherUpdates = 0;

/** Called where an update is made, before anything else runs. Costs nothing while nobody watches. */
export function noteUpdate(): void {
  if (watches === 0) return;
  // The timer itself while its callback runs; what the callback awaits runs under another resource.
  const origin = executionAsyncResource();
  if (!("refresh" in origin)) otherUpdates += 1;
  else if (clocks.has(origin)) clockUpdates += 1;
  else {
    clocks.add(origin);
    otherUpdates += 1;
  }
}

/** A step of a clock is new work, not an effect of the event before it. */
export function watchUpdates(): UpdateWatch {
  watches += 1;
  let seenClocks = clockUpdates;
  let seenOthers = otherUpdates;
  return {
    onlyClocks: () => {
      const only = clockUpdates > seenClocks && otherUpdates === seenOthers;
      seenClocks = clockUpdates;
      seenOthers = otherUpdates;
      return only;
    },
    end: () => {
      watches -= 1;
    },
  };
}
