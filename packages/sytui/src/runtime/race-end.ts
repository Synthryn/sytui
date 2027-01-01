/** The first of `works` to settle, or `undefined` once the end came first. */
export type RaceWithEnd = <Value>(
  ...works: readonly Promise<Value>[]
) => Promise<Value | undefined>;

/**
 * Races against an `end` that usually comes once, when the app closes. `Promise.race` would leave a
 * reaction on that pending promise for every call; this waits on it once, however many races run.
 */
export function raceWithEnd(end: Promise<void>): RaceWithEnd {
  const waiting = new Set<() => void>();
  let ended = false;
  void end.then(() => {
    ended = true;
    for (const stop of waiting) stop();
    return undefined;
  });
  return async <Value>(...works: readonly Promise<Value>[]) => {
    const { promise, resolve, reject } = Promise.withResolvers<Value | undefined>();
    const stop = (): void => resolve(undefined);
    for (const work of works) void work.then(resolve).catch(reject);
    // After the end, work that has settled by now still comes first.
    if (ended) void end.then(() => undefined).then(stop);
    else waiting.add(stop);
    try {
      return await promise;
    } finally {
      waiting.delete(stop);
    }
  };
}
