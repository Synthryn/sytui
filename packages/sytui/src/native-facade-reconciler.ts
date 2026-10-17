import type { NativeSelectionPaintTicket } from "./selection-paint.ts";
import type {
  InputInteractionArtifactSnapshot,
  InputInteractionHost,
  NativeAppliedCommit,
  NativeCapabilitySnapshot,
  NativeOrchestratorReconciler,
  NativeOrchestratorReconcileResult,
  NativeOutputProfile,
  NativeTerminalModes,
  NativeMotionSettlement,
  NativeTextSelection,
} from "@sytui/host-node";
import {
  buildNativeOverlayPlan,
  hideNativeOverlayRoots,
  type IncrementalComponentReconciler,
  type NativeOverlayPlan,
  type NativeOverlayRequest,
  type NativeMotionIntent,
} from "@sytui/jsx";
import type { StyleEnvironment, StyleTheme, UnicodeProfileId } from "@sytui/core";

import { nativeCommitContext } from "./native-facade-context.ts";
import {
  isNativeFacadeCommitCurrent,
  type NativeFacadeCommitAuthority,
} from "./native-facade-authority.ts";
import type { NativeFacadePendingCommit } from "./native-facade-commit.ts";
import { nativeTargetBindings } from "./native-output-boundary.ts";
import { projectNativeRoot } from "./native-facade-theme.ts";
import type { AppSource, UIElement } from "./public-types.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";

export interface NativeFacadeReconcilerOptions<State> {
  readonly committedRootCommit: () => NativeRootCommit | null;
  readonly committedViewport: { readonly columns: number; readonly rows: number };
  readonly committedViewportEpoch: () => bigint;
  readonly componentReconciler: IncrementalComponentReconciler;
  readonly interaction: InputInteractionHost | undefined;
  readonly selection: (() => NativeTextSelection | undefined) | undefined;
  readonly currentAuthority?: () => NativeFacadeCommitAuthority;
  readonly nativeRootEpoch: () => bigint;
  readonly nativeViewportEpoch: () => bigint;
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly profile: NativeOutputProfile | undefined;
  readonly unicodeProfile: UnicodeProfileId | undefined;
  readonly capabilitySnapshot: (() => NativeCapabilitySnapshot) | undefined;
  readonly modes: NativeTerminalModes | undefined;
  readonly preparedRootCommit: () => NativeRootCommit | null;
  readonly rootCommitSource: NativeRootCommitSource | undefined;
  readonly rootEpoch: () => bigint;
  readonly rootProvider: (() => UIElement | null) | undefined;
  readonly setNativeRootEpoch: (epoch: bigint) => void;
  readonly setNativeViewportEpoch: (epoch: bigint) => void;
  readonly requestReconcile?: (source: string) => void;
  readonly source: AppSource<State>;
  readonly styleEnvironment: StyleEnvironment;
  readonly theme: StyleTheme;
  readonly viewport: { readonly columns: number; readonly rows: number };
}

export interface NativeFacadeReconciler extends NativeOrchestratorReconciler {
  readonly requestSelectionPaint: (ticket: NativeSelectionPaintTicket) => void;
  readonly discardNativeOverlayFollowups: (rootEpoch: string | bigint) => void;
  readonly forceNativeFullFrame: () => void;
  readonly queueNativeOverlayFollowup: (pending: NativeFacadePendingCommit) => void;
  readonly settleNativeLifecycleMotion: (settlement: NativeMotionSettlement) => void;
}

interface NativeOverlayReuse {
  readonly key: string;
  readonly plan: NativeOverlayPlan;
  readonly rootEpoch: string;
}

interface NativeOverlaySelection {
  readonly fullFrame: boolean;
  readonly plan: NativeOverlayPlan | null;
  readonly root: UIElement;
}

export function createNativeFacadeReconciler<State>(
  options: NativeFacadeReconcilerOptions<State>,
): NativeFacadeReconciler {
  const overlayFollowups: NativeFacadePendingCommit[] = [];
  let fullFramePending = false;
  let reusableOverlay: NativeOverlayReuse | null = null;
  let paint: NativeSelectionPaintTicket | undefined;
  return Object.freeze({
    reconcile: () => {
      const ticket = paint;
      paint = undefined;
      return reconcileNativeFacade(
        options,
        overlayFollowups,
        () => {
          const pending = fullFramePending;
          fullFramePending = false;
          return pending;
        },
        () => {
          fullFramePending = true;
          reusableOverlay = null;
        },
        () => reusableOverlay,
        (next) => {
          reusableOverlay = next;
        },
        ticket,
      );
    },
    requestSelectionPaint: (ticket: NativeSelectionPaintTicket) => {
      ticket.assertCurrent();
      if (
        paint !== undefined ||
        fullFramePending ||
        overlayFollowups.length !== 0 ||
        !nativeRootIsCurrent(options)
      )
        throw new Error("native selection paint cannot supersede reconciliation work");
      paint = ticket;
    },
    dispose: () => {
      overlayFollowups.length = 0;
      fullFramePending = false;
      reusableOverlay = null;
      options.componentReconciler.dispose();
    },
    discardNativeOverlayFollowups: (rootEpoch: string | bigint) => {
      const value = String(rootEpoch);
      for (let index = overlayFollowups.length - 1; index >= 0; index -= 1) {
        if (overlayFollowups[index]?.context.rootEpoch === value) overlayFollowups.splice(index, 1);
      }
      if (reusableOverlay?.rootEpoch === value) reusableOverlay = null;
    },
    forceNativeFullFrame: () => {
      overlayFollowups.length = 0;
      reusableOverlay = null;
      for (let index = options.pendingCommitQueue.length - 1; index >= 0; index -= 1) {
        if (options.pendingCommitQueue[index]?.nativeOverlayFollowup !== undefined)
          options.pendingCommitQueue.splice(index, 1);
      }
      fullFramePending = true;
      options.setNativeRootEpoch(-1n);
      options.requestReconcile?.("native-overlay-superseded");
    },
    queueNativeOverlayFollowup: (pending: NativeFacadePendingCommit) => {
      if (overlayFollowups.length >= 256) {
        throw new Error("native overlay follow-up queue is full");
      }
      const authority = options.currentAuthority?.();
      if (authority !== undefined && !isNativeFacadeCommitCurrent(pending, authority)) {
        overlayFollowups.length = 0;
        fullFramePending = true;
        reusableOverlay = null;
        options.setNativeRootEpoch(-1n);
        options.requestReconcile?.("native-overlay-superseded");
        return;
      }
      overlayFollowups.push(pending);
      options.setNativeRootEpoch(-1n);
      options.requestReconcile?.("native-overlay");
    },
    settleNativeLifecycleMotion: (settlement: NativeMotionSettlement) => {
      if (
        settlement.lifecycle !== "exit" ||
        !options.componentReconciler.settleLifecycleMotion(settlement.identity, settlement.handle)
      ) {
        return;
      }
      options.setNativeRootEpoch(-1n);
      options.requestReconcile?.("native-lifecycle-motion");
    },
  });
}

function reconcileNativeFacade<State>(
  options: NativeFacadeReconcilerOptions<State>,
  overlayFollowups: NativeFacadePendingCommit[],
  consumeFullFrame: () => boolean,
  markFullFrame: () => void,
  getReusableOverlay: () => NativeOverlayReuse | null,
  setReusableOverlay: (reuse: NativeOverlayReuse | null) => void,
  paint?: NativeSelectionPaintTicket,
): ReturnType<NativeOrchestratorReconciler["reconcile"]> {
  const followup = takeNativeOverlayFollowup(options, overlayFollowups, markFullFrame);
  if (followup !== undefined) return followup;
  if (skipNativeSelectionReconciliation(options, paint)) return null;
  const preparedRoot = options.preparedRootCommit() ?? options.committedRootCommit();
  const viewport =
    preparedRoot?.viewport ??
    (options.rootCommitSource === undefined ? options.viewport : options.committedViewport);
  const root =
    preparedRoot?.root ??
    options.rootProvider?.() ??
    options.source.render(options.source.getSnapshot(), {
      viewport: Object.freeze({ ...viewport }),
    });
  const nativeRoot = preparedRoot?.nativeRoot ?? root;
  const selection = selectNativeOverlayReconciliation(
    options,
    nativeRoot,
    preparedRoot,
    viewport,
    consumeFullFrame,
    getReusableOverlay,
    setReusableOverlay,
  );
  const result = options.componentReconciler.reconcile(selection.root, new Map());
  assertSelectionPaintBatch(paint, result);
  const nativeOverlayRequest = nativeOverlayRequestFor(preparedRoot, result.root, viewport);
  const reusedPlan =
    selection.plan === null || nativeOverlayRequest === null ? null : selection.plan;
  if (reusedPlan === null && selection.plan !== null) setReusableOverlay(null);
  const artifacts = preparedRoot?.artifacts ?? options.interaction?.artifacts;
  const targetBindings =
    artifacts === undefined || artifacts === null
      ? undefined
      : nativeTargetBindings(result.handles, artifacts, preparedRoot?.targetIdentities);
  const context = nativeCommitContext(
    artifacts,
    preparedRoot,
    options.rootEpoch(),
    viewport,
    targetBindings,
    options.styleEnvironment,
    options.profile,
    options.capabilitySnapshot?.(),
    options.modes,
    options.selection?.(),
    options.unicodeProfile,
  );
  // A removed retained node can leave a larger previous paint footprint than
  // the next scene. Start that commit from an empty terminal baseline so the
  // terminal clears the old cells before painting the shorter scene.
  const contextWithBaseline = nativeContextWithBaseline(
    context,
    selection.fullFrame || hasRemovedNativeNodes(result.batch),
  );
  const contextWithOverlay = selectionPaintContext(paint, contextWithBaseline, reusedPlan);
  const nativeOverlayFollowup = createNativeOverlayFollowupIfNeeded({
    artifacts,
    componentReconciler: options.componentReconciler,
    context: contextWithBaseline,
    nativeOverlayPlan: reusedPlan,
    nativeOverlayRequest,
    setReusableOverlay,
    styleEnvironment: options.styleEnvironment,
    targetIdentities: preparedRoot?.targetIdentities,
    theme: options.theme,
    viewport,
  });
  const pending = nativeFacadePendingCommit(
    result.encoded,
    contextWithOverlay,
    result.motionIntents,
    artifacts,
    nativeOverlayFollowup,
    reusedPlan,
  );
  options.pendingCommitQueue.push(withSelectionPaintTicket(pending, paint));
  options.setNativeRootEpoch(preparedRoot?.epoch ?? options.rootEpoch());
  options.setNativeViewportEpoch(options.committedViewportEpoch());
  return Object.freeze({
    submission: Object.freeze({
      bytes: new Uint8Array(result.encoded),
      context: contextWithOverlay,
    }),
    motionIntents: result.motionIntents,
  });
}

function nativeFacadePendingCommit(
  bytes: Uint8Array,
  context: NativeFacadePendingCommit["context"],
  motionIntents: readonly NativeMotionIntent[] | undefined,
  artifacts: InputInteractionArtifactSnapshot | null | undefined,
  nativeOverlayFollowup:
    | ((applied: NativeAppliedCommit) => NativeFacadePendingCommit | null)
    | undefined,
  nativeOverlayPlan: NativeOverlayPlan | null,
): NativeFacadePendingCommit {
  return Object.freeze({
    bytes: new Uint8Array(bytes),
    context,
    ...(motionIntents === undefined ? {} : { motionIntents }),
    ...(artifacts === undefined || artifacts === null ? {} : { artifacts }),
    ...(nativeOverlayFollowup === undefined ? {} : { nativeOverlayFollowup }),
    ...(nativeOverlayPlan === null ? {} : { nativeOverlayPlan }),
  });
}

function createNativeOverlayFollowupIfNeeded(options: {
  readonly artifacts: InputInteractionArtifactSnapshot | null | undefined;
  readonly componentReconciler: IncrementalComponentReconciler;
  readonly context: NativeFacadePendingCommit["context"];
  readonly nativeOverlayPlan: NativeOverlayPlan | null;
  readonly nativeOverlayRequest: NativeOverlayRequest | null;
  readonly setReusableOverlay: (reuse: NativeOverlayReuse | null) => void;
  readonly styleEnvironment: StyleEnvironment;
  readonly targetIdentities: ReadonlyMap<string, string> | undefined;
  readonly theme: StyleTheme;
  readonly viewport: { readonly columns: number; readonly rows: number };
}): ((applied: NativeAppliedCommit) => NativeFacadePendingCommit | null) | undefined {
  if (options.nativeOverlayPlan !== null || options.nativeOverlayRequest === null) {
    return undefined;
  }
  const nativeOverlayRequest = options.nativeOverlayRequest;
  return createNativeOverlayFollowup({
    artifacts: options.artifacts,
    componentReconciler: options.componentReconciler,
    context: options.context,
    nativeOverlayRequest,
    onPlan: (plan) => {
      const key = nativeOverlayReuseKey(nativeOverlayRequest, plan);
      if (key !== null) {
        options.setReusableOverlay({
          key,
          plan,
          rootEpoch: options.context.rootEpoch,
        });
      }
    },
    styleEnvironment: options.styleEnvironment,
    targetIdentities: options.targetIdentities,
    theme: options.theme,
    viewport: options.viewport,
  });
}

function selectNativeOverlayReconciliation<State>(
  options: NativeFacadeReconcilerOptions<State>,
  nativeRoot: UIElement,
  preparedRoot: NativeRootCommit | null,
  viewport: { readonly columns: number; readonly rows: number },
  consumeFullFrame: () => boolean,
  getReusableOverlay: () => NativeOverlayReuse | null,
  setReusableOverlay: (reuse: NativeOverlayReuse | null) => void,
): NativeOverlaySelection {
  const projectedRoot = projectNativeRoot(
    nativeRoot,
    options.theme,
    options.styleEnvironment,
    viewport,
  );
  const candidateOverlayRequest = nativeOverlayRequestFor(preparedRoot, projectedRoot, viewport);
  const reusable = getReusableOverlay();
  const reuseKey =
    candidateOverlayRequest === null
      ? null
      : nativeOverlayReuseKey(candidateOverlayRequest, reusable?.plan ?? null);
  const fullFrame = consumeFullFrame();
  const plan =
    fullFrame || reusable === null || reuseKey === null || reusable.key !== reuseKey
      ? null
      : canReuseNativeOverlayPlan(reusable.plan, preparedRoot, options.componentReconciler)
        ? reusable.plan
        : null;
  if (plan === null) setReusableOverlay(null);
  return Object.freeze({
    fullFrame,
    plan,
    root:
      plan === null
        ? projectedRoot
        : projectNativeRoot(
            hideNativeOverlayRoots(projectedRoot),
            options.theme,
            options.styleEnvironment,
            viewport,
          ),
  });
}

function hasRemovedNativeNodes(batch: {
  readonly operations: readonly { readonly kind: string }[];
}): boolean {
  return batch.operations.some((operation) => operation.kind === "delete");
}

function takeNativeOverlayFollowup<State>(
  options: NativeFacadeReconcilerOptions<State>,
  overlayFollowups: NativeFacadePendingCommit[],
  markFullFrame: () => void,
): NativeOrchestratorReconcileResult | undefined {
  const followup = overlayFollowups.shift();
  if (followup === undefined) return undefined;
  const authority = options.currentAuthority?.();
  if (authority === undefined || isNativeFacadeCommitCurrent(followup, authority)) {
    options.pendingCommitQueue.push(followup);
    options.setNativeRootEpoch(BigInt(followup.context.rootEpoch));
    return Object.freeze({
      submission: Object.freeze({
        bytes: new Uint8Array(followup.bytes),
        context: followup.context,
      }),
      motionIntents: followup.motionIntents ?? Object.freeze([]),
    });
  }
  overlayFollowups.length = 0;
  markFullFrame();
  options.setNativeRootEpoch(-1n);
  return undefined;
}

function nativeRootIsCurrent<State>(options: NativeFacadeReconcilerOptions<State>): boolean {
  return (
    options.rootCommitSource !== undefined &&
    (options.preparedRootCommit()?.epoch ?? options.rootEpoch()) === options.nativeRootEpoch() &&
    options.committedViewportEpoch() === options.nativeViewportEpoch()
  );
}

function nativeContextWithBaseline(
  context: NativeFacadePendingCommit["context"],
  fullFrame: boolean,
): NativeFacadePendingCommit["context"] {
  return Object.freeze({
    ...context,
    ...(fullFrame ? { fullFrame: true } : {}),
  });
}

function nativeContextWithOverlay(
  context: NativeFacadePendingCommit["context"],
  plan: NativeOverlayPlan,
): NativeFacadePendingCommit["context"] {
  return Object.freeze({ ...context, overlays: plan.overlays });
}

function canReuseNativeOverlayPlan(
  plan: NativeOverlayPlan,
  preparedRoot: NativeRootCommit | null,
  componentReconciler: IncrementalComponentReconciler,
): boolean {
  const targetIdentities = preparedRoot?.targetIdentities;
  if (targetIdentities === undefined) return false;
  for (const binding of plan.bindings.values()) {
    const hostIdentity = targetIdentities.get(binding.semanticNode);
    if (hostIdentity === undefined) return false;
    const handle = componentReconciler.handleFor(hostIdentity);
    if (
      handle === null ||
      handle.node.toString(10) !== binding.nativeNode ||
      handle.generation.toString(10) !== binding.generation
    ) {
      return false;
    }
  }
  return true;
}

function nativeOverlayReuseKey(
  request: NativeOverlayRequest,
  resolvedPlan: NativeOverlayPlan | null,
): string | null {
  const scene = request.scene;
  const nativeRoot = request.nativeRoot;
  if (scene === undefined || nativeRoot === undefined) return null;
  const overlayNodeIds = new Set<string>();
  const nodesById = new Map(scene.nodes.map((node) => [node.id, node] as const));
  const collect = (id: string): void => {
    if (overlayNodeIds.has(id)) return;
    const node = nodesById.get(id);
    if (node === undefined) return;
    overlayNodeIds.add(id);
    for (const child of node.children) collect(child);
  };
  for (const node of scene.nodes) {
    if (node.kind === "Overlay") collect(node.id);
  }
  if (overlayNodeIds.size === 0) return null;
  if (scene.nodes.some((node) => overlayNodeIds.has(node.id) && node.anchorId !== undefined)) {
    return null;
  }
  const parentById = new Map<string, string>();
  for (const node of scene.nodes) {
    for (const child of node.children) parentById.set(child, node.id);
  }
  const reusableInputNodeIds = new Set(
    scene.nodes
      .filter((node) => overlayNodeIds.has(node.id))
      .filter((node) =>
        nativeOverlayInputGeometryInvariant(node, parentById, nodesById, resolvedPlan),
      )
      .map((node) => node.id),
  );
  const overlayTrees: unknown[] = [];
  let hasRelativePlacement = false;
  const collectElements = (element: UIElement): void => {
    if (element.kind === "overlay") {
      if (
        element.props.placementColumn !== undefined ||
        element.props.placementRow !== undefined ||
        element.props.placementRight !== undefined ||
        element.props.placementBottom !== undefined
      ) {
        hasRelativePlacement = true;
      }
      overlayTrees.push(nativeOverlayElementKey(element, reusableInputNodeIds));
    } else {
      for (const child of element.children) collectElements(child);
    }
  };
  collectElements(nativeRoot);
  if (overlayTrees.length === 0 || hasRelativePlacement) return null;
  return stringifyNativeOverlayKey({
    columns: request.viewport.columns,
    rows: request.viewport.rows,
    nodes: scene.nodes
      .filter((node) => overlayNodeIds.has(node.id))
      .map((node) => nativeOverlaySceneKeyNode(node, reusableInputNodeIds)),
    geometry: nativeOverlayInputGeometryKey(resolvedPlan, reusableInputNodeIds),
    trees: overlayTrees,
  });
}

function nativeOverlayElementKey(
  element: UIElement,
  reusableInputNodeIds: ReadonlySet<string>,
): unknown {
  const inputId = element.kind === "input" ? nativeOverlayElementId(element) : null;
  return {
    kind: element.kind,
    key: element.key,
    props:
      inputId !== null && reusableInputNodeIds.has(inputId)
        ? nativeOverlayInputKeyProps(element.props)
        : element.props,
    children: element.children.map((child) => nativeOverlayElementKey(child, reusableInputNodeIds)),
  };
}

const NATIVE_INPUT_REUSE_KEYS = new Set([
  "value",
  "text",
  "cursor",
  "selection",
  "selectionStart",
  "selectionEnd",
  "viewport",
  "inputFocused",
  "inputCursor",
  "inputSelectionStart",
  "inputSelectionEnd",
  "inputViewportTopLine",
  "inputViewportLeftColumn",
]);

function nativeOverlayInputKeyProps(props: UIElement["props"]): Readonly<Record<string, unknown>> {
  const normalized: Record<string, unknown> = { ...props };
  for (const key of NATIVE_INPUT_REUSE_KEYS) {
    if (Object.hasOwn(normalized, key)) normalized[key] = "";
  }
  const semantics = normalized.semantics;
  if (isNativeOverlayRecord(semantics)) normalized.semantics = { ...semantics, value: "" };
  return normalized;
}

function nativeOverlayElementId(element: UIElement): string | null {
  const id = element.props.id;
  if (typeof id === "bigint" || typeof id === "number" || typeof id === "string") {
    return String(id);
  }
  return null;
}

function nativeOverlayInputGeometryInvariant(
  node: NonNullable<NativeOverlayRequest["scene"]>["nodes"][number],
  parentById: ReadonlyMap<string, string>,
  nodesById: ReadonlyMap<string, NonNullable<NativeOverlayRequest["scene"]>["nodes"][number]>,
  resolvedPlan: NativeOverlayPlan | null,
): boolean {
  if (node.props.kind !== "input" || node.props.multiline) return false;
  const geometry = nativeOverlayGeometryForNode(resolvedPlan, node.id);
  if (geometry === null) return false;
  const parentId = parentById.get(node.id);
  if (parentId === undefined) return false;
  const relativeHeight =
    node.style.layout.height.kind !== "auto" && node.style.layout.height.kind !== "cells";
  if (
    relativeHeight &&
    (!nativeOverlayAxisIsResolved(parentId, "height", parentById, nodesById) ||
      !nativeOverlayChildAxisIsResolved(node.id, "height", parentId, nodesById))
  ) {
    return false;
  }
  if (node.style.layout.width.kind === "auto") return false;
  if (node.style.layout.width.kind !== "cells") {
    if (
      !nativeOverlayAxisIsResolved(parentId, "width", parentById, nodesById) ||
      !nativeOverlayChildAxisIsResolved(node.id, "width", parentId, nodesById)
    )
      return false;
    return true;
  }
  let ancestorId: string | undefined = parentId;
  while (ancestorId !== undefined) {
    const parent = nodesById.get(ancestorId);
    if (parent === undefined) return false;
    if (parent.kind === "Overlay") return true;
    if (parent.style.layout.width.kind !== "cells" || parent.style.layout.height.kind !== "cells") {
      return false;
    }
    ancestorId = parentById.get(parent.id);
  }
  return false;
}

function nativeOverlayAxisIsResolved(
  nodeId: string,
  axis: "width" | "height",
  parentById: ReadonlyMap<string, string>,
  nodesById: ReadonlyMap<string, NonNullable<NativeOverlayRequest["scene"]>["nodes"][number]>,
): boolean {
  const node = nodesById.get(nodeId);
  if (node === undefined) return false;
  const length = node.style.layout[axis];
  if (length.kind === "cells") return true;
  const parentId = parentById.get(nodeId);
  if (length.kind === "auto") {
    // A root view's automatic size is the viewport. An overlay's automatic
    // size is intrinsic and can therefore change with its input content.
    return parentId === undefined && node.kind !== "Overlay";
  }
  if (
    length.kind === "fraction" &&
    parentId !== undefined &&
    !nativeOverlayChildAxisIsResolved(nodeId, axis, parentId, nodesById)
  ) {
    return false;
  }
  return parentId === undefined
    ? node.kind !== "Overlay"
    : nativeOverlayAxisIsResolved(parentId, axis, parentById, nodesById);
}

function nativeOverlayChildAxisIsResolved(
  childId: string,
  axis: "width" | "height",
  parentId: string,
  nodesById: ReadonlyMap<string, NonNullable<NativeOverlayRequest["scene"]>["nodes"][number]>,
): boolean {
  const child = nodesById.get(childId);
  const parent = nodesById.get(parentId);
  if (child === undefined || parent === undefined) return false;
  const mainAxis = parent.style.layout.direction === "row" ? "width" : "height";
  if (mainAxis !== axis || child.style.layout[axis].kind !== "fraction") return true;
  return parent.children.every((siblingId) => {
    if (siblingId === childId) return true;
    const sibling = nodesById.get(siblingId);
    if (sibling === undefined) return false;
    const length = sibling.style.layout[axis];
    return length.kind === "cells" || length.kind === "percent";
  });
}

function nativeOverlayGeometryForNode(
  plan: NativeOverlayPlan | null,
  semanticNode: string,
): NativeOverlayPlan["overlays"][number] | null {
  if (plan === null) return null;
  for (const descriptor of plan.overlays) {
    if (plan.bindings.get(descriptor.id)?.semanticNode === semanticNode) return descriptor;
  }
  return null;
}

function nativeOverlayInputGeometryKey(
  plan: NativeOverlayPlan | null,
  inputNodeIds: ReadonlySet<string>,
): Readonly<Record<string, unknown>> {
  if (plan === null || inputNodeIds.size === 0) return {};
  const geometry: Record<string, unknown> = {};
  for (const nodeId of inputNodeIds) {
    const descriptor = nativeOverlayGeometryForNode(plan, nodeId);
    if (descriptor === null) continue;
    geometry[nodeId] = {
      x: descriptor.x,
      y: descriptor.y,
      width: descriptor.width,
      height: descriptor.height,
    };
  }
  return geometry;
}

function nativeOverlaySceneKeyNode(
  node: NonNullable<NativeOverlayRequest["scene"]>["nodes"][number],
  reusableInputNodeIds: ReadonlySet<string>,
): unknown {
  if (!reusableInputNodeIds.has(node.id)) return node;
  return {
    ...node,
    props: { ...node.props, value: "" },
    semantics: node.semantics === null ? null : { ...node.semantics, value: "" },
  };
}

function isNativeOverlayRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringifyNativeOverlayKey(value: unknown): string {
  return (
    JSON.stringify(value, (_key, nested: unknown) =>
      typeof nested === "bigint" ? `${nested.toString(10)}n` : nested,
    ) ?? ""
  );
}

function nativeOverlayRequestFor(
  preparedRoot: NativeRootCommit | null,
  nativeRoot: UIElement,
  viewport: { readonly columns: number; readonly rows: number },
): NativeOverlayRequest | null {
  const scene = preparedRoot?.scene;
  if (scene === undefined || !containsNativeOverlay(nativeRoot)) return null;
  return Object.freeze({
    nativeRoot,
    scene,
    ...(preparedRoot?.syntheticNodeIds === undefined
      ? {}
      : { syntheticNodeIds: preparedRoot.syntheticNodeIds }),
    viewport,
  });
}

function createNativeOverlayFollowup(options: {
  readonly artifacts: InputInteractionArtifactSnapshot | null | undefined;
  readonly componentReconciler: IncrementalComponentReconciler;
  readonly context: NativeFacadePendingCommit["context"];
  readonly nativeOverlayRequest: NativeOverlayRequest;
  readonly onPlan: (plan: NativeOverlayPlan) => void;
  readonly styleEnvironment: StyleEnvironment;
  readonly targetIdentities: ReadonlyMap<string, string> | undefined;
  readonly theme: StyleTheme;
  readonly viewport: { readonly columns: number; readonly rows: number };
}): (applied: NativeAppliedCommit) => NativeFacadePendingCommit | null {
  let attempted = false;
  return (applied) => {
    if (attempted) return null;
    attempted = true;
    const plan = buildNativeOverlayPlan(
      options.nativeOverlayRequest,
      { handles: options.componentReconciler.snapshot() },
      { applied },
    );
    if (plan === null) return null;
    const nativeRoot = options.nativeOverlayRequest.nativeRoot;
    if (nativeRoot === undefined) return null;
    const hiddenRoot = hideNativeOverlayRoots(nativeRoot);
    const projectedRoot = projectNativeRoot(
      hiddenRoot,
      options.theme,
      options.styleEnvironment,
      options.viewport,
    );
    const result = options.componentReconciler.reconcile(projectedRoot, new Map());
    const targetBindings =
      options.artifacts === undefined || options.artifacts === null
        ? undefined
        : nativeTargetBindings(result.handles, options.artifacts, options.targetIdentities);
    options.onPlan(plan);
    return Object.freeze({
      bytes: new Uint8Array(result.encoded),
      context: Object.freeze({
        ...options.context,
        ...(targetBindings === undefined ? {} : { targetBindings }),
        overlays: plan.overlays,
        // The natural overlay probe was intentionally discarded before this
        // commit was admitted. Repaint from an empty native output baseline so
        // simultaneous background changes cannot be omitted from the physical
        // frame.
        fullFrame: true,
      }),
      ...(options.artifacts === undefined || options.artifacts === null
        ? {}
        : { artifacts: options.artifacts }),
      motionIntents: result.motionIntents,
      nativeOverlayPlan: plan,
    });
  };
}

function containsNativeOverlay(root: UIElement): boolean {
  return root.kind === "overlay" || root.children.some(containsNativeOverlay);
}

function skipNativeSelectionReconciliation<State>(
  options: NativeFacadeReconcilerOptions<State>,
  paint: NativeSelectionPaintTicket | undefined,
): boolean {
  if (paint === undefined) return nativeRootIsCurrent(options);
  paint.assertCurrent();
  return false;
}
function assertSelectionPaintBatch(
  paint: NativeSelectionPaintTicket | undefined,
  result: ReturnType<IncrementalComponentReconciler["reconcile"]>,
): void {
  if (
    paint !== undefined &&
    (result.usedErrorBoundary ||
      result.motionIntents.length !== 0 ||
      result.batch.operations.some((operation) => operation.kind !== "commit"))
  )
    throw new Error("native selection paint attempted a semantic mutation");
}
function selectionPaintContext(
  paint: NativeSelectionPaintTicket | undefined,
  context: NativeFacadePendingCommit["context"],
  plan: NativeOverlayPlan | null,
): NativeFacadePendingCommit["context"] {
  return paint?.context ?? (plan === null ? context : nativeContextWithOverlay(context, plan));
}
function withSelectionPaintTicket(
  pending: NativeFacadePendingCommit,
  paint: NativeSelectionPaintTicket | undefined,
): NativeFacadePendingCommit {
  return paint === undefined ? pending : Object.freeze({ ...pending, selectionPaint: paint });
}
