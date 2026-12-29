/** A page number, or the gap an ellipsis stands for. */
export type PageItem = number | "start-ellipsis" | "end-ellipsis";

const range = (from: number, to: number): number[] =>
  Array.from({ length: Math.max(to - from + 1, 0) }, (_, index) => from + index);

/**
 * The first and last page and `siblingCount` pages on each side of `page`, with the gaps between.
 * A long list always gives the same number of items, so the controls do not move under the pointer.
 */
export function pageItems(page: number, pageCount: number, siblingCount: number): PageItem[] {
  const slots = 2 * siblingCount + 5;
  if (pageCount <= slots) return range(1, pageCount);
  const run = slots - 2;
  if (page <= siblingCount + 3) return [...range(1, run), "end-ellipsis", pageCount];
  if (page >= pageCount - siblingCount - 2) {
    return [1, "start-ellipsis", ...range(pageCount - run + 1, pageCount)];
  }
  const middle = range(page - siblingCount, page + siblingCount);
  return [1, "start-ellipsis", ...middle, "end-ellipsis", pageCount];
}
