import { NativeLayoutProbe, type NativeLayoutProbeStyle } from "@sytui/host-node";
import type { UIElement, UIViewport } from "./public-types.ts";

/** Native layout's placed content width of each of `targets` in `tree`, laid out in `viewport`. */
export type LayoutMeasure = (
  tree: UIElement,
  targets: readonly UIElement[],
  viewport: UIViewport,
) => ReadonlyMap<UIElement, number>;

/** One headless native session that answers `LayoutMeasure` with the app's own presentation inputs. */
export function createLayoutMeasure(style: () => NativeLayoutProbeStyle): {
  readonly measure: LayoutMeasure;
  readonly dispose: () => void;
} {
  const probe = new NativeLayoutProbe();
  return Object.freeze({
    measure: (tree, targets, viewport) => probe.measure(tree, targets, viewport, style()),
    dispose: () => probe.dispose(),
  });
}
