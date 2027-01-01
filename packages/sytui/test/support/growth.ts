const SHORT = 2000;
const TIMES = 16;

/**
 * How many times as long `work` takes on an input 16 times as long: about 16 where the time is in
 * proportion to the length, about 256 where it is quadratic. Only the two lengths are compared,
 * each by its quickest run, so neither a slow machine nor a pause changes the answer much.
 */
export function growth(input: (length: number) => string, work: (text: string) => unknown): number {
  const short = input(SHORT);
  const long = input(SHORT * TIMES);
  let shortest = Number.POSITIVE_INFINITY;
  let longest = Number.POSITIVE_INFINITY;
  for (let round = 0; round < 5; round += 1) {
    for (let run = 0; run < 20; run += 1) shortest = Math.min(shortest, timeOf(work, short));
    longest = Math.min(longest, timeOf(work, long));
    if (longest < 2 * TIMES * shortest) break;
  }
  return longest / shortest;
}

/** Halfway between the two, on the scale of factors. */
export const LINEAR = 64;

/** `part` over and over, `length` characters in all. */
export function repeated(part: string): (length: number) => string {
  return (length) => part.repeat(Math.ceil(length / part.length)).slice(0, length);
}

function timeOf(work: (text: string) => unknown, text: string): number {
  const start = performance.now();
  work(text);
  return performance.now() - start;
}
