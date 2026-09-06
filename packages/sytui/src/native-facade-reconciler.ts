import type {
  InputInteractionArtifactSnapshot,
  InputInteractionHost,
  NativeAppliedCommit,
  NativeCapabilitySnapshot,
  NativeCommitSubmission,
  NativeOrchestratorReconciler,
  NativeOutputProfile,
  NativeTerminalModes,
} from "@sytui/host-node";
import {
  buildNativeOverlayPlan,
  hideNativeOverlayRoots,
  type IncrementalComponentReconciler,
  type NativeOverlayRequest,
} from "@sytui/jsx";
import type { StyleEnvironment, StyleTheme } from "@sytui/core";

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
  readonly currentAuthority?: () => NativeFacadeCommitAuthority;
  readonly nativeRootEpoch: () => bigint;
  readonly nativeViewportEpoch: () => bigint;
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly profile: NativeOutputProfile | undefined;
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
  readonly discardNativeOverlayFollowups: (rootEpoch: string | bigint) => void;
  readonly forceNativeFullFrame: () => void;
  readonly queueNativeOverlayFollowup: (pending: NativeFacadePendingCommit) => void;
}

export function createNativeFacadeReconciler<State>(
  options: NativeFacadeReconcilerOptions<State>,
): NativeFacadeReconciler {
  const overlayFollowups: NativeFacadePendingCommit[] = [];
  let fullFramePending = false;
  return Object.freeze({
    reconcile: () =>
      reconcileNativeFacade(
        options,
        overlayFollowups,
        () => {
          const pending = fullFramePending;
          fullFramePending = false;
          return pending;
        },
        () => {
          fullFramePending = true;
        },
      ),
    dispose: () => {
      overlayFollowups.length = 0;
      fullFramePending = false;
      options.componentReconciler.dispose();
    },
    discardNativeOverlayFollowups: (rootEpoch: string | bigint) => {
      const value = String(rootEpoch);
      for (let index = overlayFollowups.length - 1; index >= 0; index -= 1) {
        if (overlayFollowups[index]?.context.rootEpoch === value) overlayFollowups.splice(index, 1);
      }
    },
    forceNativeFullFrame: () => {
      overlayFollowups.length = 0;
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
): ReturnType<NativeOrchestratorReconciler["reconcile"]> {
  const followup = takeNativeOverlayFollowup(options, overlayFollowups, markFullFrame);
  if (followup !== undefined) return followup;
  if (nativeRootIsCurrent(options)) return null;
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
  const result = options.componentReconciler.reconcile(
    projectNativeRoot(nativeRoot, options.theme, options.styleEnvironment, viewport),
    new Map(),
  );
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
  );
  // A removed retained node can leave a larger previous paint footprint than
  // the next scene. Start that commit from an empty terminal baseline so the
  // terminal clears the old cells before painting the shorter scene.
  const contextWithBaseline = nativeContextWithBaseline(
    context,
    consumeFullFrame() || hasRemovedNativeNodes(result.batch),
  );
  const nativeOverlayRequest = nativeOverlayRequestFor(preparedRoot, result.root, viewport);
  options.pendingCommitQueue.push(
    Object.freeze({
      bytes: new Uint8Array(result.encoded),
      context: contextWithBaseline,
      ...(artifacts === undefined || artifacts === null ? {} : { artifacts }),
      ...(nativeOverlayRequest === null
        ? {}
        : {
            nativeOverlayFollowup: createNativeOverlayFollowup({
              artifacts,
              componentReconciler: options.componentReconciler,
              context: contextWithBaseline,
              nativeOverlayRequest,
              styleEnvironment: options.styleEnvironment,
              theme: options.theme,
              targetIdentities: preparedRoot?.targetIdentities,
              viewport,
            }),
          }),
    }),
  );
  options.setNativeRootEpoch(preparedRoot?.epoch ?? options.rootEpoch());
  options.setNativeViewportEpoch(options.committedViewportEpoch());
  return Object.freeze({ bytes: result.encoded, context: contextWithBaseline });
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
): NativeCommitSubmission | undefined {
  const followup = overlayFollowups.shift();
  if (followup === undefined) return undefined;
  const authority = options.currentAuthority?.();
  if (authority === undefined || isNativeFacadeCommitCurrent(followup, authority)) {
    options.pendingCommitQueue.push(followup);
    options.setNativeRootEpoch(BigInt(followup.context.rootEpoch));
    return Object.freeze({ bytes: new Uint8Array(followup.bytes), context: followup.context });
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
      nativeOverlayPlan: plan,
    });
  };
}

function containsNativeOverlay(root: UIElement): boolean {
  return root.kind === "overlay" || root.children.some(containsNativeOverlay);
}
