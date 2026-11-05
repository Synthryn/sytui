import type { ContractResult } from "@sytui/spec";

import { resolveViewportTree, resolveViewportTreeSettled, type ViewportLayoutMeasure } from "./elements.ts";

import {
  createRenderContext,
  withNativeAdmission,
  type NativeSurfaceAdmission,
} from "./native-admission.ts";
import {
  lowerSemanticTreeWithMetadata,
  type SemanticProjection,
  type SemanticProjectionOptions,
} from "./semantic.ts";
import type { TextWrapProvider } from "./text-wrap.ts";
import type { UIElement, UIViewport } from "./types.ts";

export { resolveViewportTree, resolveViewportTreeSettled } from "./elements.ts";
export type { ViewportLayoutMeasure } from "./elements.ts";
export { collectSceneNodeIds } from "./semantic-identifiers.ts";

export {
  copyElementMetadata,
  hasViewportElementFactory,
  hasNormalizedElementProps,
  retainElementHostBoundary,
  isElementHostBoundary,
} from "./elements.ts";

export {
  copyOverlayInvokerMetadata,
  overlayInvokerMetadataFor,
  retainOverlayInvokerMetadata,
} from "./overlay-invoker-metadata.ts";
export type { UIOverlayInvokerMetadata } from "./overlay-invoker-metadata.ts";

export type { NativeSurfaceAdmission } from "./native-admission.ts";

export function projectSemanticWithNativeAdmission(
  element: UIElement,
  options: SemanticProjectionOptions,
  admission: NativeSurfaceAdmission | undefined,
): ContractResult<SemanticProjection> {
  return lowerSemanticTreeWithMetadata(element, withNativeAdmission(options, admission));
}

/**
 * Resolve every viewport factory as a frame would. With `measure`, factories lay out at the width
 * the renderer's layout placed for them rather than at the frame width.
 */
export function resolveViewportTreeWithNativeAdmission(
  element: UIElement,
  viewport: UIViewport,
  admission: NativeSurfaceAdmission | undefined,
  textWrap?: TextWrapProvider,
  measure?: ViewportLayoutMeasure,
): UIElement {
  const context = createRenderContext(viewport, admission, textWrap);
  return measure === undefined
    ? resolveViewportTree(element, context)
    : resolveViewportTreeSettled(element, context, measure);
}

export { retainDefaultTextSelection, copyDefaultTextSelection } from "./text-selection-intent.ts";

export {
  sameSelectionPresentationFrame,
  type SelectionPresentationFrame,
} from "./selection-presentation.ts";
