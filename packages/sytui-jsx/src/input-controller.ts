import type { UIElement } from "./types.ts";

/** Private metadata retained for facade-owned automatic input discovery. */
export interface UIInputControllerMetadata {
  readonly controller: object;
  readonly multiline?: boolean;
}

const metadataByElement = new WeakMap<UIElement, UIInputControllerMetadata>();

/**
 * Retain a controller on an input without serializing it into scene props. The
 * facade binds it under the author's scene ID, or assigns its own when absent.
 */
export function retainInputController(
  element: UIElement,
  controller: object,
  multiline = false,
): UIElement {
  return retainInputControllerMetadata(element, controller, multiline);
}

/** Retain controller metadata even when a renderer has assigned a scene ID. */
export function retainInputControllerMetadata(
  element: UIElement,
  controller: object,
  multiline = false,
): UIElement {
  if (element.kind !== "input") throw new TypeError("input controller metadata requires an input");
  metadataByElement.set(
    element,
    Object.freeze({ controller, ...(multiline ? { multiline: true } : {}) }),
  );
  return element;
}

/** Preserve retained controller metadata when a renderer clones an input. */
export function copyInputControllerMetadata(source: UIElement, target: UIElement): UIElement {
  const metadata = metadataByElement.get(source);
  if (metadata === undefined) return target;
  metadataByElement.set(target, metadata);
  return target;
}

/** Read non-serialized input metadata while constructing the facade bindings. */
export function inputControllerMetadataFor(
  element: UIElement,
): UIInputControllerMetadata | undefined {
  return metadataByElement.get(element);
}
