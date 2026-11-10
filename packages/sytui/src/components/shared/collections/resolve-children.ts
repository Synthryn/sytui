import * as React from "react";
import { Fragment, cloneElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { stampElement, type Invalidation } from "./invalidation.ts";

const MEMO = Symbol.for("react.memo");
const FORWARD_REF = Symbol.for("react.forward_ref");
const HOOKS = "H";
const INTERNALS = "__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE";

/** Whether `type` carries the static `getCollectionNode` the collection builder calls. */
export function hasCollectionNode(type: unknown): boolean {
  return (
    (typeof type === "function" || (typeof type === "object" && type !== null)) &&
    "getCollectionNode" in type &&
    typeof type.getCollectionNode === "function"
  );
}

function nameOf(type: unknown): string {
  if (typeof type === "string") return type;
  if (typeof type === "function" && type.name !== "") return type.name;
  return "Component";
}

/**
 * Calls `call` with React's hook dispatcher removed, so a hook inside it throws instead of
 * silently registering on the component whose render is running the builder. A React without
 * the dispatcher slot runs the call as is.
 */
function withoutHooks<Result>(call: () => Result): Result {
  const slot: unknown = Reflect.get(React, INTERNALS);
  if (typeof slot !== "object" || slot === null || !(HOOKS in slot)) return call();
  const saved: unknown = Reflect.get(slot, HOOKS);
  Reflect.set(slot, HOOKS, null);
  try {
    return call();
  } finally {
    Reflect.set(slot, HOOKS, saved);
  }
}

function isClassComponent(type: object): boolean {
  const prototype: unknown = Reflect.get(type, "prototype");
  return typeof prototype === "object" && prototype !== null && "isReactComponent" in prototype;
}

function callComponent(type: unknown, props: unknown): unknown {
  if (typeof type === "function") {
    if (isClassComponent(type)) {
      throw new Error(
        `<${nameOf(type)}> is a class component and cannot be a collection item type; use a function component.`,
      );
    }
    const result: unknown = withoutHooks<unknown>(() => Reflect.apply(type, undefined, [props]));
    return result;
  }
  if (typeof type === "object" && type !== null && "$$typeof" in type) {
    if (type.$$typeof === MEMO && "type" in type) return callComponent(type.type, props);
    const render: unknown = Reflect.get(type, "render");
    if (type.$$typeof === FORWARD_REF && typeof render === "function") {
      const result: unknown = withoutHooks<unknown>(() =>
        Reflect.apply(render, undefined, [props, null]),
      );
      return result;
    }
  }
  throw new Error(`Unknown element <${nameOf(type)}> in collection.`);
}

/** The `children` prop of an element. */
export function childrenOf(element: ReactElement): unknown {
  const props: unknown = element.props;
  return typeof props === "object" && props !== null ? Reflect.get(props, "children") : undefined;
}

function resolveElement(element: ReactElement, invalidation: Invalidation | undefined): ReactNode {
  const { type } = element;
  if (type === Fragment) {
    return cloneElement(element, undefined, resolveNode(childrenOf(element), invalidation));
  }
  if (typeof type === "string" || hasCollectionNode(type)) {
    return invalidation === undefined ? element : stampElement(element, invalidation);
  }
  let rendered: unknown;
  try {
    rendered = callComponent(type, element.props);
  } catch (cause: unknown) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `<${nameOf(type)}> cannot be resolved as a collection item type (${reason}). A collection item ` +
        "type is a function of its props that returns a collection item element; it cannot use hooks. " +
        "Move the hook into the item's children render function, or attach the item type's " +
        "getCollectionNode with asCollectionItem().",
      { cause },
    );
  }
  // The wrapper's `key` identifies the item the wrapper stands for.
  const keyed =
    isValidElement(rendered) && rendered.key === null && element.key !== null
      ? cloneElement(rendered, { key: element.key })
      : rendered;
  return resolveNode(keyed, invalidation);
}

function resolveNode(node: unknown, invalidation: Invalidation | undefined): ReactNode {
  if (node === null || node === undefined || typeof node === "boolean") return null;
  if (Array.isArray(node)) return node.map((child: unknown) => resolveNode(child, invalidation));
  if (isValidElement(node)) return resolveElement(node, invalidation);
  if (typeof node === "string" || typeof node === "number" || typeof node === "bigint") return node;
  return null;
}

/**
 * Expands pure prop-forwarding wrappers in collection children: an element whose type is a
 * function component without `getCollectionNode` is called once with its props, outside React,
 * and replaced by what it returns (`const MyItem = (p) => <ListBoxItem {...p} />`). Fragments,
 * arrays and `null`/`false` children are kept in shape. A wrapper that uses hooks throws an
 * actionable error naming it. Elements of host types are left for the builder to reject.
 * With `invalidation` every collection element in the result is stamped with it.
 */
export function resolveCollectionChildren(
  children: ReactNode,
  invalidation?: Invalidation,
): ReactNode {
  return resolveNode(children, invalidation);
}

/**
 * Turns an item render function into one the builder can use: the element it returns is
 * resolved through wrapper components. Anything but one element means "no item".
 */
export function wrapRenderer<Item>(
  render: (item: Item) => ReactNode,
  invalidation: Invalidation | undefined,
): (item: Item) => ReactElement | null {
  return (item) => {
    const element = resolveNode(render(item), invalidation);
    return isValidElement(element) ? element : null;
  };
}
