/** Adds `items` to the end of `list`. Spread into a call, a very long list overflows the stack. */
export function append<Item>(list: Item[], items: readonly Item[]): void {
  for (const item of items) list.push(item);
}
