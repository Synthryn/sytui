import {
  copyInputControllerMetadata,
  inputControllerMetadataFor,
  retainInputControllerMetadata,
  copyElementLifecycleMetadata,
} from "@sytui/jsx";
import {
  collectSceneNodeIds,
  copyOverlayInvokerMetadata,
} from "@sytui/jsx/_internal/semantic-projection";
import type { FrameSource } from "./host-source.ts";
import type { LayoutMeasure } from "./layout-measure.ts";
import type { SytuiSourceChange, SytuiSourceChangeKind, UIElement } from "./public-types.ts";
import type { SytuiMeasuredScrollLookup } from "./public-types-source.ts";
import {
  dispatchInputController,
  normalizeInputBindings,
  type SytuiInputBinding,
  type SytuiTextInputController,
} from "./input-binding.ts";
import { cancelInputCompositions } from "./input-binding-composition.ts";

// Keep attachment IDs in the signed range used by host identity properties.
const ATTACHMENT_NODE_ID_START = 4_611_686_018_427_387_904n;
const MAX_ATTACHMENT_NODE_ID = 9_223_372_036_854_775_807n;
const MAX_ATTACHMENT_FAILURES = 16;
const ATTACHMENT_CLEANUP_FAILURE_MESSAGE = "SyTUI input attachment cleanup failed";
const ATTACHMENT_NOTIFICATION_FAILURE_MESSAGE = "SyTUI input attachment notification failed";
const ATTACHMENT_PROVENANCE = Symbol.for("sytui.inputAttachment.provenance");

/** Controller contract required by the facade-owned attachment lifecycle. */
export interface SytuiInputAttachmentController extends SytuiTextInputController {
  subscribe(listener: () => void): () => void;
  readonly setReadOnly?: (readOnly: boolean) => ReturnType<SytuiTextInputController["dispatch"]>;
}

/** Options for a controller attachment created by the high-level facade. */
export interface SytuiInputAttachmentOptions {
  /** Set when the attached surface accepts newline insertion. */
  readonly multiline?: boolean;
}

/**
 * An app-local reference that gives one public input controller a stable
 * rendered identity without asking the caller to author a numeric scene ID.
 */
export interface SytuiInputAttachment {
  readonly controller: SytuiInputAttachmentController;
  readonly multiline?: boolean;
  attach(element: UIElement): UIElement;
}

interface AttachmentRecord {
  readonly attachment: SytuiInputAttachment;
  readonly controller: SytuiInputAttachmentController;
  readonly nodeId: bigint;
  readonly provenance: object;
  readonly multiline: boolean | undefined;
}

interface DiscoveredAttachment {
  readonly record: AttachmentRecord;
  readonly element: UIElement;
}

const attachmentByElement = new WeakMap<UIElement, AttachmentRecord>();
const recordByAttachment = new WeakMap<SytuiInputAttachment, AttachmentRecord>();
const recordByProvenance = new WeakMap<object, AttachmentRecord>();
let nextAttachmentNodeId = ATTACHMENT_NODE_ID_START;

/** Create a facade-owned reference for one controlled Input, Editor, or composite input. */
export function createInputAttachment(
  controller: SytuiInputAttachmentController,
  options: SytuiInputAttachmentOptions = {},
): SytuiInputAttachment {
  return createInputAttachmentWithNodeId(controller, options, allocateAttachmentNodeId());
}

function createInputAttachmentWithNodeId(
  controller: SytuiInputAttachmentController,
  options: SytuiInputAttachmentOptions,
  nodeId: bigint,
): SytuiInputAttachment {
  const provenance = Object.freeze({});
  let attachment: SytuiInputAttachment;
  const record: AttachmentRecord = {
    get attachment(): SytuiInputAttachment {
      return attachment;
    },
    controller,
    nodeId,
    provenance,
    multiline: options.multiline,
  };
  attachment = Object.freeze({
    controller,
    ...(options.multiline === undefined ? {} : { multiline: options.multiline }),
    attach: (element: UIElement): UIElement => attachElement(element, record),
  });
  recordByAttachment.set(attachment, record);
  recordByProvenance.set(provenance, record);
  return attachment;
}

/** Familiar ref spelling for callers that prefer ref terminology. */
export const createInputRef = createInputAttachment;

/**
 * Attach a facade-owned input reference without manually editing scene IDs.
 *
 * The element-first form is the canonical spelling. The ref-first overload is
 * accepted as well because it reads naturally at call sites that keep the ref
 * next to the controlled component. Both forms share the same guarded path.
 */
export function attachInput(element: UIElement, attachment: SytuiInputAttachment): UIElement;
export function attachInput(attachment: SytuiInputAttachment, element: UIElement): UIElement;
export function attachInput(
  first: UIElement | SytuiInputAttachment,
  second: UIElement | SytuiInputAttachment,
): UIElement {
  const firstRecord = inputAttachmentRecord(first);
  const secondRecord = inputAttachmentRecord(second);
  if (firstRecord !== undefined && secondRecord !== undefined) {
    throw new TypeError("attachInput expects one input element and one input attachment");
  }
  const record = firstRecord ?? secondRecord;
  if (record === undefined) {
    throw new TypeError("input attachment must be created by createInputAttachment");
  }
  const element = firstRecord === undefined ? first : second;
  if (!isUIElement(element) || findInputTarget(element) === undefined) {
    throw new TypeError(
      "input attachments can only be attached to an Input, Editor, or one-input composite",
    );
  }
  return attachElement(element, record);
}

function inputAttachmentRecord(
  value: UIElement | SytuiInputAttachment,
): AttachmentRecord | undefined {
  return isInputAttachment(value) ? recordByAttachment.get(value) : undefined;
}

function isInputAttachment(value: UIElement | SytuiInputAttachment): value is SytuiInputAttachment {
  return (
    typeof value === "object" &&
    value !== null &&
    "controller" in value &&
    "attach" in value &&
    typeof value.attach === "function"
  );
}

function isUIElement(value: UIElement | SytuiInputAttachment): value is UIElement {
  return (
    typeof value === "object" &&
    value !== null &&
    "kind" in value &&
    "props" in value &&
    "children" in value
  );
}

function attachElement(element: UIElement, record: AttachmentRecord): UIElement {
  const target = findInputTarget(element);
  if (target === undefined) {
    throw new TypeError(
      "input attachments can only be attached to an Input, Editor, or one-input composite",
    );
  }
  if (target.element.props.id !== undefined) {
    throw new TypeError("input attachments own the scene ID; remove id from the input element");
  }
  const attachedProps = { ...target.element.props, id: record.nodeId };
  Object.defineProperty(attachedProps, ATTACHMENT_PROVENANCE, {
    configurable: false,
    enumerable: true,
    value: record.provenance,
    writable: false,
  });
  const attachedTarget = Object.freeze({
    ...target.element,
    props: Object.freeze(attachedProps),
  });
  copyElementLifecycleMetadata(target.element, attachedTarget);
  retainInputControllerMetadata(
    attachedTarget,
    record.controller,
    record.multiline ?? target.element.props.multiline === true,
  );
  synchronizeAttachedReadOnly(record.controller, attachedTarget);
  const attached = replaceInputTarget(element, target.path, attachedTarget);
  attachmentByElement.set(attachedTarget, record);
  return attached;
}

interface InputTarget {
  readonly element: UIElement;
  readonly path: readonly number[];
}

/**
 * Composite controls such as SecretInput own a wrapper around their native
 * input. Attach only when that wrapper contains exactly one input, so a ref
 * can never silently bind the wrong field in a multi-input surface.
 */
function findInputTarget(root: UIElement): InputTarget | undefined {
  const matches: InputTarget[] = [];
  // Only the current path is a cycle; shared nodes at another position still render there.
  const active = new Set<UIElement>();
  visitInputTargets(root, [], matches, active, 0);
  return matches.length === 1 ? matches[0] : undefined;
}

function visitInputTargets(
  element: UIElement,
  path: readonly number[],
  matches: InputTarget[],
  active: Set<UIElement>,
  depth: number,
): void {
  if (depth > 256 || active.has(element) || matches.length > 1) return;
  active.add(element);
  try {
    if (element.kind === "input") {
      matches.push({ element, path });
      return;
    }
    for (const [index, child] of element.children.entries()) {
      visitInputTargets(child, [...path, index], matches, active, depth + 1);
      if (matches.length > 1) return;
    }
  } finally {
    active.delete(element);
  }
}

function replaceInputTarget(
  element: UIElement,
  path: readonly number[],
  target: UIElement,
  depth = 0,
): UIElement {
  if (depth > 256) {
    throw new RangeError("input attachment nesting exceeds the supported depth");
  }
  if (path.length === 0) return target;
  const [childIndex, ...remaining] = path;
  const child = element.children[childIndex];
  if (child === undefined) {
    throw new TypeError("input attachment target disappeared while attaching");
  }
  const children = [...element.children];
  children[childIndex] = replaceInputTarget(child, remaining, target, depth + 1);
  const replaced = Object.freeze({
    ...element,
    children: Object.freeze(children),
  });
  copyOverlayInvokerMetadata(element, replaced);
  return copyElementLifecycleMetadata(element, replaced);
}

function allocateAttachmentNodeId(occupiedNodeIds?: ReadonlySet<string>): bigint {
  while (nextAttachmentNodeId <= MAX_ATTACHMENT_NODE_ID) {
    const allocated = nextAttachmentNodeId;
    nextAttachmentNodeId += 1n;
    if (occupiedNodeIds === undefined || !occupiedNodeIds.has(allocated.toString(10))) {
      return allocated;
    }
  }
  throw new RangeError("the facade input attachment ID budget is exhausted");
}

/**
 * Tracks discovered attachments and subscribes them to facade invalidation.
 * Explicit numeric bindings remain in the same registry for advanced users.
 */
export interface SytuiInputAttachmentManager {
  readonly bindings: () => readonly SytuiInputBinding[];
  /** Materialize automatically retained inputs before scene projection. */
  readonly discover: (root: UIElement) => UIElement;
  readonly subscribe: (listener: () => void) => () => void;
  readonly dispose: () => void;
}

export function createInputAttachmentManager(
  explicitBindings: readonly SytuiInputBinding[],
): SytuiInputAttachmentManager {
  let currentBindings = explicitBindings;
  let currentAttachments = new Map<SytuiInputAttachment, DiscoveredAttachment>();
  const controllerUnsubscribers = new Map<SytuiInputAttachment, () => void>();
  const automaticAttachments = new WeakMap<object, SytuiInputAttachment>();
  const listeners = new Set<() => void>();
  let disposed = false;

  const manager: SytuiInputAttachmentManager = {
    bindings: (): readonly SytuiInputBinding[] => currentBindings,
    discover: (root): UIElement => {
      if (disposed) return root;
      const materialized = materializeRoot(root, explicitBindings, automaticAttachments);
      const nextRecords = recordsForRoot(materialized);
      const nextBindings = normalizeInputBindings(
        undefined,
        Object.freeze([
          ...explicitBindings,
          ...[...nextRecords.values()].map(({ record, element }) =>
            bindingForRecord(record, element),
          ),
        ]),
      );
      const addedSubscriptions = new Map<SytuiInputAttachment, () => void>();
      try {
        for (const [attachment, { record }] of nextRecords) {
          if (currentAttachments.has(attachment)) continue;
          const unsubscribe = record.controller.subscribe(() => notify());
          addedSubscriptions.set(attachment, unsubscribe);
        }
      } catch (cause: unknown) {
        const rollbackFailure = runCleanup(
          [...addedSubscriptions.values()],
          ATTACHMENT_CLEANUP_FAILURE_MESSAGE,
        );
        if (rollbackFailure === undefined) throw cause;
        throw combineFailure(cause, rollbackFailure, ATTACHMENT_CLEANUP_FAILURE_MESSAGE);
      }
      const removedSubscriptions: (() => void)[] = [];
      for (const [attachment, unsubscribe] of controllerUnsubscribers) {
        if (nextRecords.has(attachment)) continue;
        controllerUnsubscribers.delete(attachment);
        removedSubscriptions.push(unsubscribe);
      }
      const cleanupFailure = runCleanup(removedSubscriptions, ATTACHMENT_CLEANUP_FAILURE_MESSAGE);
      for (const [attachment, unsubscribe] of addedSubscriptions) {
        controllerUnsubscribers.set(attachment, unsubscribe);
      }
      currentAttachments = nextRecords;
      currentBindings = nextBindings;
      if (cleanupFailure !== undefined) throw cleanupFailure;
      return materialized;
    },
    subscribe: (listener): (() => void) => {
      if (disposed) return () => undefined;
      listeners.add(listener);
      let subscribed = true;
      return (): void => {
        if (!subscribed) return;
        subscribed = false;
        listeners.delete(listener);
      };
    },
    dispose: (): void => {
      if (disposed) return;
      disposed = true;
      const bindingsBeforeDispose = currentBindings;
      const subscriptions = [...controllerUnsubscribers.values()];
      controllerUnsubscribers.clear();
      currentAttachments = new Map<SytuiInputAttachment, DiscoveredAttachment>();
      currentBindings = explicitBindings;
      listeners.clear();
      const cleanupFailure = runCleanup(
        [
          () =>
            cancelInputCompositions(bindingsBeforeDispose, (binding) =>
              dispatchInputController(binding.controller, {
                kind: "command",
                commandId: "input.blur",
              }),
            ),
          ...subscriptions,
        ],
        ATTACHMENT_CLEANUP_FAILURE_MESSAGE,
      );
      if (cleanupFailure !== undefined) throw cleanupFailure;
    },
  };

  function notify(): void {
    if (disposed) return;
    notifyListeners(listeners, ATTACHMENT_NOTIFICATION_FAILURE_MESSAGE);
  }

  return Object.freeze(manager);
}

function materializeRoot(
  root: UIElement,
  explicitBindings: readonly SytuiInputBinding[],
  automaticAttachments: WeakMap<object, SytuiInputAttachment>,
): UIElement {
  // Report a repeated attachment before the shared semantic occupancy walk can
  // turn it into a generic duplicate scene-ID error.
  recordsForRoot(root);
  const explicitControllers = new Set<object>(
    explicitBindings.map((binding) => binding.controller),
  );
  const explicitNodeIds = new Set<bigint>(explicitBindings.map((binding) => binding.nodeId));
  const occupiedNodeIds = new Set<string>(collectSceneNodeIds(root));
  const materializedAttachments = new Set<SytuiInputAttachment>();
  for (const binding of explicitBindings) occupiedNodeIds.add(binding.nodeId.toString(10));
  const active = new Set<UIElement>();
  return materializeElement(
    root,
    explicitControllers,
    explicitNodeIds,
    automaticAttachments,
    occupiedNodeIds,
    materializedAttachments,
    active,
    0,
  );
}

function materializeElement(
  element: UIElement,
  explicitControllers: ReadonlySet<object>,
  explicitNodeIds: ReadonlySet<bigint>,
  automaticAttachments: WeakMap<object, SytuiInputAttachment>,
  occupiedNodeIds: Set<string>,
  materializedAttachments: Set<SytuiInputAttachment>,
  active: Set<UIElement>,
  depth: number,
): UIElement {
  if (depth > 256 || active.has(element)) return element;
  active.add(element);
  try {
    let current = element;
    if (element.kind === "input" && attachmentRecordFor(element) === undefined) {
      const metadata = inputControllerMetadataFor(element);
      if (metadata !== undefined && !explicitControllers.has(metadata.controller)) {
        const sceneNodeId =
          element.props.id === undefined ? undefined : sceneNodeIdForInput(element);
        // A declared binding owns its scene ID, even when it wraps this controller.
        if (sceneNodeId === undefined || !explicitNodeIds.has(sceneNodeId)) {
          const attachment = automaticAttachmentFor(
            metadata,
            automaticAttachments,
            occupiedNodeIds,
            materializedAttachments,
            sceneNodeId,
          );
          current =
            sceneNodeId === undefined
              ? attachment.attach(element)
              : retainAutomaticInput(element, attachment);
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
        occupiedNodeIds,
        materializedAttachments,
        active,
        depth + 1,
      );
      changed ||= next !== child;
      return next;
    });
    if (!changed) return current;
    const materialized = Object.freeze({ ...current, children: Object.freeze(children) });
    copyOverlayInvokerMetadata(current, materialized);
    return copyElementLifecycleMetadata(current, materialized);
  } finally {
    active.delete(element);
  }
}

function automaticAttachmentFor(
  metadata: { readonly controller: object; readonly multiline?: boolean },
  automaticAttachments: WeakMap<object, SytuiInputAttachment>,
  occupiedNodeIds: Set<string>,
  materializedAttachments: Set<SytuiInputAttachment>,
  sceneNodeId?: bigint,
): SytuiInputAttachment {
  const existing = automaticAttachments.get(metadata.controller);
  if (existing !== undefined) {
    const record = recordByAttachment.get(existing);
    if (materializedAttachments.has(existing)) {
      if (sceneNodeId !== undefined && record?.nodeId !== sceneNodeId) {
        throw duplicateAttachmentError();
      }
      return existing;
    }
    if (
      record !== undefined &&
      (sceneNodeId === undefined
        ? !occupiedNodeIds.has(record.nodeId.toString(10))
        : record.nodeId === sceneNodeId)
    ) {
      occupiedNodeIds.add(record.nodeId.toString(10));
      materializedAttachments.add(existing);
      return existing;
    }
  }
  const controller = asInputAttachmentController(metadata.controller);
  const attachment = createInputAttachmentWithNodeId(
    controller,
    metadata.multiline === undefined ? {} : { multiline: metadata.multiline },
    sceneNodeId ?? allocateAttachmentNodeId(occupiedNodeIds),
  );
  const record = recordByAttachment.get(attachment);
  if (record === undefined) throw new TypeError("input attachment record was not created");
  occupiedNodeIds.add(record.nodeId.toString(10));
  materializedAttachments.add(attachment);
  automaticAttachments.set(metadata.controller, attachment);
  return attachment;
}

function retainAutomaticInput(element: UIElement, attachment: SytuiInputAttachment): UIElement {
  const target = findInputTarget(element);
  const record = recordByAttachment.get(attachment);
  if (target === undefined || record === undefined) {
    throw new TypeError("automatically retained input attachment is invalid");
  }
  if (sceneNodeIdForInput(target.element) !== record.nodeId) {
    throw new TypeError("retained input attachment conflicts with the scene ID");
  }
  const attachedProps = { ...target.element.props };
  Object.defineProperty(attachedProps, ATTACHMENT_PROVENANCE, {
    configurable: false,
    enumerable: true,
    value: record.provenance,
    writable: false,
  });
  const attachedTarget = Object.freeze({
    ...target.element,
    props: Object.freeze(attachedProps),
  });
  copyInputControllerMetadata(target.element, attachedTarget);
  copyElementLifecycleMetadata(target.element, attachedTarget);
  synchronizeAttachedReadOnly(record.controller, attachedTarget);
  const attached = replaceInputTarget(element, target.path, attachedTarget);
  attachmentByElement.set(attachedTarget, record);
  return attached;
}

function sceneNodeIdForInput(element: UIElement): bigint {
  const root = Object.freeze({ ...element, children: Object.freeze([]) });
  const id = collectSceneNodeIds(root).values().next().value;
  if (id === undefined) throw new TypeError("retained input is missing a scene ID");
  return BigInt(id);
}

function asInputAttachmentController(value: object): SytuiInputAttachmentController {
  if (!isInputAttachmentController(value)) {
    throw new TypeError("retained input controller must expose snapshot, dispatch, and subscribe");
  }
  return value;
}

function isInputAttachmentController(value: object): value is SytuiInputAttachmentController {
  try {
    return (
      typeof Reflect.get(value, "dispatch") === "function" &&
      typeof Reflect.get(value, "subscribe") === "function" &&
      typeof Reflect.get(value, "snapshot") === "object" &&
      Reflect.get(value, "snapshot") !== null
    );
  } catch {
    return false;
  }
}

function recordsForRoot(root: UIElement): Map<SytuiInputAttachment, DiscoveredAttachment> {
  const records = new Map<SytuiInputAttachment, DiscoveredAttachment>();
  const active = new Set<UIElement>();
  collectRecords(root, records, active, 0);
  return records;
}

function collectRecords(
  element: UIElement,
  records: Map<SytuiInputAttachment, DiscoveredAttachment>,
  active: Set<UIElement>,
  depth: number,
): void {
  if (depth > 256 || active.has(element)) return;
  active.add(element);
  try {
    const record = attachmentRecordFor(element);
    if (record !== undefined) {
      if (records.has(record.attachment)) {
        throw duplicateAttachmentError();
      }
      records.set(record.attachment, { record, element });
    }
    for (const child of element.children) collectRecords(child, records, active, depth + 1);
  } finally {
    active.delete(element);
  }
}

function attachmentRecordFor(element: UIElement): AttachmentRecord | undefined {
  const retained = attachmentByElement.get(element);
  if (element.kind !== "input") return retained;
  const provenance = attachmentProvenanceFor(element);
  const identified = provenance === undefined ? undefined : recordByProvenance.get(provenance);
  if (provenance !== undefined && identified === undefined) {
    throw new TypeError("input attachment provenance is invalid");
  }
  if (retained !== undefined && identified !== undefined && retained !== identified) {
    throw new TypeError("input attachment provenance conflicts with the retained element");
  }
  const record = retained ?? identified;
  if (record === undefined) return undefined;
  if (sceneNodeIdForInput(element) !== record.nodeId) {
    throw new TypeError("input attachment provenance conflicts with the scene ID");
  }
  const metadata = inputControllerMetadataFor(element);
  if (metadata !== undefined && metadata.controller !== record.controller) {
    throw new TypeError("input attachment provenance conflicts with retained controller metadata");
  }
  return record;
}

function attachmentProvenanceFor(element: UIElement): object | undefined {
  const value: unknown = Reflect.get(element.props, ATTACHMENT_PROVENANCE);
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("input attachment provenance is invalid");
  }
  return value;
}

function duplicateAttachmentError(): TypeError {
  return new TypeError("an input attachment can only be used once in one rendered tree");
}

function bindingForRecord(record: AttachmentRecord, element: UIElement): SytuiInputBinding {
  const target = findInputTarget(element)?.element;
  const multiline = record.multiline ?? (target?.props.multiline === true ? true : undefined);
  return {
    nodeId: record.nodeId,
    controller: record.controller,
    ...(multiline === undefined ? {} : { multiline }),
  };
}

function synchronizeAttachedReadOnly(
  controller: SytuiInputAttachmentController,
  element: UIElement,
): void {
  if (controllerIsReadOnly(controller)) return;
  if (element.props.readOnly !== true) return;
  const setter = controller.setReadOnly;
  if (setter === undefined) {
    throw new TypeError("read-only input attachments require a read-only controller");
  }
  const result = setter.call(controller, true);
  if (result.ok) {
    if (controllerIsReadOnly(controller)) return;
    throw new TypeError("read-only input attachment controller did not apply read-only state");
  }
  throw new TypeError(`failed to synchronize read-only input attachment: ${result.error.code}`);
}

function controllerIsReadOnly(controller: SytuiInputAttachmentController): boolean {
  const snapshot = controller.snapshot;
  if (typeof snapshot !== "object" || snapshot === null) return false;
  const descriptor = Object.getOwnPropertyDescriptor(snapshot, "readOnly");
  return descriptor !== undefined && "value" in descriptor && descriptor.value === true;
}

/** Wrap a source so discovered controllers invalidate it without manual subscriptions. */
export function createInputAwareSource<State>(
  source: FrameSource<State>,
  manager: SytuiInputAttachmentManager,
  measuredScrollFor?: (viewport: {
    readonly columns: number;
    readonly rows: number;
  }) => SytuiMeasuredScrollLookup,
  requestFocus?: (nodeId: bigint) => void,
  measureLayout?: LayoutMeasure,
): FrameSource<State> {
  let disposed = false;
  const listeners = new Set<() => void>();
  let sourceUnsubscribe: (() => void) | undefined;
  const unsubscribeManager = manager.subscribe(() => {
    notifyListeners(listeners, ATTACHMENT_NOTIFICATION_FAILURE_MESSAGE);
  });
  const notifySource = (): void => {
    if (disposed) return;
    notifyListeners(listeners, ATTACHMENT_NOTIFICATION_FAILURE_MESSAGE);
  };
  const subscribeSource = (): void => {
    if (disposed || sourceUnsubscribe !== undefined || listeners.size === 0) return;
    sourceUnsubscribe = source.subscribe(notifySource);
  };
  const unsubscribeSource = (): void => {
    if (listeners.size > 0 || sourceUnsubscribe === undefined) return;
    const unsubscribe = sourceUnsubscribe;
    unsubscribe();
    sourceUnsubscribe = undefined;
  };
  return Object.freeze({
    getSnapshot: (): State => source.getSnapshot(),
    render: (state: State, context?: Parameters<FrameSource<State>["render"]>[1]): UIElement => {
      if (context === undefined) return source.render(state, context);
      return source.render(
        state,
        Object.freeze({
          ...context,
          ...(measuredScrollFor === undefined
            ? {}
            : { measuredScrollFor: measuredScrollFor(context.viewport) }),
          ...(requestFocus === undefined ? {} : { requestFocus }),
          ...(measureLayout === undefined
            ? {}
            : {
                measureLayout: (tree: UIElement, targets: readonly UIElement[]) =>
                  measureLayout(tree, targets, context.viewport),
              }),
        }),
      );
    },
    whenIdle: (): Promise<void> => source.whenIdle?.call(source) ?? Promise.resolve(),
    invalidate: (change?: SytuiSourceChange | SytuiSourceChangeKind): void => {
      if (disposed) return;
      if (source.invalidate !== undefined) source.invalidate(change);
      else notifyListeners(listeners, ATTACHMENT_NOTIFICATION_FAILURE_MESSAGE);
    },
    subscribe: (listener: () => void): (() => void) => {
      if (disposed) return () => undefined;
      listeners.add(listener);
      try {
        subscribeSource();
      } catch (cause: unknown) {
        listeners.delete(listener);
        throw cause;
      }
      let active = true;
      return (): void => {
        if (!active) return;
        listeners.delete(listener);
        const cleanupFailure = runCleanup([unsubscribeSource], ATTACHMENT_CLEANUP_FAILURE_MESSAGE);
        if (cleanupFailure !== undefined) throw cleanupFailure;
        active = false;
      };
    },
    dispose: (): void => {
      if (disposed) {
        if (sourceUnsubscribe === undefined) return;
        const cleanupFailure = runCleanup([unsubscribeSource], ATTACHMENT_CLEANUP_FAILURE_MESSAGE);
        if (cleanupFailure !== undefined) throw cleanupFailure;
        return;
      }
      disposed = true;
      listeners.clear();
      const failures: unknown[] = [];
      runCleanup([unsubscribeSource], ATTACHMENT_CLEANUP_FAILURE_MESSAGE, failures);
      runCleanup([unsubscribeManager], ATTACHMENT_CLEANUP_FAILURE_MESSAGE, failures);
      runCleanup([() => manager.dispose()], ATTACHMENT_CLEANUP_FAILURE_MESSAGE, failures);
      runCleanup([() => source.dispose()], ATTACHMENT_CLEANUP_FAILURE_MESSAGE, failures);
      if (failures.length > 0) {
        throw new AggregateError(
          failures.slice(0, MAX_ATTACHMENT_FAILURES),
          ATTACHMENT_CLEANUP_FAILURE_MESSAGE,
        );
      }
    },
  });
}

function notifyListeners(listeners: ReadonlySet<() => void>, message: string): void {
  const failures: unknown[] = [];
  for (const listener of new Set<() => void>(listeners)) {
    try {
      listener();
    } catch (cause: unknown) {
      if (failures.length < MAX_ATTACHMENT_FAILURES) failures.push(cause);
    }
  }
  if (failures.length > 0) throw new AggregateError(failures, message);
}

function runCleanup(
  cleanups: readonly (() => void)[],
  message: string,
  failures: unknown[] = [],
): AggregateError | undefined {
  for (const cleanup of cleanups) {
    try {
      cleanup();
    } catch (cause: unknown) {
      if (failures.length < MAX_ATTACHMENT_FAILURES) failures.push(cause);
    }
  }
  return failures.length === 0 ? undefined : new AggregateError(failures, message);
}

function combineFailure(
  primary: unknown,
  cleanup: AggregateError,
  message: string,
): AggregateError {
  const cleanupFailures: unknown[] = [];
  for (const failure of cleanup.errors) cleanupFailures.push(failure);
  return new AggregateError(
    [primary, ...cleanupFailures].slice(0, MAX_ATTACHMENT_FAILURES),
    message,
  );
}
