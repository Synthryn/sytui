const WIDTH_WATCHES = new WeakSet<object>();

/**
 * An `onLayoutChange` handler that reads nothing but the width of the content box. It is called only
 * when that changed, so a scroll past hundreds of such elements costs nothing for each.
 */
export function onWidth(
  report: (width: number) => void,
): (event: { readonly contentRect: { readonly width: number } }) => void {
  const handler = (event: { readonly contentRect: { readonly width: number } }): void =>
    report(event.contentRect.width);
  WIDTH_WATCHES.add(handler);
  return handler;
}

export const isWidthWatch = (handler: object): boolean => WIDTH_WATCHES.has(handler);
