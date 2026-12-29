import type { NativeInteractionEvidence } from "./native-interaction-evidence.ts";

/** Runs what waits for the layout of a frame; true when that changed the tree the frame shows. */
export type RenderLayoutEffects = (
  geometry: NativeInteractionEvidence["commit"]["geometry"],
) => boolean;

const LAYOUT_EFFECTS = new WeakMap<object, RenderLayoutEffects>();

/** Runs `effects` with the layout of each rendered frame before the frame is written. */
export function bindRenderLayoutEffects(host: object, effects: RenderLayoutEffects): void {
  LAYOUT_EFFECTS.set(host, effects);
}

export function runRenderLayoutEffects(host: object, evidence: NativeInteractionEvidence): boolean {
  return LAYOUT_EFFECTS.get(host)?.(evidence.commit.geometry) ?? false;
}
