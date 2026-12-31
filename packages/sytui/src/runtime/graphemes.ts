let segmenter: Intl.Segmenter | undefined;

// Constructing an Intl.Segmenter loads ICU data (milliseconds); defer it to the first text input.
export function graphemeSegmenter(): Intl.Segmenter {
  segmenter ??= new Intl.Segmenter("en", { granularity: "grapheme" });
  return segmenter;
}

/** How many characters a person sees start in the first `units` UTF-16 units of `value`. */
export function graphemeCount(value: string, units = value.length): number {
  if (/^[ -~]*$/u.test(value)) return Math.min(units, value.length);
  let count = 0;
  for (const { index } of graphemeSegmenter().segment(value)) {
    if (index >= units) break;
    count += 1;
  }
  return count;
}
