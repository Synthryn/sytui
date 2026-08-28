import type {
  InputInteractionHost,
  NativeCapabilitySnapshot,
  NativeOrchestratorReconciler,
  NativeOutputProfile,
  NativeTerminalModes,
} from "@sytui/host-node";
import { type IncrementalComponentReconciler } from "@sytui/jsx";
import type { StyleEnvironment, StyleTheme } from "@sytui/core";

import { nativeCommitContext } from "./native-facade-context.ts";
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
  readonly source: AppSource<State>;
  readonly styleEnvironment: StyleEnvironment;
  readonly theme: StyleTheme;
  readonly viewport: { readonly columns: number; readonly rows: number };
}

export function createNativeFacadeReconciler<State>(
  options: NativeFacadeReconcilerOptions<State>,
): NativeOrchestratorReconciler {
  return Object.freeze({
    reconcile: () => reconcileNativeFacade(options),
    dispose: () => {
      options.componentReconciler.dispose();
    },
  });
}

function reconcileNativeFacade<State>(
  options: NativeFacadeReconcilerOptions<State>,
): ReturnType<NativeOrchestratorReconciler["reconcile"]> {
  if (
    options.rootCommitSource !== undefined &&
    (options.preparedRootCommit()?.epoch ?? options.rootEpoch()) === options.nativeRootEpoch() &&
    options.committedViewportEpoch() === options.nativeViewportEpoch()
  ) {
    return null;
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
  options.pendingCommitQueue.push(
    Object.freeze({
      bytes: new Uint8Array(result.encoded),
      context,
      ...(artifacts === undefined || artifacts === null ? {} : { artifacts }),
    }),
  );
  options.setNativeRootEpoch(preparedRoot?.epoch ?? options.rootEpoch());
  options.setNativeViewportEpoch(options.committedViewportEpoch());
  return Object.freeze({ bytes: result.encoded, context });
}
