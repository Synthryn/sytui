import { assertReactCompatibility } from "./compatibility.ts";
import { CATALOGUE_HOST, catalogueBindings, type CatalogueBindingName } from "./catalogue.ts";
import {
  copyElementMetadata,
  hasViewportElementFactory,
} from "@sytui/jsx/_internal/semantic-projection";
import { createContext, type ReactNode } from "react";
import ReactReconciler from "react-reconciler";
import { ConcurrentRoot, DefaultEventPriority } from "react-reconciler/constants.js";
import {
  retainElementActionResolver,
  semanticStyleState,
  createElement,
  createViewportElement,
  resolveViewportElement,
  type UIActionHandler,
  type UIElement,
  type UIElementKind,
  type UIPropValue,
} from "@sytui/jsx";

import {
  MAX_CHILDREN,
  MAX_DEPTH,
  MAX_PROPS,
  MAX_STRING_LENGTH,
  ReactHostError,
  clonePropValue,
  equalPropValue,
  isPropArray,
  isPropObject,
  readEntries,
  validateText,
} from "./host-props.ts";
assertReactCompatibility();

export type ReactPrimitiveType = Exclude<UIElementKind, "fragment">;
type ReactHostProps = Readonly<Record<string, unknown>>;

export type ReactActionResolver = (
  owner: object,
  handler: UIActionHandler,
  disabled?: boolean,
) => string;

export interface ReactPrimitiveHandle {
  readonly kind: ReactPrimitiveType | "text";
  readonly id: string | null;
}

interface ReactHostRoot {
  readonly kind: "root";
  readonly children: ReactHostNode[];
  readonly onCommit: () => void;
  nextKey: bigint;
}

interface CatalogueHostState {
  readonly name: CatalogueBindingName;
  readonly props: Readonly<Record<string, UIPropValue>>;
  readonly controller: object | undefined;
  readonly onAction: UIActionHandler | undefined;
}

interface ReactHostElement {
  readonly kind: "element";
  readonly type: ReactPrimitiveType;
  readonly key: string;
  readonly props: Map<string, UIPropValue>;
  onAction: UIActionHandler | undefined;
  actionOwners: Map<string, object>;
  readonly children: ReactHostNode[];
  catalogue: CatalogueHostState | undefined;
  readonly nativeNodes: Map<string, ReactHostElement>;
  parent: ReactHostParent | null;
  hidden: boolean;
}

interface ReactHostText {
  readonly kind: "text";
  text: string;
  parent: ReactHostParent | null;
  hidden: boolean;
}

type ReactHostNode = ReactHostElement | ReactHostText;
type ReactHostParent = ReactHostElement | ReactHostRoot;

export interface ReactHostRootController {
  render(element: ReactNode): void;
  flush(): void;
  flushSync(action: () => void): void;
  unmount(): void;
  toElement(resolveAction: ReactActionResolver): UIElement;
}

interface ReactOpaqueRoot {
  readonly current: unknown;
}

type HostConfig = ReactReconciler.HostConfig<
  string,
  ReactHostProps,
  ReactHostRoot,
  ReactHostElement,
  ReactHostText,
  never,
  never,
  never,
  ReactPrimitiveHandle,
  ReactHostContext,
  never,
  ReturnType<typeof setTimeout>,
  null,
  null
> & {
  readonly rendererPackageName: string;
  readonly rendererVersion: string;
  readonly maySuspendCommitInSyncRender: (type: string, props: ReactHostProps) => boolean;
  readonly maySuspendCommitOnUpdate: (
    type: string,
    oldProps: ReactHostProps,
    newProps: ReactHostProps,
  ) => boolean;
  readonly suspendOnActiveViewTransition: (state: unknown, rootContainer: ReactHostRoot) => void;
  readonly getSuspendedCommitReason: (state: unknown, rootContainer: ReactHostRoot) => null;
  readonly bindToConsole: (
    method: "error" | "warn",
    args: readonly unknown[],
    environmentName: string,
  ) => () => void;
  readonly applyViewTransitionName: (...args: readonly unknown[]) => void;
  readonly restoreViewTransitionName: (...args: readonly unknown[]) => void;
  readonly cancelViewTransitionName: (...args: readonly unknown[]) => void;
  readonly cancelRootViewTransitionName: (...args: readonly unknown[]) => void;
  readonly restoreRootViewTransitionName: (...args: readonly unknown[]) => void;
  readonly measureInstance: (...args: readonly unknown[]) => null;
  readonly measureClonedInstance: (...args: readonly unknown[]) => null;
  readonly wasInstanceInViewport: (...args: readonly unknown[]) => false;
  readonly hasInstanceChanged: (...args: readonly unknown[]) => false;
  readonly hasInstanceAffectedParent: (...args: readonly unknown[]) => false;
  readonly startViewTransition: (...args: readonly unknown[]) => null;
  readonly stopViewTransition: (...args: readonly unknown[]) => void;
  readonly addViewTransitionFinishedListener: (...args: readonly unknown[]) => void;
  readonly createViewTransitionInstance: (...args: readonly unknown[]) => {
    readonly name: string;
    readonly paired: false;
  };
};

interface ReactHostContext {
  readonly renderer: "sytui";
}

const HOST_CONTEXT: ReactHostContext = Object.freeze({ renderer: "sytui" });
const SUPPORTED_TYPES = new Set<string>([
  "custom-paint",
  "custom-surface",
  "input",
  "overlay",
  "portal",
  "scroll-area",
  "text",
  "view",
]);
let currentUpdatePriority = DefaultEventPriority;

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
    container.onCommit();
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

const reconciler = ReactReconciler(hostConfig);

export function createReactHostRoot(
  onCommit: () => void,
  onError: (error: unknown) => void,
): ReactHostRootController {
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

  return Object.freeze({
    render(element: ReactNode): void {
      reconciler.updateContainerSync(element, root, null);
      flushReconciler();
    },
    flush(): void {
      flushReconciler();
    },
    flushSync(action: () => void): void {
      reconciler.flushSyncFromReconciler(action);
      flushReconciler();
    },
    unmount(): void {
      reconciler.updateContainerSync(null, root, null);
      flushReconciler();
    },
    toElement(resolveAction: ReactActionResolver): UIElement {
      return rootToElement(container, resolveAction);
    },
  });
}

function flushReconciler(): void {
  reconciler.flushSyncWork();
  reconciler.flushPassiveEffects();
  reconciler.flushSyncWork();
}

function invokeCallback(value: unknown): void {
  if (typeof value === "function") Reflect.apply(value, undefined, []);
}

function createHostElement(
  type: ReactPrimitiveType,
  props: ReactHostProps,
  key: string,
): ReactHostElement {
  const element: ReactHostElement = {
    kind: "element",
    type,
    key,
    props: new Map<string, UIPropValue>(),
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
function replaceCatalogueProps(element: ReactHostElement, props: ReactHostProps): void {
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
      .filter(([key, value]) => key !== "controller" && value !== undefined)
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

function replaceProps(element: ReactHostElement, props: ReactHostProps): void {
  const entries = readEntries(props, "properties");
  if (entries.length > MAX_PROPS + 3) {
    throw new ReactHostError("property count exceeds the adapter limit");
  }
  const nextProps = new Map<string, UIPropValue>();
  let onAction: UIActionHandler | undefined;
  for (const [key, value] of entries) {
    if (key === "children" || key === "key" || key === "ref" || value === undefined) continue;
    if (key === "onAction") {
      if (typeof value !== "function") throw new ReactHostError("onAction must be a function");
      onAction = (context) => Reflect.apply(value, undefined, [context]) as void | Promise<void>;
      continue;
    }
    if (key.startsWith("on")) {
      throw new ReactHostError(
        `callback property ${key} is unsupported; use onAction with semantic bindings instead`,
      );
    }
    if (key.length > MAX_STRING_LENGTH)
      throw new ReactHostError("property name exceeds the adapter limit");
    nextProps.set(key, clonePropValue(value, 0));
  }
  if (nextProps.size > MAX_PROPS) {
    throw new ReactHostError("property count exceeds the adapter limit");
  }
  if (onAction !== undefined && (!Array.isArray(props.bindings) || props.bindings.length === 0)) {
    throw new ReactHostError("onAction requires at least one semantic binding");
  }
  // Compare captured values, not React's freshly allocated inline style objects.
  if (
    !equalPropValue(element.props.get("style"), nextProps.get("style")) ||
    !equalPropValue(element.props.get("className"), nextProps.get("className")) ||
    !equalPropValue(element.props.get("responsive"), nextProps.get("responsive")) ||
    !equalPropValue(element.props.get("bindings"), nextProps.get("bindings")) ||
    !equalPropValue(
      semanticStyleState(element.props.get("semantics")),
      semanticStyleState(nextProps.get("semantics")),
    )
  ) {
    element.actionOwners.clear();
  }
  element.onAction = onAction;
  element.props.clear();
  for (const [key, value] of nextProps) element.props.set(key, value);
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
  return createElement("fragment", {}, children);
}

interface TreeValidationFrame {
  readonly node: ReactHostNode;
  readonly parent: ReactHostParent;
  readonly exit: boolean;
}

/** Validate detached subtrees after React's bottom-up construction. */
function validateTree(root: ReactHostRoot): void {
  if (root.children.length > MAX_CHILDREN) {
    throw new ReactHostError("child count exceeds the adapter limit");
  }
  const heights = new Map<ReactHostNode, number>();
  const seen = new Set<ReactHostNode>();
  const active = new Set<ReactHostNode>();
  const stack: TreeValidationFrame[] = [];
  for (let index = root.children.length - 1; index >= 0; index -= 1) {
    const node = root.children[index];
    if (node === undefined) continue;
    stack.push({ node, parent: root, exit: false });
  }

  while (stack.length > 0) {
    const frame = stack.pop();
    if (frame === undefined) continue;
    const { node, parent, exit } = frame;
    if (exit) {
      active.delete(node);
      let height = node.kind === "element" ? 1 : 0;
      if (node.kind === "element") {
        for (const child of node.children) {
          const childHeight = heights.get(child);
          if (childHeight === undefined) throw new ReactHostError("tree validation is incomplete");
          height = Math.max(height, childHeight + 1);
        }
      }
      heights.set(node, height);
      continue;
    }
    if (node.parent !== parent) throw new ReactHostError("tree parent links are inconsistent");
    if (active.has(node)) throw new ReactHostError("tree contains a cycle");
    if (seen.has(node)) throw new ReactHostError("tree contains a duplicate node");
    seen.add(node);
    active.add(node);
    stack.push({ node, parent, exit: true });
    if (node.kind !== "element") continue;
    if (node.children.length > MAX_CHILDREN) {
      throw new ReactHostError("child count exceeds the adapter limit");
    }
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index];
      if (child === undefined) continue;
      stack.push({ node: child, parent: node, exit: false });
    }
  }

  const ancestry: Array<{ readonly node: ReactHostNode; readonly depth: number }> = [];
  for (let index = root.children.length - 1; index >= 0; index -= 1) {
    const node = root.children[index];
    if (node !== undefined) ancestry.push({ node, depth: 0 });
  }
  while (ancestry.length > 0) {
    const entry = ancestry.pop();
    if (entry === undefined) continue;
    const { node, depth } = entry;
    const nextDepth = depth + (node.kind === "element" ? 1 : 0);
    const height = heights.get(node);
    if (height === undefined || nextDepth > MAX_DEPTH || depth + height > MAX_DEPTH) {
      throw new ReactHostError("tree depth exceeds the adapter limit");
    }
    if (node.kind !== "element") continue;
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index];
      if (child !== undefined) ancestry.push({ node: child, depth: nextDepth });
    }
  }
}

function hostNodeToElement(node: ReactHostNode, resolveAction: ReactActionResolver): UIElement {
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
  const children = node.children
    .filter((child) => !child.hidden)
    .map((child) => hostNodeToElement(child, resolveAction));
  const catalogue = node.catalogue;
  if (catalogue !== undefined) {
    const native = catalogueBindings[catalogue.name]({
      ...catalogue.props,
      ...(catalogue.controller === undefined ? {} : { controller: catalogue.controller }),
      ...(children.length === 0 ? {} : { children }),
    });
    const boundaries = new Set(children);
    return lowerCatalogueElement(native, node, resolveAction, boundaries, "", node.key);
  }
  const props = nativeProps(node, resolveAction);
  return retainActions(createElement(node.type, props, children, node.key), node, resolveAction);
}

/** Lower native output without losing controller, viewport, lifecycle or paint metadata. */
function lowerCatalogueElement(
  native: UIElement,
  host: ReactHostElement,
  resolveAction: ReactActionResolver,
  boundaries: ReadonlySet<UIElement>,
  path: string,
  key = native.key,
): UIElement {
  if (boundaries.has(native)) return native;
  let state = host.nativeNodes.get(path);
  if (state === undefined) {
    state = createHostElement("view", {}, host.key);
    host.nativeNodes.set(path, state);
  }
  replaceProps(state, {
    ...native.props,
    onAction:
      isPropArray(native.props.bindings) && native.props.bindings.length > 0
        ? host.catalogue?.onAction
        : undefined,
  });
  const children = native.children.map((child, index) =>
    lowerCatalogueElement(
      child,
      host,
      resolveAction,
      boundaries,
      `${path}/${child.key ?? index}`,
    ),
  );
  const element = retainActions(
    copyElementMetadata(
      native,
      createElement(native.kind, nativeProps(state, resolveAction), children, key),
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

function nativeProps(
  node: ReactHostElement,
  resolveAction: ReactActionResolver,
): Readonly<Record<string, UIPropValue>> {
  const props = Object.fromEntries(node.props);
  const callback = node.onAction;
  const bindings = props.bindings;
  if (callback === undefined || !isPropArray(bindings)) {
    node.actionOwners = new Map();
    return props;
  }
  const owners = new Map<string, object>();
  props.bindings = bindings.map((binding, index): UIPropValue => {
    if (!isPropObject(binding) || typeof binding.commandId !== "string") {
      throw new ReactHostError("onAction requires semantic command bindings");
    }
    const commandId = binding.commandId;
    const key = `${index}:${commandId}`;
    const owner = node.actionOwners.get(key) ?? {};
    owners.set(key, owner);
    const active = binding.disabled !== true;
    return {
      ...binding,
      disabled: !active,
      commandId: active
        ? resolveAction(owner, (context) => callback({ ...context, commandId }))
        : commandId,
    };
  });
  node.actionOwners = owners;
  return props;
}

function retainActions(
  element: UIElement,
  node: ReactHostElement,
  resolveAction: ReactActionResolver,
): UIElement {
  const callback = node.onAction;
  const bindings = node.props.get("bindings");
  const owners = node.actionOwners;
  if (callback === undefined || !isPropArray(bindings)) return element;
  return retainElementActionResolver(element, (index, disabled) => {
    const original = bindings[index];
    if (!isPropObject(original) || typeof original.commandId !== "string") {
      throw new ReactHostError("onAction requires semantic command bindings");
    }
    const commandId = original.commandId;
    const owner = owners.get(`${index}:${commandId}`);
    if (owner === undefined) return commandId;
    const resolved = resolveAction(
      owner,
      (context) => callback({ ...context, commandId }),
      disabled,
    );
    return disabled ? commandId : resolved;
  });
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
