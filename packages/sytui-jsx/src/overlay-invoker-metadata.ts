import type { SceneNode } from "@sytui/spec";
import { identifierValue } from "./semantic-identifiers.ts";
import type { UIElement, UIKey } from "./types.ts";

/** Non-serialized invoker data retained on UI-authored overlay elements. */
export interface UIOverlayInvokerMetadata {
  readonly invokerId: UIKey;
  readonly generatedRelationship: boolean;
}

export interface SemanticOverlayInvoker {
  readonly invokerId: string;
  readonly generatedRelationship: boolean;
}

const metadataByElement = new WeakMap<UIElement, UIOverlayInvokerMetadata>();

export function retainOverlayInvokerMetadata(
  element: UIElement,
  metadata: UIOverlayInvokerMetadata,
): UIElement {
  if (element.kind !== "overlay") {
    throw new TypeError("overlay invoker metadata requires an overlay");
  }
  metadataByElement.set(element, Object.freeze({ ...metadata }));
  return element;
}

export function copyOverlayInvokerMetadata(source: UIElement, target: UIElement): UIElement {
  if (metadataByElement.has(target)) return target;
  const metadata = metadataByElement.get(source);
  if (metadata === undefined) return target;
  metadataByElement.set(target, metadata);
  return target;
}

export function overlayInvokerMetadataFor(
  element: UIElement,
): UIOverlayInvokerMetadata | undefined {
  return metadataByElement.get(element);
}

export function semanticOverlayInvokerFor(element: UIElement): SemanticOverlayInvoker | undefined {
  const metadata = overlayInvokerMetadataFor(element);
  return metadata === undefined
    ? undefined
    : Object.freeze({
        generatedRelationship: metadata.generatedRelationship,
        invokerId: identifierValue(metadata.invokerId, "invoker ID"),
      });
}

export function pruneDanglingGeneratedInvokerRelationships(
  invokers: ReadonlyMap<string, SemanticOverlayInvoker>,
  targetIdentities: ReadonlyMap<string, string>,
  draftsByHostIdentity: ReadonlyMap<string, { node: SceneNode }>,
): void {
  for (const [overlayId, invoker] of invokers) {
    if (!invoker.generatedRelationship || targetIdentities.has(invoker.invokerId)) continue;
    const hostIdentity = targetIdentities.get(overlayId);
    const draft = hostIdentity === undefined ? undefined : draftsByHostIdentity.get(hostIdentity);
    const semantics = draft?.node.semantics;
    if (draft === undefined || semantics === null || semantics === undefined) continue;
    const relationships = semantics.relationships.filter(
      (relationship) => relationship !== invoker.invokerId,
    );
    if (relationships.length === semantics.relationships.length) continue;
    draft.node = Object.freeze({
      ...draft.node,
      semantics: Object.freeze({ ...semantics, relationships: Object.freeze(relationships) }),
    });
  }
}
