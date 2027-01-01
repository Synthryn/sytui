import { cloneNativeCommitContext } from "./host/native-input-publication-private.ts";
import { planDirectOverlays } from "./direct-overlay-plan.ts";
import type { DirectInputHooks } from "./direct-event-types.ts";
import { DirectContextCache } from "./direct-style-states.ts";
import type { NativeSelectionPaintTicket } from "./selection-paint.ts";
import type {
  InputInteractionArtifactSnapshot,
  InputInteractionHost,
  NativeCapabilitySnapshot,
  NativeOrchestratorReconciler,
  NativeOutputProfile,
  NativeTerminalModes,
  NativeTextSelection,
} from "./host/index.ts";
import { type NativeOverlayPlan } from "./jsx/index.ts";
import type { StyleEnvironment, StyleTheme } from "./core/style-types.ts";
import type { UnicodeProfileId } from "./core/unicode-profile.ts";

import { nativeCommitContext } from "./native-facade-context.ts";
import type { NativeFacadeCommitAuthority } from "./native-facade-authority.ts";
import type { NativeFacadePendingCommit } from "./native-facade-commit.ts";
import type { DirectFrameHost, FrameSource } from "./host-source.ts";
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
  readonly forceNativeFullFrame: () => void;
}

export function createNativeFacadeReconciler<State>(
  options: NativeFacadeReconcilerOptions<State>,
): NativeFacadeReconciler {
  let fullFramePending = false;
  // A full frame was dropped unsent. The frame that replaces what it was dropped with is full instead.
  let fullFrameOwed = false;
  let paint: NativeSelectionPaintTicket | undefined;
  return Object.freeze({
    reconcile: () => {
      const ticket = paint;
      paint = undefined;
      if (skipNativeSelectionReconciliation(options, ticket)) return null;
      return reconcileDirectFrame(
        options,
        options.source.direct,
        () => {
          const due = fullFramePending || (ticket === undefined && fullFrameOwed);
          fullFramePending = false;
          if (ticket === undefined) fullFrameOwed = false;
          return due;
        },
        () => {
          fullFrameOwed = true;
        },
        ticket,
      );
    },
    requestSelectionPaint: (ticket: NativeSelectionPaintTicket) => {
      ticket.assertCurrent();
      if (paint !== undefined || fullFramePending || !nativeRootIsCurrent(options))
        throw new Error("native selection paint cannot supersede reconciliation work");
      paint = ticket;
    },
    dispose: () => {
      fullFramePending = false;
      fullFrameOwed = false;
    },
    forceNativeFullFrame: () => {
      fullFramePending = true;
      options.setNativeRootEpoch(-1n);
      options.requestReconcile?.("native-full-frame");
    },
  });
}

const directContextCaches = new WeakMap<DirectFrameHost, DirectContextCache>();

/**
 * The direct React root already produced the frame's SYC1 mutations and interaction artifacts, so
 * nothing is lowered or diffed here: the commit context is synthesized from the artifacts.
 */
function reconcileDirectFrame<State>(
  options: NativeFacadeReconcilerOptions<State>,
  host: DirectFrameHost,
  consumeFullFrame: () => boolean,
  oweFullFrame: () => void,
  paint?: NativeSelectionPaintTicket,
): ReturnType<NativeOrchestratorReconciler["reconcile"]> {
  const preparedRoot = options.preparedRootCommit() ?? options.committedRootCommit();
  const frame = preparedRoot?.direct;
  const artifacts = preparedRoot?.artifacts;
  if (preparedRoot === null || frame === undefined || artifacts === undefined) return null;
  const viewport = preparedRoot.viewport ?? options.committedViewport;
  // An overlay that cannot be placed throws, and the frame stays unsubmitted.
  const plan = planDirectOverlays(host.overlays());
  const changed = !frame.submitted && frame.changed;
  const bytes = frame.submitted ? host.emptyCommit() : frame.encoded;
  frame.submitted = true;
  const scroll = host.events.takeScroll();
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
        takeFocusReveal(options.interaction, changed ? artifacts : null, host.events),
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
  const submitted = cloneNativeCommitContext(selectionPaintContext(paint, context, plan));
  options.pendingCommitQueue.push(
    withSelectionPaintTicket(
      nativeFacadePendingCommit(bytes, submitted, artifacts, plan, () => {
        if (changed) frame.restore();
        if (fullFrame) oweFullFrame();
        if (scroll !== undefined) host.events.returnScroll(scroll);
        if (context.revealFocus === true) options.interaction?.returnFocusReveal();
      }),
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
  built: InputInteractionArtifactSnapshot | null,
  events: Pick<DirectInputHooks, "focusStaysPut">,
): boolean {
  // The host's focus first: artifacts follow it only at the next React commit, and a plain control
  // just changes style on focus. A new tree names the control it is about to focus itself.
  const next = built?.accessibility.focusedNodeId;
  const predicted = typeof next === "string" && /^\d+$/u.test(next) ? BigInt(next) : null;
  const nodeId = interaction?.snapshot.focusedNodeId ?? predicted;
  const owed = interaction?.takeFocusReveal(nodeId) ?? false;
  return owed && nodeId !== null && !events.focusStaysPut(nodeId);
}

function nativeFacadePendingCommit(
  bytes: Uint8Array,
  context: NativeFacadePendingCommit["context"],
  artifacts: InputInteractionArtifactSnapshot | null | undefined,
  nativeOverlayPlan: NativeOverlayPlan | null,
  restore: () => void,
): NativeFacadePendingCommit {
  return Object.freeze({
    bytes: new Uint8Array(bytes),
    context,
    ...(artifacts === undefined || artifacts === null ? {} : { artifacts }),
    ...(nativeOverlayPlan === null ? {} : { nativeOverlayPlan }),
    restore,
  });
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
  return (
    paint?.context ??
    (plan === null ? context : Object.freeze({ ...context, overlays: plan.overlays }))
  );
}
function withSelectionPaintTicket(
  pending: NativeFacadePendingCommit,
  paint: NativeSelectionPaintTicket | undefined,
): NativeFacadePendingCommit {
  return paint === undefined ? pending : Object.freeze({ ...pending, selectionPaint: paint });
}
