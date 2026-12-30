import { useState } from "react";

/**
 * How often the reader asked for more of `source`, and the call that asks once more. A source that
 * only grew keeps the count; another one starts again.
 */
export function useOpened(source: string): readonly [number, () => void] {
  const [opened, setOpened] = useState({ source: "", count: 0 });
  // `===` on slices compares in bulk; `startsWith` goes character by character.
  const count =
    opened.count > 0 && source.slice(0, opened.source.length) === opened.source ? opened.count : 0;
  return [count, () => setOpened({ source, count: count + 1 })];
}
