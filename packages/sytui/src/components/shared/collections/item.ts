import {
  Fragment,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import type { Key } from "react-stately";
import { logEvent } from "../../../logging.ts";
import { isProduction } from "../../../env/env.ts";
import { Header } from "./header.ts";
import { invalidationOf, shouldInvalidateFor } from "./invalidation.ts";
import {
  childrenOf,
  resolveCollectionChildren,
  wrapRenderer,
} from "./resolve-children.ts";

/** What the builder passes every `getCollectionNode`: the state hook's `suppressTextValueWarning`. */
export interface CollectionContext {
  suppressTextValueWarning?: boolean | undefined;
}

/**
 * What a `getCollectionNode` generator yields and the react-stately builder turns into a
 * node: either a finished node (`type` + `key`) or a pointer the builder keeps expanding
 * (`element`, or `value` + `renderer` for one item of a dynamic collection).
 */
export interface PartialNode {
  type?: string | undefined;
  key?: Key | null | undefined;
  value?: unknown;
  index?: number | undefined;
  element?: ReactNode;
  renderer?: ((item: never) => ReactElement | null) | undefined;
  props?: unknown;
  /** The node's own content: an item's `children`, a section's `Header` element. */
  rendered?: unknown;
  textValue?: string | undefined;
  "aria-label"?: string | undefined;
  hasChildNodes?: boolean | undefined;
  childNodes?: (() => Iterable<PartialNode>) | undefined;
  shouldInvalidate?: ((context: unknown) => boolean) | undefined;
}

/** The static the builder looks for on an element type. */
export interface CollectionNodeStatic<Props = never> {
  getCollectionNode: (
    props: Props,
    context?: CollectionContext,
  ) => Generator<PartialNode, void, unknown>;
}

/**
 * Makes `component` a collection element type: `node` turns the element's props into the
 * node it stands for. The collection component renders the node later, so the component
 * itself is never called by the builder. `dependencies` invalidation is applied here.
 */
export function defineCollectionItem<
  Component extends object,
  Props extends object,
>(
  component: Component,
  node: (props: Props, context: CollectionContext) => PartialNode,
): Component & CollectionNodeStatic<Props> {
  return Object.assign(component, {
    *getCollectionNode(props: Props, context: CollectionContext = {}) {
      yield {
        shouldInvalidate: shouldInvalidateFor(props),
        ...node(props, context),
      };
    },
  });
}

/**
 * For a wrapper that needs hooks and so cannot be expanded by `resolveCollectionChildren`:
 * `Wrapper = asCollectionItem(Wrapper, ListBoxItem)` makes the builder read the wrapper's own
 * props as `ListBoxItem` props. Returns `component`.
 */
export function asCollectionItem<Component extends object>(
  component: Component,
  base: CollectionNodeStatic,
): Component & CollectionNodeStatic {
  return Object.assign(component, {
    getCollectionNode: base.getCollectionNode,
  });
}

/** The props every item node reads: the RAC `id`, `textValue` and `aria-label`. */
export interface ItemNodeProps {
  id?: Key | undefined;
  textValue?: string | undefined;
  "aria-label"?: string | undefined;
  children?: unknown;
}

/** RAC: `textValue`, else string children, else `aria-label`, else empty. */
export function textValueOf(props: ItemNodeProps): string {
  if (props.textValue !== undefined && props.textValue !== "")
    return props.textValue;
  if (typeof props.children === "string" && props.children !== "")
    return props.children;
  return props["aria-label"] ?? "";
}

const warned = new WeakSet<object>();

/**
 * The node of a leaf item. Without text (`textValue`, string children or `aria-label`) typeahead
 * cannot match it, which is logged once (`SYTUI_LOG`) unless `suppressTextValueWarning` is set.
 */
export function itemNode(
  props: ItemNodeProps,
  context: CollectionContext,
): PartialNode {
  const textValue = textValueOf(props);
  if (
    textValue === "" &&
    context.suppressTextValueWarning !== true &&
    !isProduction() &&
    !warned.has(props)
  ) {
    warned.add(props);
    logEvent("warn", "sytui.collection.text-value-missing", {
      id: props.id === undefined ? null : String(props.id),
    });
  }
  return {
    type: "item",
    key: props.id,
    props,
    rendered: props.children,
    textValue,
    "aria-label": props["aria-label"],
    hasChildNodes: false,
  };
}

/** Appends the elements of `children` to `out`, looking through arrays and fragments. */
export function flattenChildren(
  children: unknown,
  out: ReactElement[] = [],
): ReactElement[] {
  if (Array.isArray(children)) {
    for (const child of children) flattenChildren(child, out);
  } else if (isValidElement(children)) {
    if (children.type === Fragment) flattenChildren(childrenOf(children), out);
    else out.push(children);
  }
  return out;
}

/** What `Section` and `Collection` read: static children, or `items` with a render function. */
export interface DynamicChildrenProps {
  children?: ReactNode | ((item: never) => ReactNode);
  items?: Iterable<unknown> | undefined;
}

/** The partial nodes of static or dynamic children, in the shape the builder expands. */
export function* childPartials(
  props: DynamicChildrenProps,
  elements: readonly ReactElement[],
  type: string | undefined,
  placeholderKeys: boolean,
): Generator<PartialNode> {
  const { children, items } = props;
  if (typeof children === "function") {
    if (items === undefined)
      throw new Error(
        "props.children was a function but props.items is missing",
      );
    const renderer = wrapRenderer(children, invalidationOf(props));
    let index = 0;
    for (const item of items) {
      // Without a placeholder the builder derives a key from the item and throws when it has no
      // `id`, though the item element may set one; the placeholder never reaches a node.
      yield {
        type,
        value: item,
        renderer,
        ...(placeholderKeys ? { key: `$item.${String(index)}` } : {}),
      };
      index += 1;
    }
  } else {
    for (const element of elements) yield { type, element };
  }
}

/** The collection elements among static children (none for a render function), wrappers expanded. */
function staticElements(props: DynamicChildrenProps): ReactElement[] {
  return typeof props.children === "function"
    ? []
    : flattenChildren(
        resolveCollectionChildren(props.children, invalidationOf(props)),
      );
}
export interface SectionNodeProps extends DynamicChildrenProps {
  id?: Key | undefined;
  "aria-label"?: string | undefined;
}

/**
 * The node of a section: its first `Header` child becomes `rendered`, the other children (static
 * elements, or `items` with a render function) become item child nodes.
 */
export function sectionNode(props: SectionNodeProps): PartialNode {
  const elements = staticElements(props);
  const header = elements.find((element) => element.type === Header);
  return {
    type: "section",
    key: props.id,
    props,
    hasChildNodes: true,
    "aria-label": props["aria-label"],
    rendered: header,
    *childNodes() {
      yield* childPartials(
        props,
        elements.filter((element) => element !== header),
        "item",
        false,
      );
    },
  };
}

/** Props of `Collection`: `items` with a render function, or static children. */
export interface CollectionProps<Item> {
  items?: Iterable<Item> | undefined;
  children?: ReactNode | ((item: Item) => ReactNode);
}

function CollectionComponent<Item>(_props: CollectionProps<Item>): null {
  return null;
}

/**
 * RAC `<Collection items>`: a fragment-like wrapper that lets a collection (or a section after its
 * `Header`) hold dynamic items next to static ones. Only meaningful as a collection child.
 */
export const Collection = Object.assign(CollectionComponent, {
  *getCollectionNode(props: CollectionProps<never>) {
    yield* childPartials(props, staticElements(props), undefined, true);
  },
});
