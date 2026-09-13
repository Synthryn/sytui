import {
  createNativeSession,
  type InputInteractionArtifactSnapshot,
  type NativeAppliedCommit,
  type NativeCommitAcknowledgement,
  type NativeCommitContext,
  type NativeInteractionGeometry,
  type NativeSemanticEvent,
  type NativeSessionHandle,
} from "@sytui/host-node";
import {
  DEFAULT_UNICODE_PROFILE,
  resolveStyleEnvironment,
  resolveTheme,
  resolvedThemeProfileHash,
  type ResolvedStyleEnvironment,
  type ResolvedTheme,
  type StyleEnvironment,
  type StyleTheme,
  type UnicodeProfileId,
} from "@sytui/core";
import type { AccessibilitySnapshot, SceneSnapshot } from "@sytui/spec";
import {
  createComponentReconciler,
  projectNativeTree,
  type SliceHandle,
  type UIElement,
} from "@sytui/jsx";

import type {
  ComponentTestNativeOutput,
  ComponentTestViewport,
  NativeComponentRenderEvidence,
  NativeRenderedComponent,
} from "./component-renderer-types.ts";
import type { ComponentSemanticRender } from "./component-renderer-commit.ts";
import { nativeCellFrame, nativeLayoutEvidence } from "./component-renderer-native-frame.ts";
import {
  buildNativeOverlayPlan,
  hideNativeOverlayRoots,
  normalizeNativeOverlayCommit,
  resolveNativeElement,
  type NativeOverlayPlan,
} from "./component-renderer-native-overlay.ts";
import {
  projectNativeArtifacts,
  projectNativeInteraction,
} from "./component-renderer-native-interaction.ts";
import { commitDisposal } from "./component-renderer-native-disposal.ts";
import {
  concatNativeOutput,
  MAX_NATIVE_OUTPUT_BYTES,
  offsetNativeAnsiSpans,
} from "./component-renderer-native-output.ts";

const MAX_NATIVE_DRAIN = 128;
const MAX_NATIVE_READY_TURNS = 256;
const NATIVE_HOST_SESSION = 1n;

type NativeSynchronousSession = NativeSessionHandle &
  Required<Pick<NativeSessionHandle, "waitForCommit">>;

interface NativeAdmittedComponentCommit {
  readonly acknowledgement: NativeCommitAcknowledgement;
  readonly bytes: Uint8Array;
  readonly context: NativeCommitContext;
  readonly overlayPlan: NativeOverlayPlan | null;
  readonly handles: ReadonlyMap<string, SliceHandle>;
}

class NativeCommitDrainError extends Error {
  readonly transaction: string | null;
  readonly recoveryRequired: boolean;
  readonly original: unknown;

  constructor(original: unknown, transaction: string | null, recoveryRequired: boolean) {
    super(original instanceof Error ? original.message : "native commit drain failed", {
      cause: original,
    });
    this.name = "NativeCommitDrainError";
    this.original = original;
    this.transaction = transaction;
    this.recoveryRequired = recoveryRequired;
  }
}

export interface NativeComponentCommit extends ComponentTestNativeOutput {
  readonly applied: NativeAppliedCommit;
}

export interface NativeComponentRenderRequest {
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly element?: UIElement;
  /** The semantic projection's resolved tree, not the authored JSX tree. */
  readonly nativeRoot?: UIElement;
  readonly scene?: SceneSnapshot;
  /** Maps public semantic IDs to retained host identities. */
  readonly targetIdentities?: ReadonlyMap<string, string>;
  /** IDs allocated only for surface wrappers and excluded from public targets. */
  readonly syntheticNodeIds?: ReadonlySet<string>;
  readonly unicodeProfile?: UnicodeProfileId;
  readonly themeProfileHash?: string;
  readonly theme?: StyleTheme;
  readonly styleEnvironment?: StyleEnvironment;
  readonly viewport: ComponentTestViewport;
  /** Compatibility input for callers compiled against the pre-native shape. */
  readonly rendered?: LegacyRenderedComponent;
}

interface LegacyRenderedComponent {
  readonly element: UIElement;
  readonly scene: SceneSnapshot;
  readonly result?: NativeComponentRenderEvidence;
}

/** Owns the native session used by one component-test renderer. */
export class NativeComponentRenderer {
  readonly #session: NativeSynchronousSession;
  readonly #reconciler: ReturnType<typeof createComponentReconciler>;
  #lastCommit: NativeComponentCommit | null = null;
  #lastContext: NativeCommitContext | null = null;
  #disposed = false;

  constructor(_sessionGeneration: bigint) {
    const session = createNativeSession({ headless: true });
    try {
      if (!hasNativeSynchronousCommit(session)) {
        throw new Error("native component renderer requires bounded native commit completion");
      }
      this.#session = session;
      // The native engine owns one handle namespace; semantic generations stay
      // in the commit context and must not become handle-session identities.
      this.#reconciler = createComponentReconciler({ session: NATIVE_HOST_SESSION });
    } catch (cause: unknown) {
      session.dispose();
      throw cause;
    }
  }

  commit(request: NativeComponentRenderRequest): NativeComponentCommit {
    const admitted = this.#admitCommit(request);
    waitForNativeCommit(this.#session, admitted.acknowledgement.transaction);
    const natural = this.#publishCommitWithRecovery(admitted);
    const plan = buildNativeOverlayPlan(request, admitted, natural);
    if (plan === null) return natural;
    const hiddenElement = hideNativeOverlayRoots(resolveNativeElement(request));
    const finalAdmission = this.#admitCommit(request, false, plan, hiddenElement);
    waitForNativeCommit(this.#session, finalAdmission.acknowledgement.transaction);
    const final = this.#publishCommitWithRecovery(finalAdmission);
    return this.#publishOverlayCommit(natural, final);
  }

  /**
   * Await a native completion without monopolizing the JavaScript event loop.
   * The synchronous commit boundary remains for compatibility with the
   * renderer constructor; callers that can yield should prefer this method.
   */
  async commitAsync(request: NativeComponentRenderRequest): Promise<NativeComponentCommit> {
    const admitted = this.#admitCommit(request);
    await waitForNativeCommitAsync(this.#session, admitted.acknowledgement.transaction);
    const natural = await this.#publishCommitWithRecoveryAsync(admitted);
    const plan = buildNativeOverlayPlan(request, admitted, natural);
    if (plan === null) return natural;
    const hiddenElement = hideNativeOverlayRoots(resolveNativeElement(request));
    const finalAdmission = this.#admitCommit(request, false, plan, hiddenElement);
    await waitForNativeCommitAsync(this.#session, finalAdmission.acknowledgement.transaction);
    const final = await this.#publishCommitWithRecoveryAsync(finalAdmission);
    return this.#publishOverlayCommit(natural, final);
  }

  #admitCommit(
    request: NativeComponentRenderRequest,
    fullFrame = false,
    overlayPlan: NativeOverlayPlan | null = null,
    elementOverride?: UIElement,
  ): NativeAdmittedComponentCommit {
    if (this.#disposed) throw new Error("native component renderer is disposed");
    const element = elementOverride ?? resolveNativeElement(request);
    const scene = request.scene ?? request.rendered?.scene;
    if (element === undefined || scene === undefined) {
      throw new Error("native component renderer requires a semantic element and scene");
    }
    const styleEnvironment = request.styleEnvironment ?? request.rendered?.result?.styleEnvironment;
    const theme = request.theme ?? request.rendered?.result?.theme;
    const environmentResult = resolveStyleEnvironment(styleEnvironment, theme?.colorDepth);
    if (!environmentResult.ok) {
      throw new Error(
        `native component style environment was invalid: ${environmentResult.error.received.join(", ")}`,
      );
    }
    const nativeElement = projectNativeTree(element, theme, styleEnvironment, request.viewport);
    const reconciled = this.#reconciler.reconcile(nativeElement);
    const targetIdentities = request.targetIdentities;
    const syntheticNodeIds = request.syntheticNodeIds ?? new Set<string>();
    const targetBindings = request.artifacts.targets.flatMap((target) => {
      const publicNode = target.nodeId.toString(10);
      if (syntheticNodeIds.has(publicNode)) return [];
      if (targetIdentities === undefined) return [];
      const identity = targetIdentities.get(publicNode);
      if (identity === undefined) {
        throw new Error(`native target identity ${publicNode} is missing from semantic projection`);
      }
      const handle = reconciled.handles.get(identity);
      if (handle === undefined) {
        throw new Error(`native target identity ${publicNode} has no retained host handle`);
      }
      return [
        Object.freeze({
          publicNode,
          nativeNode: handle.node.toString(10),
          generation: handle.generation.toString(10),
        }),
      ];
    });
    const context: NativeCommitContext = Object.freeze({
      sessionGeneration: request.artifacts.sessionGeneration,
      sceneRevision: request.artifacts.sceneRevision,
      rootEpoch: request.artifacts.sceneRevision,
      columns: request.viewport.columns,
      rows: request.viewport.rows,
      colorDepth: environmentResult.value.colorDepth,
      noColor: environmentResult.value.noColor,
      reducedMotion: environmentResult.value.reducedMotion,
      targetBindings: Object.freeze(targetBindings),
      ...(request.unicodeProfile === undefined ? {} : { unicodeProfile: request.unicodeProfile }),
      ...(overlayPlan === null ? {} : { overlays: overlayPlan.overlays }),
      ...(fullFrame ? { fullFrame: true } : {}),
    });
    return this.#admitEncodedCommit(reconciled.encoded, context, overlayPlan, reconciled.handles);
  }

  #admitEncodedCommit(
    encoded: Uint8Array,
    context: NativeCommitContext,
    overlayPlan: NativeOverlayPlan | null = null,
    handles: ReadonlyMap<string, SliceHandle> = new Map(),
  ): NativeAdmittedComponentCommit {
    const commitWithContext = this.#session.commitWithContext;
    if (commitWithContext === undefined) {
      throw new Error("native component renderer requires contextual native commits");
    }
    const bytes = new Uint8Array(encoded);
    const acknowledgement = commitWithContext.call(this.#session, bytes, context);
    return Object.freeze({ acknowledgement, bytes, context, handles, overlayPlan });
  }

  #publishCommitWithRecovery(admitted: NativeAdmittedComponentCommit): NativeComponentCommit {
    try {
      const published = this.#publishCommit(admitted.acknowledgement, admitted.overlayPlan);
      this.#lastContext = admitted.context;
      return published;
    } catch (error: unknown) {
      if (!canRecoverNativeCommit(error, admitted.acknowledgement, admitted.context)) {
        throw unwrapNativeCommitError(error);
      }
      const recovery = this.#admitEncodedCommit(
        admitted.bytes,
        {
          ...admitted.context,
          fullFrame: true,
          recoveryOfTransaction: admitted.acknowledgement.transaction,
        },
        admitted.overlayPlan,
        admitted.handles,
      );
      waitForNativeCommit(this.#session, recovery.acknowledgement.transaction);
      try {
        const published = this.#publishCommit(recovery.acknowledgement, recovery.overlayPlan);
        this.#lastContext = recovery.context;
        return published;
      } catch (recoveryError: unknown) {
        throw unwrapNativeCommitError(recoveryError);
      }
    }
  }

  async #publishCommitWithRecoveryAsync(
    admitted: NativeAdmittedComponentCommit,
  ): Promise<NativeComponentCommit> {
    try {
      const published = this.#publishCommit(admitted.acknowledgement, admitted.overlayPlan);
      this.#lastContext = admitted.context;
      return published;
    } catch (error: unknown) {
      if (!canRecoverNativeCommit(error, admitted.acknowledgement, admitted.context)) {
        throw unwrapNativeCommitError(error);
      }
      const recovery = this.#admitEncodedCommit(
        admitted.bytes,
        {
          ...admitted.context,
          fullFrame: true,
          recoveryOfTransaction: admitted.acknowledgement.transaction,
        },
        admitted.overlayPlan,
        admitted.handles,
      );
      await waitForNativeCommitAsync(this.#session, recovery.acknowledgement.transaction);
      try {
        const published = this.#publishCommit(recovery.acknowledgement, recovery.overlayPlan);
        this.#lastContext = recovery.context;
        return published;
      } catch (recoveryError: unknown) {
        throw unwrapNativeCommitError(recoveryError);
      }
    }
  }

  #publishCommit(
    acknowledgement: NativeCommitAcknowledgement,
    overlayPlan: NativeOverlayPlan | null = null,
  ): NativeComponentCommit {
    const sourceApplied = drainApplied(this.#session, acknowledgement);
    const applied =
      overlayPlan === null
        ? sourceApplied
        : normalizeNativeOverlayCommit(sourceApplied, overlayPlan);
    const output = this.#drainOutput();
    const result: NativeComponentCommit = Object.freeze({
      acknowledgement,
      applied,
      diagnostics: this.#session.diagnostics(),
      geometry: applied.geometry,
      output,
    });
    this.#lastCommit = result;
    return result;
  }

  #publishOverlayCommit(
    natural: NativeComponentCommit,
    final: NativeComponentCommit,
  ): NativeComponentCommit {
    const naturalOutputBytes = natural.output.byteLength;
    const applied = offsetNativeAnsiSpans(final.applied, naturalOutputBytes);
    const result: NativeComponentCommit = Object.freeze({
      ...final,
      applied,
      output: concatNativeOutput(natural.output, final.output),
    });
    this.#lastCommit = result;
    return result;
  }

  get lastCommit(): NativeComponentCommit | null {
    return this.#lastCommit;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const failures: unknown[] = [];
    try {
      const disposal = this.#reconciler.dispose();
      if (!this.#session.isDisposed()) {
        const acknowledgement = commitDisposal(
          this.#session,
          disposal,
          this.#lastContext,
          this.#lastCommit?.acknowledgement.transaction ?? null,
        );
        waitForNativeCommit(this.#session, acknowledgement.transaction);
        this.#publishCommit(acknowledgement);
      }
    } catch (cause: unknown) {
      failures.push(cause);
    }
    try {
      this.#session.dispose();
    } catch (cause: unknown) {
      failures.push(cause);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "native component disposal failed");
  }

  async disposeAsync(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    const failures: unknown[] = [];
    try {
      const disposal = this.#reconciler.dispose();
      if (!this.#session.isDisposed()) {
        const acknowledgement = commitDisposal(
          this.#session,
          disposal,
          this.#lastContext,
          this.#lastCommit?.acknowledgement.transaction ?? null,
        );
        await waitForNativeCommitAsync(this.#session, acknowledgement.transaction);
        this.#publishCommit(acknowledgement);
      }
    } catch (cause: unknown) {
      failures.push(cause);
    }
    try {
      this.#session.dispose();
    } catch (cause: unknown) {
      failures.push(cause);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "native component disposal failed");
  }

  #drainOutput(): Uint8Array {
    const output: number[] = [];
    while (this.#session.pendingOutput() > 0) {
      const chunk = this.#session.drainOutput(MAX_NATIVE_OUTPUT_BYTES - output.length);
      for (const byte of chunk) output.push(byte);
      if (output.length > MAX_NATIVE_OUTPUT_BYTES) {
        throw new Error("native component output exceeded its bounded capture limit");
      }
    }
    return Uint8Array.from(output);
  }
}

function drainApplied(
  session: NativeSessionHandle,
  acknowledgement: NativeCommitAcknowledgement,
): NativeAppliedCommit {
  let events: readonly NativeSemanticEvent[];
  try {
    events = session.drainEvents(MAX_NATIVE_DRAIN);
  } catch (error: unknown) {
    const recoveryState = session.failedCommitRequiresRecovery?.();
    const transaction = session.failedCommitTransaction?.() ?? null;
    throw new NativeCommitDrainError(
      error,
      transaction,
      recoveryState ?? transaction === acknowledgement.transaction,
    );
  }
  const event = events.find((candidate) => candidate.transaction === acknowledgement.transaction);
  const applied = event?.applied;
  if (applied === undefined) {
    throw new Error(
      `native commit ${acknowledgement.transaction} did not produce an applied witness`,
    );
  }
  return applied;
}

function canRecoverNativeCommit(
  error: unknown,
  acknowledgement: NativeCommitAcknowledgement,
  context: NativeCommitContext,
): error is NativeCommitDrainError {
  return (
    error instanceof NativeCommitDrainError &&
    error.recoveryRequired &&
    error.transaction === acknowledgement.transaction &&
    context.fullFrame !== true
  );
}

function unwrapNativeCommitError(error: unknown): unknown {
  return error instanceof NativeCommitDrainError ? error.original : error;
}

function hasNativeSynchronousCommit(
  session: NativeSessionHandle,
): session is NativeSynchronousSession {
  return session.waitForCommit !== undefined;
}

function waitForNativeCommit(session: NativeSynchronousSession, transaction: string): void {
  if (session.waitForCommit(transaction)) return;
  throw new Error(
    `native commit ${transaction} did not become ready before the bounded native completion deadline`,
  );
}

async function waitForNativeCommitAsync(
  session: NativeSessionHandle,
  transaction: string,
): Promise<void> {
  const pendingReady = session.pendingReadyEvents;
  for (let turn = 0; turn < MAX_NATIVE_READY_TURNS; turn += 1) {
    const ready = pendingReady === undefined ? session.pendingEvents() : pendingReady.call(session);
    if (ready > 0) return;
    await nextNativeTurn();
  }
  throw new Error(
    `native commit ${transaction} did not become ready within ${MAX_NATIVE_READY_TURNS} event-loop turns`,
  );
}

function nextNativeTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

interface NativePresentation {
  readonly unicodeProfileHash: string;
  readonly themeProfileHash: string;
  readonly styleEnvironment: ResolvedStyleEnvironment;
  readonly theme: ResolvedTheme;
}

function semanticSource(
  source: ComponentSemanticRender | LegacyRenderedComponent,
): ComponentSemanticRender {
  if ("accessibility" in source) return source;
  if ("result" in source && source.result !== undefined) {
    return Object.freeze({
      accessibility: source.result.accessibility,
      element: source.element,
      nativeRoot: source.element,
      inputSelections: new Map(),
      lifecycleTargets: [],
      interaction: source.result,
      scene: source.scene,
      styleLayoutApproximations: new Map(),
      styleEnvironment: source.result.styleEnvironment,
      syntheticNodeIds: new Set<string>(),
      targetIdentities: new Map<string, string>(),
      theme: source.result.theme,
      themeProfileHash: source.result.frame.themeProfileHash,
      unicodeProfile: undefined,
    });
  }
  throw new Error("native component renderer requires complete semantic render metadata");
}

function resolvePresentation(source: ComponentSemanticRender): NativePresentation {
  const environmentResult = resolveStyleEnvironment(
    source.styleEnvironment,
    source.theme?.colorDepth,
  );
  if (!environmentResult.ok) {
    throw new Error(
      `native component style environment was invalid: ${environmentResult.error.received.join(", ")}`,
    );
  }
  const themeResult = resolveTheme(source.theme, source.styleEnvironment);
  if (!themeResult.ok) {
    throw new Error(`native component theme was invalid: ${themeResult.error.received.join(", ")}`);
  }
  return Object.freeze({
    styleEnvironment: environmentResult.value,
    theme: themeResult.value,
    themeProfileHash:
      source.themeProfileHash ??
      resolvedThemeProfileHash(themeResult.value, environmentResult.value),
    unicodeProfileHash: nativeUnicodeProfileHash(source.unicodeProfile),
  });
}

export function projectNativeComponentRender(
  source: ComponentSemanticRender | LegacyRenderedComponent,
  artifacts: InputInteractionArtifactSnapshot,
  native: NativeComponentCommit,
): Readonly<{
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly rendered: NativeRenderedComponent;
}> {
  const geometry = native.geometry;
  const nativeFrame = native.applied.nativeFrame;
  if (geometry === undefined || nativeFrame === undefined) {
    throw new Error("native component renderer requires applied frame and geometry evidence");
  }
  const semantic = semanticSource(source);
  const presentation = resolvePresentation(semantic);
  const frame = nativeCellFrame(
    semantic,
    nativeFrame,
    native.applied.sceneRevision,
    presentation.unicodeProfileHash,
    presentation.themeProfileHash,
    geometry,
  );
  const projectedAccessibility = projectNativeAccessibility(semantic.accessibility, geometry);
  const interaction = projectNativeInteraction(semantic.interaction, geometry);
  const projectedArtifacts = projectNativeArtifacts(
    Object.freeze({ ...artifacts, accessibility: projectedAccessibility }),
    interaction,
    geometry,
  );
  const layout = nativeLayoutEvidence(geometry, native.applied.columns, native.applied.rows);
  const renderedInteraction = Object.freeze({
    ...interaction,
    bindings: projectedArtifacts.bindings,
    hitRegions: projectedArtifacts.hitRegions,
  });
  const result: NativeComponentRenderEvidence = Object.freeze({
    accessibility: projectedAccessibility,
    bindings: renderedInteraction.bindings,
    commandTargets: renderedInteraction.commandTargets,
    frame,
    focusOrder: renderedInteraction.focusOrder,
    focusScopes: renderedInteraction.focusScopes,
    hitRegions: renderedInteraction.hitRegions,
    layout,
    parents: renderedInteraction.parents,
    styleEnvironment: presentation.styleEnvironment,
    targets: renderedInteraction.targets,
    theme: presentation.theme,
  });
  const rendered: NativeRenderedComponent = Object.freeze({
    cellFrame: frame,
    element: semantic.element,
    interaction: renderedInteraction,
    result,
    scene: semantic.scene,
  });
  return Object.freeze({
    artifacts: projectedArtifacts,
    rendered,
  });
}
function nativeUnicodeProfileHash(profile: UnicodeProfileId | undefined): string {
  switch (profile ?? DEFAULT_UNICODE_PROFILE) {
    case "sytui-unicode-17-narrow-v1":
      return "cd006bbe3a24d5834634e93e0dd679d8f04f050371d7aa8f07e553642d8a9a47";
    case "sytui-unicode-17-cjk-wide-v1":
      return "32bc84e3c54a0541a03eb05769af803f4c2dd17a037fb062341da903aed4793f";
  }
}

function projectNativeAccessibility(
  source: AccessibilitySnapshot,
  geometry: NativeInteractionGeometry,
): AccessibilitySnapshot {
  const placements = new Map(geometry.placements.map((placement) => [placement.node, placement]));
  return Object.freeze({
    ...source,
    nodes: Object.freeze(
      source.nodes.map((node) => {
        const placement = placements.get(node.id);
        if (placement === undefined || !placement.visible || placement.clippedRect === null) {
          return node;
        }
        const bounds = placement.clippedRect;
        return Object.freeze({
          ...node,
          bounds: Object.freeze({
            column: bounds.column,
            row: bounds.row,
            width: bounds.width,
            height: bounds.height,
            coordinateSpace: "surface-cells" as const,
          }),
        });
      }),
    ),
  });
}
