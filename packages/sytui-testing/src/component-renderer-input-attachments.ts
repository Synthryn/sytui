import {
  copyInputControllerMetadata,
  copyElementLifecycleMetadata,
  inputControllerMetadataFor,
  type UIElement,
} from "@sytui/jsx";
import {
  collectSceneNodeIds,
  copyOverlayInvokerMetadata,
} from "@sytui/jsx/_internal/semantic-projection";
import type { TextInputController } from "@sytui/controllers";

import type { ComponentTestInputBinding } from "./component-renderer-types.ts";

const INPUT_ATTACHMENT_NODE_ID_START = 9_223_372_036_854_775_808n;
const MAX_NODE_ID = 18_446_744_073_709_551_615n;

interface AutomaticInputAttachment {
  readonly controller: TextInputController;
  readonly nodeId: bigint;
  readonly multiline?: boolean;
}

interface DiscoveredInput {
  readonly attachment: AutomaticInputAttachment;
  readonly element: UIElement;
}

export interface ComponentTestInputBindingManager {
  readonly bindings: () => readonly ComponentTestInputBinding[];
  readonly discover: (root: UIElement) => UIElement;
  readonly resolveNodeId: (
    requested: bigint | null | undefined,
    canonicalInputNodeIds: () => ReadonlyMap<UIElement, string>,
  ) => bigint | null | undefined;
  readonly dispose: () => void;
}

/** Materialize controller metadata into the same binding shape as the facade. */
export function createComponentTestInputBindingManager(
  explicitBindings: readonly ComponentTestInputBinding[],
): ComponentTestInputBindingManager {
  let currentBindings = explicitBindings;
  let disposed = false;
  let hasDiscoveredInputs = false;
  const attachments = new WeakMap<object, AutomaticInputAttachment>();
  const allocateNodeId = createNodeIdAllocator();

  const manager: ComponentTestInputBindingManager = {
    bindings: (): readonly ComponentTestInputBinding[] => currentBindings,
    discover: (root): UIElement => {
      if (disposed) return root;
      const explicitControllers = new Set<object>(
        explicitBindings.map((binding) => binding.controller),
      );
      const explicitNodeIds = new Set<bigint>(explicitBindings.map((binding) => binding.nodeId));
      const usedNodeIds = new Set<bigint>(explicitNodeIds);
      collectNodeIds(root, usedNodeIds, new Set<UIElement>(), 0);
      const materialized = materializeRoot(
        root,
        explicitControllers,
        explicitNodeIds,
        attachments,
        usedNodeIds,
        allocateNodeId,
      );
      const discovered = discoverInputs(materialized);
      hasDiscoveredInputs = discovered.length > 0;
      const seenControllers = new Set<object>(explicitControllers);
      const discoveredBindings: ComponentTestInputBinding[] = [];
      for (const { attachment, element } of discovered) {
        if (explicitNodeIds.has(attachment.nodeId)) continue;
        if (seenControllers.has(attachment.controller)) {
          if (explicitControllers.has(attachment.controller)) continue;
          throw new TypeError("an input controller can only be used once in one rendered tree");
        }
        seenControllers.add(attachment.controller);
        discoveredBindings.push({
          controller: attachment.controller,
          ...(attachment.multiline === undefined ? {} : { multiline: attachment.multiline }),
          nodeId: nodeIdFor(element),
        });
      }
      currentBindings = Object.freeze([...explicitBindings, ...discoveredBindings]);
      return materialized;
    },
    resolveNodeId: (requested, canonicalInputNodeIds): bigint | null | undefined => {
      if (requested === undefined || requested === null) return requested;
      if (currentBindings.some((binding) => binding.nodeId === requested)) return requested;
      // Only a controller-bearing element maps a canonical id to an attachment; skip the lowering otherwise.
      if (!hasDiscoveredInputs) return requested;
      for (const [element, canonicalNodeId] of canonicalInputNodeIds()) {
        if (canonicalNodeId !== String(requested)) continue;
        const metadata = inputControllerMetadataFor(element);
        if (metadata === undefined) continue;
        const attachment = attachments.get(metadata.controller);
        if (attachment !== undefined) return attachment.nodeId;
      }
      return requested;
    },
    dispose: (): void => {
      disposed = true;
      currentBindings = explicitBindings;
    },
  };

  return Object.freeze(manager);
}

function createNodeIdAllocator(): (usedNodeIds: ReadonlySet<bigint>) => bigint {
  let nextNodeId = INPUT_ATTACHMENT_NODE_ID_START;
  return (usedNodeIds): bigint => {
    while (nextNodeId <= MAX_NODE_ID && usedNodeIds.has(nextNodeId)) nextNodeId += 1n;
    if (nextNodeId > MAX_NODE_ID) {
      throw new RangeError("the component test input attachment ID budget is exhausted");
    }
    const nodeId = nextNodeId;
    nextNodeId += 1n;
    return nodeId;
  };
}

function materializeRoot(
  root: UIElement,
  explicitControllers: ReadonlySet<object>,
  explicitNodeIds: ReadonlySet<bigint>,
  automaticAttachments: WeakMap<object, AutomaticInputAttachment>,
  usedNodeIds: Set<bigint>,
  allocateNodeId: (usedNodeIds: ReadonlySet<bigint>) => bigint,
): UIElement {
  const visited = new Set<UIElement>();
  return materializeElement(
    root,
    explicitControllers,
    explicitNodeIds,
    automaticAttachments,
    usedNodeIds,
    visited,
    0,
    allocateNodeId,
  );
}

function materializeElement(
  element: UIElement,
  explicitControllers: ReadonlySet<object>,
  explicitNodeIds: ReadonlySet<bigint>,
  automaticAttachments: WeakMap<object, AutomaticInputAttachment>,
  usedNodeIds: Set<bigint>,
  visited: Set<UIElement>,
  depth: number,
  allocateNodeId: (usedNodeIds: ReadonlySet<bigint>) => bigint,
): UIElement {
  if (depth > 256 || visited.has(element)) return element;
  visited.add(element);
  let current = element;
  if (element.kind === "input") {
    const metadata = inputControllerMetadataFor(element);
    const sceneNodeId = sceneNodeIdFor(element);
    // A declared binding owns its scene ID, even when it wraps this controller.
    if (
      metadata !== undefined &&
      !explicitControllers.has(metadata.controller) &&
      (sceneNodeId === undefined || !explicitNodeIds.has(sceneNodeId))
    ) {
      const attachment = automaticAttachmentFor(
        metadata,
        automaticAttachments,
        usedNodeIds,
        allocateNodeId,
        sceneNodeId,
      );
      if (element.props.id === undefined) {
        const attached = Object.freeze({
          ...element,
          props: Object.freeze({ ...element.props, id: attachment.nodeId }),
        });
        copyInputControllerMetadata(element, attached);
        copyElementLifecycleMetadata(element, attached);
        current = attached;
      }
    }
  }
  if (element.children.length === 0) return current;
  let changed = false;
  const children = element.children.map((child) => {
    const next = materializeElement(
      child,
      explicitControllers,
      explicitNodeIds,
      automaticAttachments,
      usedNodeIds,
      visited,
      depth + 1,
      allocateNodeId,
    );
    changed ||= next !== child;
    return next;
  });
  if (!changed) return current;
  const materialized = Object.freeze({ ...current, children: Object.freeze(children) });
  copyOverlayInvokerMetadata(current, materialized);
  return copyElementLifecycleMetadata(current, materialized);
}

function automaticAttachmentFor(
  metadata: { readonly controller: object; readonly multiline?: boolean },
  automaticAttachments: WeakMap<object, AutomaticInputAttachment>,
  usedNodeIds: Set<bigint>,
  allocateNodeId: (usedNodeIds: ReadonlySet<bigint>) => bigint,
  sceneNodeId?: bigint,
): AutomaticInputAttachment {
  const existing = automaticAttachments.get(metadata.controller);
  // An author-supplied scene ID owns the attachment, as in the facade.
  if (existing !== undefined && (sceneNodeId === undefined || existing.nodeId === sceneNodeId))
    return existing;
  const controller = asTextInputController(metadata.controller);
  const nodeId = sceneNodeId ?? allocateNodeId(usedNodeIds);
  const attachment: AutomaticInputAttachment = Object.freeze({
    controller,
    ...(metadata.multiline === undefined ? {} : { multiline: metadata.multiline }),
    nodeId,
  });
  usedNodeIds.add(nodeId);
  automaticAttachments.set(metadata.controller, attachment);
  return attachment;
}

function collectNodeIds(
  element: UIElement,
  nodeIds: Set<bigint>,
  visited: Set<UIElement>,
  depth: number,
): void {
  if (depth > 256 || visited.has(element)) return;
  visited.add(element);
  const nodeId = sceneNodeIdFor(element);
  if (nodeId !== undefined) nodeIds.add(nodeId);
  for (const child of element.children) collectNodeIds(child, nodeIds, visited, depth + 1);
}

function discoverInputs(root: UIElement): readonly DiscoveredInput[] {
  const discovered: DiscoveredInput[] = [];
  const visited = new Set<UIElement>();
  visitInputs(root, discovered, visited, 0);
  return discovered;
}

function visitInputs(
  element: UIElement,
  discovered: DiscoveredInput[],
  visited: Set<UIElement>,
  depth: number,
): void {
  if (depth > 256 || visited.has(element)) return;
  visited.add(element);
  if (element.kind === "input") {
    const metadata = inputControllerMetadataFor(element);
    if (metadata !== undefined) {
      const nodeId = sceneNodeIdFor(element);
      if (nodeId === undefined) {
        throw new TypeError("discovered input attachment is missing a scene ID");
      }
      discovered.push({
        attachment: {
          controller: asTextInputController(metadata.controller),
          ...(metadata.multiline === undefined ? {} : { multiline: metadata.multiline }),
          nodeId,
        },
        element,
      });
    }
  }
  for (const child of element.children) visitInputs(child, discovered, visited, depth + 1);
}

function asTextInputController(value: object): TextInputController {
  if (!isTextInputController(value)) {
    throw new TypeError("retained input controller must expose snapshot, dispatch, and subscribe");
  }
  return value;
}

function isTextInputController(value: object): value is TextInputController {
  try {
    const snapshot: unknown = Reflect.get(value, "snapshot") as unknown;
    return (
      typeof Reflect.get(value, "dispatch") === "function" &&
      typeof Reflect.get(value, "subscribe") === "function" &&
      typeof snapshot === "object" &&
      snapshot !== null &&
      typeof Reflect.get(snapshot, "maxLength") === "number" &&
      typeof Reflect.get(snapshot, "value") === "string"
    );
  } catch {
    return false;
  }
}

/** The scene ID an element will lower to: numeric IDs as given, named IDs canonicalized. */
function sceneNodeIdFor(element: UIElement): bigint | undefined {
  if (element.props.id === undefined) return undefined;
  const numeric = nodeIdValue(element.props.id);
  if (numeric !== undefined) return numeric;
  const canonical = collectSceneNodeIds({ ...element, children: [] })
    .values()
    .next().value;
  return canonical === undefined ? undefined : nodeIdValue(canonical);
}

function nodeIdFor(element: UIElement): bigint {
  const nodeId = sceneNodeIdFor(element);
  if (nodeId === undefined)
    throw new TypeError("discovered input attachment is missing a scene ID");
  return nodeId;
}

function nodeIdValue(value: unknown): bigint | undefined {
  if (typeof value === "bigint") return isNodeId(value) ? value : undefined;
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? BigInt(value) : undefined;
  }
  if (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)$/u.test(value)) return undefined;
  try {
    const nodeId = BigInt(value);
    return isNodeId(nodeId) ? nodeId : undefined;
  } catch {
    return undefined;
  }
}

function isNodeId(value: bigint): boolean {
  return value >= 0n && value <= MAX_NODE_ID;
}
