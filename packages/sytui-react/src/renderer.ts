import type { HostConfig } from "./reconciler-types.ts";
import { validateTree } from "./host-tree.ts";
import { assertReactCompatibility } from "./compatibility.ts";
import {
  CATALOGUE_SLOT,
  CATALOGUE_HOST,
  catalogueBindings,
  type CatalogueBindingName,
} from "./catalogue.ts";
import { lowerCatalogueElement } from "./catalogue-lowering.ts";
import type { CataloguePreparation, PreparedCatalogue } from "./catalogue-virtual.ts";
import { nativeProps, replaceProps, retainActions } from "./host-actions.ts";
import { createContext, type ReactNode } from "react";
import ReactReconciler from "react-reconciler";
import {
  ConcurrentRoot,
  DefaultEventPriority,
  DiscreteEventPriority,
} from "react-reconciler/constants.js";
import { createElement, type UIElement, type UIPropValue } from "@sytui/jsx";
import { retainElementHostBoundary } from "@sytui/jsx/_internal/semantic-projection";

import {
  MAX_CHILDREN,
  MAX_DEPTH,
  MAX_PROPS,
  ReactHostError,
  clonePropValue,
  equalPropValue,
  readEntries,
  isPropArray,
  isPropObject,
  validateText,
} from "./host-props.ts";
import type {
  ReactPrimitiveType,
  ReactHostProps,
  ReactActionResolver,
  ReactPrimitiveHandle,
  ReactHostRoot,
  ReactHostFrameGate,
  ReactHostElement,
  ReactHostText,
  ReactHostNode,
  ReactHostParent,
  ReactHostRootController,
  ReactOpaqueRoot,
  ReactHostContext,
} from "./host-types.ts";
export type {
  ReactPrimitiveType,
  ReactPrimitiveHandle,
  ReactHostRootController,
  ReactHostFrameGate,
} from "./host-types.ts";
assertReactCompatibility();

const HOST_CONTEXT: ReactHostContext = Object.freeze({ renderer: "sytui" });
const SUPPORTED_TYPES = new Set<string>([
  "custom-surface",
  "input",
  "overlay",
  "portal",
  "scroll-area",
  "text",
  "view",
]);
/** Bound on settle passes, so a component that always re-renders cannot hang a frame. */
const MAX_SETTLE_PASSES = 32;
let currentUpdatePriority = DefaultEventPriority;
const INACTIVE_GATE: ReactHostFrameGate = Object.freeze({
  active: (): boolean => false,
  requestFrame: (): void => undefined,
});

/*
 * React 19.3 reads these transition hooks even for renderers that do not
 * animate.  Committing immediately keeps ViewTransition work terminal-safe
 * instead of allowing an undefined host hook to escape on a scheduler task.
 */
const hostTransitionContext = createContext<null>(
  null,
) as unknown as HostConfig["HostTransitionContext"];
const hostConfig: HostConfig = {
  rendererPackageName: "@sytui/react",
  rendererVersion: "0.0.0",
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  isPrimaryRenderer: false,
  warnsIfNotActing: false,
  supportsMicrotasks: true,
  noTimeout: null,
  NotPendingTransition: null,
  HostTransitionContext: hostTransitionContext,

  createInstance(type, props, container) {
    if (type === CATALOGUE_SLOT) {
      const element = createHostElement("view", {}, `react-${container.nextKey++}`);
      replaceSlotProps(element, props);
      return element;
    }
    if (type === CATALOGUE_HOST) {
      const element = createHostElement("view", {}, `react-${container.nextKey++}`);
      replaceCatalogueProps(element, props);
      return element;
    }
    if (!isPrimitiveType(type)) throw new ReactHostError(`unsupported React host element ${type}`);
    return createHostElement(type, props, `react-${container.nextKey++}`);
  },
  createTextInstance(text) {
    validateText(text);
    return { kind: "text", text, parent: null, hidden: false };
  },
  appendInitialChild(parent, child) {
    appendNode(parent, child);
  },
  finalizeInitialChildren() {
    return false;
  },
  shouldSetTextContent() {
    return false;
  },
  getRootHostContext() {
    return HOST_CONTEXT;
  },
  getChildHostContext(parent) {
    return parent ?? HOST_CONTEXT;
  },
  getPublicInstance(instance) {
    return publicHandle(instance);
  },
  prepareForCommit() {
    return null;
  },
  resetAfterCommit(container) {
    let ready = true;
    const prepare = (nodes: readonly ReactHostNode[]): void => {
      for (const node of nodes) {
        if (node.kind !== "element" || node.hidden) continue;
        const preparation = node.catalogue?.references.preparation as
          | CataloguePreparation
          | undefined;
        if (preparation !== undefined) {
          ready = false;
          preparation.commit();
        }
        prepare(node.children);
      }
    };
    prepare(container.children);
    if (ready) container.onCommit();
  },
  preparePortalMount() {
    return undefined;
  },
  detachDeletedInstance(node) {
    detach(node);
  },
  appendChild(parent, child) {
    appendNode(parent, child);
  },
  appendChildToContainer(container, child) {
    appendNode(container, child);
  },
  insertBefore(parent, child, beforeChild) {
    insertNode(parent, child, beforeChild);
  },
  insertInContainerBefore(container, child, beforeChild) {
    insertNode(container, child, beforeChild);
  },
  removeChild(parent, child) {
    removeNode(parent, child);
  },
  removeChildFromContainer(parent, child) {
    removeNode(parent, child);
  },
  resetTextContent(instance) {
    clearChildren(instance);
  },
  commitTextUpdate(instance, _previous, next) {
    validateText(next);
    instance.text = next;
  },
  commitUpdate(instance, type, _previous, next) {
    if (type === CATALOGUE_SLOT) {
      replaceSlotProps(instance, next);
      return;
    }
    if (type === CATALOGUE_HOST && instance.catalogue !== undefined) {
      replaceCatalogueProps(instance, next);
      return;
    }
    if (instance.type !== type) throw new ReactHostError("host element type changed in place");
    replaceProps(instance, next);
  },
  hideInstance(instance) {
    instance.hidden = true;
  },
  hideTextInstance(instance) {
    instance.hidden = true;
  },
  unhideInstance(instance) {
    instance.hidden = false;
  },
  unhideTextInstance(instance, text) {
    validateText(text);
    instance.text = text;
    instance.hidden = false;
  },
  clearContainer(container) {
    clearChildren(container);
  },
  setCurrentUpdatePriority(priority) {
    currentUpdatePriority = priority;
  },
  getCurrentUpdatePriority() {
    return currentUpdatePriority;
  },
  resolveUpdatePriority() {
    return currentUpdatePriority;
  },
  resetFormInstance(_form: never) {
    return undefined;
  },
  requestPostPaintCallback(callback) {
    queueMicrotask(() => callback(-1));
  },
  shouldAttemptEagerTransition() {
    return false;
  },
  trackSchedulerEvent() {
    return undefined;
  },
  resolveEventType() {
    return null;
  },
  resolveEventTimeStamp() {
    return -1;
  },
  maySuspendCommit() {
    return false;
  },
  maySuspendCommitOnUpdate() {
    return false;
  },
  maySuspendCommitInSyncRender() {
    return false;
  },
  suspendOnActiveViewTransition() {
    return undefined;
  },
  getSuspendedCommitReason() {
    return null;
  },
  preloadInstance() {
    return false;
  },
  startSuspendingCommit() {
    return undefined;
  },
  suspendInstance() {
    return undefined;
  },
  waitForCommitToBeReady() {
    return null;
  },
  bindToConsole() {
    return () => undefined;
  },
  applyViewTransitionName() {
    return undefined;
  },
  restoreViewTransitionName() {
    return undefined;
  },
  cancelViewTransitionName() {
    return undefined;
  },
  cancelRootViewTransitionName() {
    return undefined;
  },
  restoreRootViewTransitionName() {
    return undefined;
  },
  measureInstance() {
    return null;
  },
  measureClonedInstance() {
    return null;
  },
  wasInstanceInViewport() {
    return false;
  },
  hasInstanceChanged() {
    return false;
  },
  hasInstanceAffectedParent() {
    return false;
  },
  startViewTransition(...args: readonly unknown[]) {
    // Match reconciler's synchronous fallback when the host cannot animate.
    invokeCallback(args[3]);
    invokeCallback(args[4]);
    invokeCallback(args[10]);
    invokeCallback(args[6]);
    return null;
  },
  stopViewTransition() {
    return undefined;
  },
  addViewTransitionFinishedListener(...args: readonly unknown[]) {
    const listener = args[1];
    if (typeof listener === "function") Reflect.apply(listener, undefined, []);
  },
  createViewTransitionInstance(...args: readonly unknown[]) {
    return { name: typeof args[0] === "string" ? args[0] : "", paired: false };
  },
  scheduleTimeout(fn, delay) {
    return setTimeout(fn, delay);
  },
  cancelTimeout(id) {
    clearTimeout(id);
  },
  scheduleMicrotask(fn) {
    queueMicrotask(fn);
  },
  getInstanceFromNode(_node: unknown) {
    return null;
  },
  beforeActiveInstanceBlur() {
    return undefined;
  },
  afterActiveInstanceBlur() {
    return undefined;
  },
  prepareScopeUpdate(_scope: unknown, _instance: unknown) {
    return undefined;
  },
  getInstanceFromScope(_scope: unknown) {
    return null;
  },
};

/**
 * Each root owns its reconciler so its scheduling can follow the host's frames
 * without delaying other roots: a gated root runs React's scheduled work from
 * `flush()` (called while the host renders a frame) instead of a microtask.
 */
function createReconciler(gate: ReactHostFrameGate, deferred: Array<() => void>) {
  return ReactReconciler({
    ...hostConfig,
    scheduleMicrotask(fn) {
      if (!gate.active()) {
        queueMicrotask(fn);
        return;
      }
      deferred.push(fn);
      gate.requestFrame();
    },
    resolveUpdatePriority() {
      // Updates of a frame-gated root use the synchronous lane so the frame,
      // not React's own scheduler task, renders them.
      return gate.active() && currentUpdatePriority === DefaultEventPriority
        ? DiscreteEventPriority
        : currentUpdatePriority;
    },
  });
}
type Reconciler = ReturnType<typeof createReconciler>;

export function createReactHostRoot(
  onCommit: () => void,
  onError: (error: unknown) => void,
  gate: ReactHostFrameGate = INACTIVE_GATE,
): ReactHostRootController {
  const deferred: Array<() => void> = [];
  const reconciler = createReconciler(gate, deferred);
  const container: ReactHostRoot = { kind: "root", children: [], onCommit, nextKey: 0n };
  const rootCandidate: unknown = reconciler.createContainer(
    container,
    ConcurrentRoot,
    null,
    false,
    null,
    "sytui-react-",
    onError,
    onError,
    onError,
    () => undefined,
  );
  if (!isOpaqueRoot(rootCandidate)) throw new ReactHostError("react host root is unavailable");
  const root = rootCandidate;

  /**
   * Run React's deferred tasks and trailing passes until neither queues more.
   * The passes (passive effects, sync work) schedule a task of their own, and a
   * task left queued stops React from scheduling work, and so from asking the
   * host for a frame, until something else runs it.
   */
  function settle(): void {
    for (let pass = 0; pass < MAX_SETTLE_PASSES; pass += 1) {
      runDeferred(deferred);
      flushReconciler(reconciler);
      if (deferred.length === 0) return;
    }
    // Work that outlasts the passes runs in a frame of its own.
    gate.requestFrame();
  }

  return Object.freeze({
    render(element: ReactNode): void {
      reconciler.updateContainerSync(element, root, null);
      settle();
    },
    flush(): void {
      settle();
    },
    flushSync(action: () => void): void {
      reconciler.flushSyncFromReconciler(action);
      settle();
    },
    unmount(): void {
      reconciler.updateContainerSync(null, root, null);
      settle();
    },
    toElement(resolveAction: ReactActionResolver): UIElement {
      return rootToElement(container, resolveAction);
    },
  });
}

function runDeferred(deferred: Array<() => void>): void {
  for (const task of deferred.splice(0)) task();
}

function flushReconciler(reconciler: Reconciler): void {
  reconciler.flushSyncWork();
  reconciler.flushPassiveEffects();
  reconciler.flushSyncWork();
}

function invokeCallback(value: unknown): void {
  if (typeof value === "function") Reflect.apply(value, undefined, []);
}

export function createHostElement(
  type: ReactPrimitiveType,
  props: ReactHostProps,
  key: string,
): ReactHostElement {
  const element: ReactHostElement = {
    kind: "element",
    type,
    key,
    props: new Map<string, UIPropValue>(),
    slot: undefined,
    onAction: undefined,
    actionOwners: new Map(),
    catalogue: undefined,

    nativeNodes: new Map(),
    children: [],
    parent: null,
    hidden: false,
  };
  replaceProps(element, props);
  return element;
}
export function replaceSlotProps(element: ReactHostElement, props: ReactHostProps): void {
  if (typeof props.slotName !== "string") throw new ReactHostError("invalid catalogue slot");
  if (
    props.itemIndex !== undefined &&
    (typeof props.itemIndex !== "number" ||
      !Number.isSafeInteger(props.itemIndex) ||
      props.itemIndex < 0)
  )
    throw new ReactHostError("invalid catalogue item slot");
  const path = props.slotPath;
  if (
    path !== undefined &&
    (!Array.isArray(path) ||
      path.length === 0 ||
      path.some(
        (part) =>
          (typeof part !== "string" &&
            (typeof part !== "number" || !Number.isSafeInteger(part) || part < 0)) ||
          part === "__proto__" ||
          part === "constructor" ||
          part === "prototype",
      ))
  ) {
    throw new ReactHostError("invalid catalogue slot path");
  }
  element.slot = { name: props.slotName, itemIndex: props.itemIndex, path };
}

export function replaceCatalogueProps(element: ReactHostElement, props: ReactHostProps): void {
  const name = props.componentName;
  if (typeof name !== "string" || !isCatalogueBindingName(name)) {
    throw new ReactHostError("unsupported React catalogue component");
  }
  const source = props.componentProps;
  if (typeof source !== "object" || source === null || Array.isArray(source)) {
    throw new ReactHostError("catalogue properties must be an object");
  }
  const entries = readEntries(source, "catalogue properties");
  if (entries.length > MAX_PROPS)
    throw new ReactHostError("catalogue property count exceeds limit");
  const captured = Object.fromEntries(
    entries
      .filter(
        ([key, value]) => key !== "drawerController" && key !== "controller" && value !== undefined,
      )
      .map(([key, value]) => [key, clonePropValue(value, 0)]),
  );
  const callback = props.onAction;
  if (callback !== undefined && typeof callback !== "function") {
    throw new ReactHostError("onAction must be a function");
  }
  const controller = props.controller;
  if (controller !== undefined && (typeof controller !== "object" || controller === null)) {
    throw new ReactHostError("catalogue controller must be an object");
  }
  if (!equalPropValue(element.catalogue?.props.partStyles, captured.partStyles)) {
    retireDescendantActions(element);
  }
  element.catalogue = {
    name,
    props: captured,
    controller,
    references:
      typeof props.references === "object" && props.references !== null
        ? Object.fromEntries(readEntries(props.references, "catalogue references"))
        : {},
    onAction:
      callback === undefined
        ? undefined
        : (context) => Reflect.apply(callback, undefined, [context]) as void | Promise<void>,
  };
}

function isCatalogueBindingName(name: string): name is CatalogueBindingName {
  return Object.hasOwn(catalogueBindings, name);
}
function retireDescendantActions(element: ReactHostElement): void {
  element.actionOwners.clear();
  for (const native of element.nativeNodes.values()) native.actionOwners.clear();
  for (const child of element.children) {
    if (child.kind === "element") retireDescendantActions(child);
  }
}

function appendNode(parent: ReactHostParent, child: ReactHostNode): void {
  assertChildCapacity(parent, child.parent === parent);
  detachFromParent(child);
  parent.children.push(child);
  child.parent = parent;
}

function insertNode(
  parent: ReactHostParent,
  child: ReactHostNode,
  beforeChild: ReactHostNode,
): void {
  const beforeIndex = parent.children.indexOf(beforeChild);
  if (beforeIndex < 0) throw new ReactHostError("insert target is not a child of its parent");
  assertChildCapacity(parent, child.parent === parent);
  detachFromParent(child);
  const index = parent.children.indexOf(beforeChild);
  if (index < 0) throw new ReactHostError("insert target is not a child of its parent");
  parent.children.splice(index, 0, child);
  child.parent = parent;
}

function assertChildCapacity(parent: ReactHostParent, alreadyAttached: boolean): void {
  if (!alreadyAttached && parent.children.length >= MAX_CHILDREN) {
    throw new ReactHostError("child count exceeds the adapter limit");
  }
  let depth = 0;
  let current: ReactHostParent | null = parent;
  while (current !== null && current.kind === "element") {
    depth += 1;
    if (depth >= MAX_DEPTH) throw new ReactHostError("tree depth exceeds the adapter limit");
    current = current.parent;
    if (current === null) break;
  }
}

function removeNode(parent: ReactHostParent, child: ReactHostNode): void {
  const index = parent.children.indexOf(child);
  if (index < 0) throw new ReactHostError("remove target is not a child of its parent");
  parent.children.splice(index, 1);
  child.parent = null;
}

function detachFromParent(node: ReactHostNode): void {
  const parent = node.parent;
  if (parent === null) return;
  const index = parent.children.indexOf(node);
  if (index >= 0) parent.children.splice(index, 1);
  node.parent = null;
}

function clearChildren(parent: ReactHostParent): void {
  for (const child of parent.children) child.parent = null;
  parent.children.length = 0;
}

function detach(node: ReactHostNode): void {
  detachFromParent(node);
  if (node.kind === "element") clearChildren(node);
}

function rootToElement(root: ReactHostRoot, resolveAction: ReactActionResolver): UIElement {
  validateTree(root);
  const children = root.children
    .filter((child) => !child.hidden)
    .map((child) => hostNodeToElement(child, resolveAction));
  // A plain source's root element is the scene root; match that instead of
  // nesting top-level content in an auto-sized fragment.
  const [only] = children;
  if (children.length === 1 && only !== undefined) return only;
  if (children.length === 0) return createElement("fragment", {}, children);
  return createElement("view", { className: "col w-full h-full" }, children);
}

function replaceCatalogueSlot(
  props: Readonly<Record<string, unknown>>,
  path: readonly (string | number)[],
  value: UIElement | readonly UIElement[],
): Readonly<Record<string, unknown>> {
  const replace = (source: unknown, depth: number): unknown => {
    const part = path[depth];
    if (part === undefined) return value;
    if (Array.isArray(source) && typeof part === "number") {
      return source.map((entry: unknown, index) =>
        index === part ? replace(entry, depth + 1) : entry,
      );
    }
    if (typeof source !== "object" || source === null || typeof part !== "string") {
      throw new ReactHostError("catalogue slot path does not address a descriptor");
    }
    return {
      ...source,
      [part]: replace(Reflect.get(source, part), depth + 1),
    };
  };
  return replace(props, 0) as Readonly<Record<string, unknown>>;
}

export function hostNodeToElement(
  node: ReactHostNode,
  resolveAction: ReactActionResolver,
): UIElement {
  return retainElementHostBoundary(hostNodeToNativeElement(node, resolveAction));
}

function hostNodeToNativeElement(
  node: ReactHostNode,
  resolveAction: ReactActionResolver,
): UIElement {
  if (node.kind === "text") return createElement("text", { text: node.text });
  if (node.hidden) return createElement("fragment", {});
  if (node.type === "text") {
    let text = "";
    for (const child of node.children) {
      if (child.hidden) continue;
      if (child.kind !== "text") throw new ReactHostError("text elements cannot contain elements");
      text += child.text;
    }
    const props = nativeProps(node, resolveAction);
    return retainActions(
      createElement("text", props, text.length === 0 ? undefined : text, node.key),
      node,
      resolveAction,
    );
  }
  const catalogue = node.catalogue;
  if (catalogue !== undefined) {
    const slots: Record<string, readonly UIElement[]> = {};
    const itemSlots = new Map<number, Record<string, readonly UIElement[]>>();
    const children: UIElement[] = [];
    let nestedProps: Readonly<Record<string, unknown>> = catalogue.props;
    for (const child of node.children) {
      if (child.hidden) continue;
      if (child.kind === "element" && child.slot !== undefined) {
        const content = child.children
          .filter((entry) => !entry.hidden)
          .map((entry) => hostNodeToElement(entry, resolveAction));
        const { name, itemIndex, path } = child.slot;
        if (path !== undefined) {
          nestedProps = replaceCatalogueSlot(
            nestedProps,
            path,
            content.length === 1 ? (content[0] ?? []) : content,
          );
        } else if (itemIndex === undefined) slots[name] = content;
        else {
          const fields = itemSlots.get(itemIndex) ?? {};
          fields[name] = content;
          itemSlots.set(itemIndex, fields);
        }
      } else children.push(hostNodeToElement(child, resolveAction));
    }
    const items = catalogue.props.items;
    const itemProps =
      catalogue.name === "Grid" && isPropArray(items)
        ? {
            items: items.map((item, index) => ({
              ...(isPropObject(item) ? item : {}),
              ...itemSlots.get(index),
            })),
          }
        : {};
    const factory: (props: { readonly children?: readonly UIElement[] }) => UIElement =
      catalogueBindings[catalogue.name];
    const factoryProps = {
      ...nestedProps,
      ...slots,
      ...itemProps,
      ...(catalogue.controller === undefined ? {} : { controller: catalogue.controller }),
      ...catalogue.references,
      ...(children.length === 0 ? {} : { children }),
    };
    const prepared = catalogue.references.prepared as PreparedCatalogue | undefined;
    const native = prepared?.element ?? factory(factoryProps);
    const replacements = new Map<UIElement, readonly UIElement[]>();
    for (const [placeholder, name] of prepared?.placeholders ?? []) {
      replacements.set(placeholder, slots[name] ?? []);
    }
    return lowerCatalogueElement(native, { ...node, replacements }, resolveAction, "", node.key);
  }
  const children = node.children
    .filter((child) => child.kind !== "element" || child.slot === undefined)
    .filter((child) => !child.hidden)
    .map((child) => hostNodeToElement(child, resolveAction));

  const props = nativeProps(node, resolveAction);
  return retainActions(createElement(node.type, props, children, node.key), node, resolveAction);
}

function publicHandle(instance: ReactHostElement | ReactHostText): ReactPrimitiveHandle {
  if (instance.kind === "text") return Object.freeze({ kind: "text", id: null });
  const id = instance.props.get("id");
  const idText =
    typeof id === "string" || typeof id === "number" || typeof id === "bigint" ? String(id) : null;
  return Object.freeze({
    kind: instance.type,
    id: idText,
  });
}

function isPrimitiveType(type: string): type is ReactPrimitiveType {
  return SUPPORTED_TYPES.has(type);
}

function isOpaqueRoot(value: unknown): value is ReactOpaqueRoot {
  return typeof value === "object" && value !== null && "current" in value;
}
