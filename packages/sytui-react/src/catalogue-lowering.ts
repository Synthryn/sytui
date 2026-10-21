import {
  createViewportElement,
  resolveViewportElement,
  type UIActionHandler,
  type UIElement,
} from "@sytui/jsx";
import {
  copyElementMetadata,
  hasViewportElementFactory,
} from "@sytui/jsx/_internal/semantic-projection";
import {
  nativeProps,
  replaceProps,
  retainActions,
  type ReactActionResolver,
  type ReactActionState,
} from "./host-actions.ts";
import { isPropArray } from "./host-props.ts";

export interface CatalogueLoweringState {
  readonly nativeNodes: Map<string, ReactActionState>;
  readonly catalogue: { readonly onAction: UIActionHandler | undefined } | undefined;
  readonly replacements?: ReadonlyMap<UIElement, readonly UIElement[]>;
}

/** Lower native output without losing controller, viewport, lifecycle or paint metadata. */
export function lowerCatalogueElement(
  native: UIElement,
  host: CatalogueLoweringState,
  resolveAction: ReactActionResolver,
  boundaries: ReadonlySet<UIElement>,
  path: string,
  key = native.key,
): UIElement {
  if (boundaries.has(native)) return native;
  let state = host.nativeNodes.get(path);
  if (state === undefined) {
    state = { props: new Map(), actionOwners: new Map(), onAction: undefined };
    host.nativeNodes.set(path, state);
  }
  replaceProps(
    state,
    {
      ...native.props,
      onAction:
        isPropArray(native.props.bindings) && native.props.bindings.length > 0
          ? host.catalogue?.onAction
          : undefined,
    },
    true,
  );
  const children = native.children.flatMap(
    (child, index) =>
      host.replacements?.get(child) ?? [
        lowerCatalogueElement(
          child,
          host,
          resolveAction,
          boundaries,
          `${path}/${child.key ?? index}`,
        ),
      ],
  );
  const element = retainActions(
    copyElementMetadata(
      native,
      Object.freeze({
        ...native,
        props: Object.freeze(nativeProps(state, resolveAction)),
        children: Object.freeze(children),
        key,
      }),
    ),
    state,
    resolveAction,
  );
  if (!hasViewportElementFactory(native)) return element;
  // A viewport result is a fresh native tree, not just a clone of its fallback.
  return createViewportElement(
    (context) => {
      const resolved = resolveViewportElement(native, context);
      if (resolved === native) return element;
      return lowerCatalogueElement(
        resolved,
        host,
        (owner, handler, disabled) => resolveAction(owner, handler, disabled ?? false),
        boundaries,
        path,
        key,
      );
    },
    undefined,
    key,
    element,
  );
}
