import {
  NativeLayoutProbe,
  type NativeLayoutProbeRole,
  type NativeLayoutProbeStyle,
} from "@sytui/host-node";
import type { UIElement, UIViewport } from "./public-types.ts";

/** Native layout's placed content width of each of `targets` in `tree`, laid out in `viewport`. */
export type LayoutMeasure = (
  tree: UIElement,
  targets: readonly UIElement[],
  viewport: UIViewport,
  role?: NativeLayoutProbeRole,
) => ReadonlyMap<UIElement, number>;

type BoundMeasure = (
  tree: UIElement,
  targets: readonly UIElement[],
  role?: NativeLayoutProbeRole,
) => ReadonlyMap<UIElement, number>;
const bound = new WeakMap<LayoutMeasure, Map<string, BoundMeasure>>();

/** Viewport sizes kept bound per measure; the settle cache evicts the same number of sizes. */
export const MAX_BOUND_VIEWPORTS = 4;

/**
 * `measure` fixed to `viewport`. The same function comes back for the same measure and viewport
 * size, because the viewport settle cache is keyed by the function's identity. Only the
 * `MAX_BOUND_VIEWPORTS` most recently used sizes per measure are kept.
 */
export function bindLayoutMeasure(measure: LayoutMeasure, viewport: UIViewport): BoundMeasure {
  const key = `${String(viewport.columns)}x${String(viewport.rows)}`;
  let sizes = bound.get(measure);
  if (sizes === undefined) bound.set(measure, (sizes = new Map<string, BoundMeasure>()));
  let fn = sizes.get(key);
  if (fn === undefined) {
    fn = (tree, targets, role) => measure(tree, targets, viewport, role);
    if (sizes.size >= MAX_BOUND_VIEWPORTS) {
      const oldest = sizes.keys().next();
      if (!oldest.done) sizes.delete(oldest.value);
    }
  } else {
    sizes.delete(key);
  }
  sizes.set(key, fn);
  return fn;
}

/** One headless native session that answers `LayoutMeasure` with the app's own presentation inputs. */
export function createLayoutMeasure(style: () => NativeLayoutProbeStyle): {
  readonly measure: LayoutMeasure;
  readonly dispose: () => void;
} {
  const probe = new NativeLayoutProbe();
  return Object.freeze({
    measure: (tree, targets, viewport, role) =>
      probe.measure(tree, targets, viewport, style(), role),
    dispose: () => probe.dispose(),
  });
}
