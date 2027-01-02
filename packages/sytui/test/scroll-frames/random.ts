import { numbers } from "../support/random.ts";

/** Choices that a seed repeats. */
export interface Random {
  /** A whole number from `from` up to and with `to`. */
  readonly within: (from: number, to: number) => number;
  readonly chance: (percent: number) => boolean;
  readonly pick: <Item>(items: readonly Item[]) => Item | undefined;
}

export function createRandom(seed: number): Random {
  const next = numbers(seed);
  // The first numbers of near seeds are near each other.
  for (let skip = 0; skip < 8; skip += 1) next();
  const within = (from: number, to: number): number => from + Math.floor(next() * (to - from + 1));
  return {
    within,
    chance: (percent) => next() * 100 < percent,
    pick: (items) => items[within(0, items.length - 1)],
  };
}
