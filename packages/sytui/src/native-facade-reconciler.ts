import { cloneNativeCommitContext } from "@sytui/host-node/_private/native-input-publication";
import type { BridgeOverlay } from "@sytui/react";
import {
  directOverlayFollowup,
  directOverlayKey,
  reusableDirectOverlay,
} from "./direct-overlay-followup.ts";
import { directStyleStates } from "./direct-style-states.ts";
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
import type { UIElement } from "./public-types.ts";
import type { DirectFrameHost, FrameSource } from "./host-source.ts";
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
  readonly source: FrameSource<State>;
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
  /** Set by the direct path: the bridge subtrees the plan was made for. */
  readonly overlays?: readonly BridgeOverlay[];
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
  if (options.source.direct !== undefined) {
    return reconcileDirectFrame(
      options,
      options.source.direct,
      consumeFullFrame,
      getReusableOverlay,
      setReusableOverlay,
      paint,
    );
  }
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
    takeFocusReveal(options.interaction, artifacts),
  );
  const contextWithBaseline = nativeContextWithBaseline(context, selection.fullFrame);
  const contextWithOverlay = cloneNativeCommitContext(
    selectionPaintContext(paint, contextWithBaseline, reusedPlan),
  );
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

/**
 * The direct React root already produced the frame's SYC1 mutations and complete interaction
 * artifacts, so nothing is lowered or diffed here: the commit context is synthesized from the
 * artifacts, with the identity binding between public and native node ids.
 */
function reconcileDirectFrame<State>(
  options: NativeFacadeReconcilerOptions<State>,
  host: DirectFrameHost,
  consumeFullFrame: () => boolean,
  getReusableOverlay: () => NativeOverlayReuse | null,
  setReusableOverlay: (reuse: NativeOverlayReuse | null) => void,
  paint?: NativeSelectionPaintTicket,
): ReturnType<NativeOrchestratorReconciler["reconcile"]> {
  const preparedRoot = options.preparedRootCommit() ?? options.committedRootCommit();
  const frame = preparedRoot?.direct;
  const artifacts = preparedRoot?.artifacts;
  if (preparedRoot === null || frame === undefined || artifacts === undefined) return null;
  const viewport = preparedRoot.viewport ?? options.committedViewport;
  const changed = !frame.submitted && frame.changed;
  const bytes = frame.submitted ? host.emptyCommit() : frame.encoded;
  frame.submitted = true;
  const targetBindings = Object.freeze(
    artifacts.targets.map((target) => {
      const node = target.nodeId.toString(10);
      return Object.freeze({
        publicNode: node,
        nativeNode: node,
        generation: host.generationOf(target.nodeId).toString(10),
      });
    }),
  );
  const fullFrame = consumeFullFrame();
  const base = nativeContextWithBaseline(
    nativeCommitContext(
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
      takeFocusReveal(options.interaction, artifacts),
    ),
    fullFrame,
  );
  const context = Object.freeze({
    ...base,
    styleStates: directStyleStates(
      targetBindings,
      artifacts,
      host.styleNodes(),
      host.styleEvidence(),
      (node) => host.generationOf(node),
      host.defaultFocusTarget(),
    ),
  });
  const overlays = host.overlays();
  const key = directOverlayKey(viewport);
  const reused =
    fullFrame || changed || overlays.length === 0
      ? null
      : reusableDirectOverlay(getReusableOverlay(), overlays, key);
  if (reused === null) setReusableOverlay(null);
  const followup =
    reused !== null || overlays.length === 0
      ? undefined
      : directOverlayFollowup({
          overlays,
          emptyCommit: () => host.emptyCommit(),
          context,
          artifacts,
          remember: (reuse) => setReusableOverlay({ ...reuse, rootEpoch: context.rootEpoch }),
        });
  const submitted = cloneNativeCommitContext(selectionPaintContext(paint, context, reused));
  options.pendingCommitQueue.push(
    withSelectionPaintTicket(
      nativeFacadePendingCommit(bytes, submitted, undefined, artifacts, followup, reused),
      paint,
    ),
  );
  options.setNativeRootEpoch(preparedRoot.epoch);
  options.setNativeViewportEpoch(options.committedViewportEpoch());
  return Object.freeze({
    submission: Object.freeze({ bytes: new Uint8Array(bytes), context: submitted }),
    motionIntents: Object.freeze([]),
  });
}

function takeFocusReveal(
  interaction: NativeFacadeReconcilerOptions<unknown>["interaction"],
  artifacts: InputInteractionArtifactSnapshot | null | undefined,
): boolean {
  const focused = artifacts?.accessibility.focusedNodeId;
  const nodeId = typeof focused === "string" && /^\d+$/u.test(focused) ? BigInt(focused) : null;
  return interaction?.takeFocusReveal(nodeId) ?? false;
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
      const key = nativeOverlayReuseKey(nativeOverlayRequest);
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
    candidateOverlayRequest === null ? null : nativeOverlayReuseKey(candidateOverlayRequest);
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
    root: projectedRoot,
  });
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

function nativeOverlayReuseKey(request: NativeOverlayRequest): string | null {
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
  const reusableInputNodeIds = new Set(
    scene.nodes
      .filter((node) => overlayNodeIds.has(node.id))
      .filter((node) => node.props.kind === "input" && !node.props.multiline)
      .map((node) => node.id),
  );
  const overlayTrees: unknown[] = [];
  let hasRelativePlacement = false;
  const collectElements = (element: UIElement, withinOverlay = false): void => {
    if (element.kind === "overlay") {
      if (
        element.props.placementColumn !== undefined ||
        element.props.placementRow !== undefined ||
        element.props.placementRight !== undefined ||
        element.props.placementBottom !== undefined
      ) {
        hasRelativePlacement = true;
      }
      if (!withinOverlay) overlayTrees.push(nativeOverlayElementKey(element, reusableInputNodeIds));
    }
    for (const child of element.children)
      collectElements(child, withinOverlay || element.kind === "overlay");
  };
  collectElements(nativeRoot);
  if (overlayTrees.length === 0 || hasRelativePlacement) return null;
  return stringifyNativeOverlayKey({
    columns: request.viewport.columns,
    rows: request.viewport.rows,
    nodes: scene.nodes
      .filter((node) => overlayNodeIds.has(node.id))
      .map((node) => nativeOverlaySceneKeyNode(node, reusableInputNodeIds)),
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
    const projectedRoot = projectNativeRoot(
      nativeRoot,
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
