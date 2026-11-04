import type { ContractResult } from "@sytui/spec";

import { resolveViewportElement } from "./elements.ts";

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

export { resolveViewportTree } from "./elements.ts";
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

export function resolveViewportElementWithNativeAdmission(
  element: UIElement,
  viewport: UIViewport,
  admission: NativeSurfaceAdmission | undefined,
  textWrap?: TextWrapProvider,
): UIElement {
  return resolveViewportElement(element, createRenderContext(viewport, admission, textWrap));
}

export { retainDefaultTextSelection, copyDefaultTextSelection } from "./text-selection-intent.ts";

export {
  sameSelectionPresentationFrame,
  type SelectionPresentationFrame,
} from "./selection-presentation.ts";
