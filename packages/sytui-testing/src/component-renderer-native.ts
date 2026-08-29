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
  getUnicodeProfile,
  resolveStyleEnvironment,
  resolveTheme,
  resolvedThemeProfileHash,
  type HitRegion,
  type ResolvedStyleEnvironment,
  type ResolvedTheme,
  type SceneRenderInteraction,
  type SceneRenderResult,
  type StyleEnvironment,
  type StyleTheme,
  type UnicodeProfileId,
} from "@sytui/core";
import { type CellFrame, type AccessibilitySnapshot, type SceneSnapshot } from "@sytui/spec";
import { createComponentReconciler, type UIElement } from "@sytui/jsx";

import type {
  ComponentTestNativeOutput,
  ComponentTestViewport,
} from "./component-renderer-types.ts";
import type { ComponentSemanticRender } from "./component-renderer-commit.ts";
import { nativeCellFrame, nativeLayout } from "./component-renderer-native-frame.ts";

const MAX_NATIVE_DRAIN = 128;
const MAX_NATIVE_OUTPUT_BYTES = 4_194_304;
const MAX_NATIVE_READY_TURNS = 256;
const NATIVE_HOST_SESSION = 1n;

type NativeSynchronousSession = NativeSessionHandle &
  Required<Pick<NativeSessionHandle, "waitForCommit">>;

interface NativeAdmittedComponentCommit {
  readonly acknowledgement: NativeCommitAcknowledgement;
  readonly bytes: Uint8Array;
  readonly context: NativeCommitContext;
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
  readonly scene?: SceneSnapshot;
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
  readonly result?: SceneRenderResult;
}

interface NativeRenderedComponent {
  readonly element: UIElement;
  readonly scene: SceneSnapshot;
  readonly result: SceneRenderResult;
  readonly cellFrame: CellFrame;
  readonly interaction: SceneRenderInteraction;
}

/** Owns the native session used by one component-test renderer. */
export class NativeComponentRenderer {
  readonly #session: NativeSynchronousSession;
  readonly #reconciler: ReturnType<typeof createComponentReconciler>;
  #lastCommit: NativeComponentCommit | null = null;
  #disposed = false;

  constructor(_sessionGeneration: bigint) {
    const session = createNativeSession();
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
    return this.#publishCommitWithRecovery(admitted);
  }

  /**
   * Await a native completion without monopolizing the JavaScript event loop.
   * The synchronous commit boundary remains for compatibility with the
   * renderer constructor; callers that can yield should prefer this method.
   */
  async commitAsync(request: NativeComponentRenderRequest): Promise<NativeComponentCommit> {
    const admitted = this.#admitCommit(request);
    await waitForNativeCommitAsync(this.#session, admitted.acknowledgement.transaction);
    return this.#publishCommitWithRecoveryAsync(admitted);
  }

  #admitCommit(
    request: NativeComponentRenderRequest,
    fullFrame = false,
  ): NativeAdmittedComponentCommit {
    if (this.#disposed) throw new Error("native component renderer is disposed");
    const element = request.element ?? request.rendered?.element;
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
    const reconciled = this.#reconciler.reconcile(element);
    const handles = [...reconciled.handles.values()];
    const sceneNodeIndexes = new Map(scene.nodes.map((node, index) => [node.id, index] as const));
    const targetBindings = request.artifacts.targets.flatMap((target) => {
      const index = sceneNodeIndexes.get(target.nodeId.toString(10));
      const handle = index === undefined ? undefined : handles[index];
      return handle === undefined
        ? []
        : [
            Object.freeze({
              publicNode: target.nodeId.toString(10),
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
      targetBindings: Object.freeze(targetBindings),
      ...(fullFrame ? { fullFrame: true } : {}),
    });
    return this.#admitEncodedCommit(reconciled.encoded, context);
  }

  #admitEncodedCommit(
    encoded: Uint8Array,
    context: NativeCommitContext,
  ): NativeAdmittedComponentCommit {
    const commitWithContext = this.#session.commitWithContext;
    if (commitWithContext === undefined) {
      throw new Error("native component renderer requires contextual native commits");
    }
    const bytes = new Uint8Array(encoded);
    const acknowledgement = commitWithContext.call(this.#session, bytes, context);
    return Object.freeze({ acknowledgement, bytes, context });
  }

  #publishCommitWithRecovery(admitted: NativeAdmittedComponentCommit): NativeComponentCommit {
    try {
      return this.#publishCommit(admitted.acknowledgement);
    } catch (error: unknown) {
      if (!canRecoverNativeCommit(error, admitted.acknowledgement, admitted.context)) {
        throw unwrapNativeCommitError(error);
      }
      const recovery = this.#admitEncodedCommit(admitted.bytes, {
        ...admitted.context,
        fullFrame: true,
        recoveryOfTransaction: admitted.acknowledgement.transaction,
      });
      waitForNativeCommit(this.#session, recovery.acknowledgement.transaction);
      try {
        return this.#publishCommit(recovery.acknowledgement);
      } catch (recoveryError: unknown) {
        throw unwrapNativeCommitError(recoveryError);
      }
    }
  }

  async #publishCommitWithRecoveryAsync(
    admitted: NativeAdmittedComponentCommit,
  ): Promise<NativeComponentCommit> {
    try {
      return this.#publishCommit(admitted.acknowledgement);
    } catch (error: unknown) {
      if (!canRecoverNativeCommit(error, admitted.acknowledgement, admitted.context)) {
        throw unwrapNativeCommitError(error);
      }
      const recovery = this.#admitEncodedCommit(admitted.bytes, {
        ...admitted.context,
        fullFrame: true,
        recoveryOfTransaction: admitted.acknowledgement.transaction,
      });
      await waitForNativeCommitAsync(this.#session, recovery.acknowledgement.transaction);
      try {
        return this.#publishCommit(recovery.acknowledgement);
      } catch (recoveryError: unknown) {
        throw unwrapNativeCommitError(recoveryError);
      }
    }
  }

  #publishCommit(acknowledgement: NativeCommitAcknowledgement): NativeComponentCommit {
    const applied = drainApplied(this.#session, acknowledgement);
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
        const acknowledgement = this.#session.commit(disposal.encoded);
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
        const acknowledgement = this.#session.commit(disposal.encoded);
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
      inputSelections: new Map(),
      interaction: source.result,
      scene: source.scene,
      styleEnvironment: source.result.styleEnvironment,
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
    unicodeProfileHash: getUnicodeProfile(source.unicodeProfile).hash,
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
  const projectedArtifacts = projectNativeArtifacts(artifacts, semantic, geometry);
  const layout = nativeLayout(geometry, native.applied.columns, native.applied.rows);
  const interaction = Object.freeze({
    ...semantic.interaction,
    hitRegions: projectedArtifacts.hitRegions,
  });
  const result: SceneRenderResult = Object.freeze({
    accessibility: projectedAccessibility,
    bindings: interaction.bindings,
    commandTargets: interaction.commandTargets,
    frame,
    focusOrder: interaction.focusOrder,
    focusScopes: interaction.focusScopes,
    hitRegions: interaction.hitRegions,
    layout,
    parents: interaction.parents,
    styleEnvironment: presentation.styleEnvironment,
    targets: interaction.targets,
    theme: presentation.theme,
  });
  const rendered: NativeRenderedComponent = Object.freeze({
    cellFrame: frame,
    element: semantic.element,
    interaction,
    result,
    scene: semantic.scene,
  });
  return Object.freeze({
    artifacts: projectedArtifacts,
    rendered,
  });
}

function fallbackHitRegions(
  targets: readonly ComponentSemanticRender["interaction"]["targets"][number][],
  geometry: NativeInteractionGeometry,
): readonly HitRegion[] {
  const placements = new Map(geometry.placements.map((placement) => [placement.node, placement]));
  return Object.freeze(
    targets.flatMap((target, index) => {
      const placement = placements.get(target.nodeId.toString(10));
      if (placement === undefined) return [];
      const clippedRect = placement.clippedRect;
      return [
        Object.freeze({
          clipRect: clippedRect === null ? null : interactionRect(clippedRect),
          disabled: target.disabled,
          layer: target.layer,
          ownerId: target.nodeId,
          ownerSpan: clippedRect === null ? null : interactionRect(clippedRect),
          paintOrder: placement.sourceOrder || index,
          pointerEvents: target.pointerEvents,
          rect: interactionRect(placement.rect),
          scrollOffset: Object.freeze({
            column: placement.scrollOffset.columns,
            row: placement.scrollOffset.rows,
          }),
          targetId: target.nodeId,
          visible: placement.visible,
        }),
      ];
    }),
  );
}

function interactionRect(rect: NativeInteractionGeometry["placements"][number]["rect"]): {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
} {
  return Object.freeze({
    column: rect.column,
    row: rect.row,
    width: rect.width,
    height: rect.height,
  });
}

function projectNativeArtifacts(
  artifacts: InputInteractionArtifactSnapshot,
  semantic: ComponentSemanticRender,
  geometry: NativeInteractionGeometry,
): InputInteractionArtifactSnapshot {
  const placements = new Map(geometry.placements.map((placement) => [placement.node, placement]));
  const nativeRegions = new Map(
    (geometry.hitRegions ?? []).map((region) => [region.target.node, region] as const),
  );
  const sourceRegions =
    artifacts.hitRegions.length > 0
      ? artifacts.hitRegions
      : fallbackHitRegions(semantic.interaction.targets, geometry);
  const hitRegions = sourceRegions.map((region) => {
    const targetId = region.targetId.toString(10);
    const placement = placements.get(targetId);
    const nativeRegion = nativeRegions.get(targetId);
    if (placement === undefined && nativeRegion === undefined) return region;
    const rect = nativeRegion?.rect ?? placement?.rect ?? region.rect;
    const clipRect =
      nativeRegion === undefined
        ? (placement?.clippedRect ?? region.clipRect)
        : nativeRegion.clipRect;
    const ownerSpan =
      nativeRegion === undefined
        ? (placement?.clippedRect ?? region.ownerSpan)
        : nativeRegion.ownerSpan;
    const scrollOffset =
      nativeRegion === undefined
        ? placement === undefined
          ? region.scrollOffset
          : { column: placement.scrollOffset.columns, row: placement.scrollOffset.rows }
        : { column: nativeRegion.scrollOffset.columns, row: nativeRegion.scrollOffset.rows };
    return Object.freeze({
      ...region,
      rect: Object.freeze({ ...rect }),
      ...(clipRect === undefined ? {} : { clipRect: clipRect === null ? null : { ...clipRect } }),
      ...(ownerSpan === undefined
        ? {}
        : { ownerSpan: ownerSpan === null ? null : { ...ownerSpan } }),
      ...(scrollOffset === undefined ? {} : { scrollOffset: Object.freeze({ ...scrollOffset }) }),
      paintOrder: nativeRegion?.paintOrder ?? placement?.sourceOrder ?? region.paintOrder,
      visible: nativeRegion?.visible ?? placement?.visible ?? region.visible,
    });
  });
  return Object.freeze({ ...artifacts, hitRegions: Object.freeze(hitRegions) });
}

function projectNativeAccessibility(
  source: AccessibilitySnapshot,
  geometry: NativeInteractionGeometry,
): AccessibilitySnapshot {
  const placements = new Map(geometry.placements.map((placement) => [placement.node, placement]));
  const accessibility = Object.freeze({
    ...source,
    nodes: Object.freeze(
      source.nodes.map((node) => {
        const placement = placements.get(node.id);
        if (placement === undefined || !placement.visible || placement.clippedRect === null) {
          return node;
        }
        const bounds = placement.clippedRect;
        return bounds === null
          ? node
          : Object.freeze({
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
  return accessibility;
}
