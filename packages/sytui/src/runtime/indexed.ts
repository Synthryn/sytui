/**
 * The element at `index` of an array, string-like or regex match whose bounds the caller has
 * already established; an index outside them is a bug there, so it throws instead of yielding
 * `undefined`. Not for collections that hold `undefined` elements.
 */
export function at<T>(items: ArrayLike<T>, index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new RangeError(`index ${index} is outside the ${items.length} elements`);
  }
  return item;
}
