import type { SytuiApp } from "./facade-types.ts";
import { attachNativeFacade } from "./native-facade-lifecycle.ts";
import { createNativeFacadeBridge } from "./native-facade.ts";
import type { AppSource, UIElement, UIViewport } from "./public-types.ts";

export function attachNativeBridge<State>(
  app: SytuiApp<State>,
  source: AppSource<State>,
  viewport: UIViewport,
  rootProvider: () => UIElement | null,
): SytuiApp<State> {
  return attachNativeFacade(app, createNativeFacadeBridge({ source, viewport, rootProvider }));
}
