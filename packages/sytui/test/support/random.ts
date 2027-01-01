/** Deterministic numbers in [0, 1), so a failing walk replays. */
export function numbers(start: number): () => number {
  let seed = start;
  return () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return seed / 4_294_967_296;
  };
}
