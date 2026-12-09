import { cloneNativeCommitContext } from "./host/native-input-publication-private.ts";
import {
  directOverlayFollowup,
  directOverlayKey,
  reusableDirectOverlay,
  withSubmissionTransaction,
} from "./direct-overlay-followup.ts";
import { DirectContextCache } from "./direct-style-states.ts";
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
  NativeTextSelection,
} from "./host/index.ts";
import { type NativeOverlayPlan, type NativeMotionIntent } from "./jsx/index.ts";
import type { StyleEnvironment, StyleTheme } from "./core/style-types.ts";
import type { UnicodeProfileId } from "./core/unicode-profile.ts";

import { nativeCommitContext } from "./native-facade-context.ts";
import {
  isNativeFacadeCommitCurrent,
  type NativeFacadeCommitAuthority,
} from "./native-facade-authority.ts";
import type { NativeFacadePendingCommit } from "./native-facade-commit.ts";
import { removeQueuedNativeCommit } from "./native-facade-root-support.ts";
import type {
  DirectFrameHost,
  DirectFramePayload,
  DirectOverlayRequest,
  FrameSource,
} from "./host-source.ts";
import type { NativeRootCommit, NativeRootCommitSource } from "./native-root.ts";

export interface NativeFacadeReconcilerOptions<State> {
  readonly committedRootCommit: () => NativeRootCommit | null;
  readonly committedViewport: { readonly columns: number; readonly rows: number };
  readonly committedViewportEpoch: () => bigint;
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
  readonly rootCommitSource: NativeRootCommitSource;
  readonly rootEpoch: () => bigint;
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
}

interface NativeOverlayReuse {
  readonly key: string;
  readonly plan: NativeOverlayPlan;
  readonly rootEpoch: string;
  /** Set by the direct path: the overlay requests the plan was made for. */
  readonly overlays?: readonly DirectOverlayRequest[];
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
          removeQueuedNativeCommit(options.pendingCommitQueue, index);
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
  return reconcileDirectFrame(
    options,
    options.source.direct,
    consumeFullFrame,
    getReusableOverlay,
    setReusableOverlay,
    paint,
  );
}

/**
 * The direct React root already produced the frame's SYC1 mutations and complete interaction
 * artifacts, so nothing is lowered or diffed here: the commit context is synthesized from the
 * artifacts, with the identity binding between public and native node ids.
 */
const directContextCaches = new WeakMap<DirectFrameHost, DirectContextCache>();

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
  const scroll = host.events.takeScroll();
  const scrolling = scroll !== undefined && scroll.commands.length > 0;
  const cache = directContextCaches.get(host) ?? new DirectContextCache();
  directContextCaches.set(host, cache);
  const targetBindings = cache.bindings(artifacts, (node) => host.generationOf(node));
  const fullFrame = consumeFullFrame();
  const context = nativeContextWithBaseline(
    nativeCommitContext({
      artifacts,
      preparedRoot,
      rootEpoch: options.rootEpoch(),
      viewport,
      targetBindings,
      styleEnvironment: options.styleEnvironment,
      profile: options.profile,
      capabilitySnapshot: options.capabilitySnapshot?.(),
      modes: options.modes,
      selection: options.selection?.(),
      unicodeProfile: options.unicodeProfile,
      // A press focuses its target under the pointer, so a browser never scrolls it into view:
      // doing so would slide it away and, for a tall expanded card, lose the feed's tail-follow.
      // Other focus waits for the release, then reveals.
      revealFocus:
        !host.events.pointerHeld() &&
        takeFocusReveal(options.interaction, artifacts, host.events.pointerFocus()),
      styleStates: cache.styleStates(
        targetBindings,
        artifacts,
        host.styleNodes(),
        host.styleEvidence(),
        (node) => host.generationOf(node),
        host.defaultFocusTarget(),
      ),
      scroll,
    }),
    fullFrame,
  );
  const overlays = host.overlays();
  const key = directOverlayKey(viewport);
  const reused =
    // A scroll in this commit or the last moves anchors: the plan reads their applied rects.
    fullFrame || changed || scrolling || host.events.scrollMoved() || overlays.length === 0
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
      nativeFacadePendingCommit(
        bytes,
        submitted,
        undefined,
        artifacts,
        followup,
        reused,
        changed ? frame : undefined,
      ),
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
  pointerFocus: bigint | null,
): boolean {
  const focused = artifacts?.accessibility.focusedNodeId;
  const nodeId = typeof focused === "string" && /^\d+$/u.test(focused) ? BigInt(focused) : null;
  const owed = interaction?.takeFocusReveal(nodeId) ?? false;
  return owed && nodeId !== pointerFocus;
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
  direct: DirectFramePayload | undefined,
): NativeFacadePendingCommit {
  return Object.freeze({
    bytes: new Uint8Array(bytes),
    context,
    ...(motionIntents === undefined ? {} : { motionIntents }),
    ...(artifacts === undefined || artifacts === null ? {} : { artifacts }),
    ...(nativeOverlayFollowup === undefined ? {} : { nativeOverlayFollowup }),
    ...(nativeOverlayPlan === null ? {} : { nativeOverlayPlan }),
    ...(direct === undefined ? {} : { direct }),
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
    const submitted = withSubmissionTransaction(followup, () =>
      options.source.direct.emptyCommit(),
    );
    options.pendingCommitQueue.push(submitted);
    options.setNativeRootEpoch(BigInt(submitted.context.rootEpoch));
    return Object.freeze({
      submission: Object.freeze({
        bytes: new Uint8Array(submitted.bytes),
        context: submitted.context,
      }),
      motionIntents: submitted.motionIntents ?? Object.freeze([]),
    });
  }
  overlayFollowups.length = 0;
  markFullFrame();
  options.setNativeRootEpoch(-1n);
  return undefined;
}

function nativeRootIsCurrent<State>(options: NativeFacadeReconcilerOptions<State>): boolean {
  return (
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

function skipNativeSelectionReconciliation<State>(
  options: NativeFacadeReconcilerOptions<State>,
  paint: NativeSelectionPaintTicket | undefined,
): boolean {
  if (paint === undefined) return nativeRootIsCurrent(options);
  paint.assertCurrent();
  return false;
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
