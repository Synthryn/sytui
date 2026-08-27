import {
  createNativeSession,
  type InputInteractionArtifactSnapshot,
  type NativeAppliedCommit,
  type NativeCommitAcknowledgement,
  type NativeInteractionGeometry,
  type NativeSessionHandle,
} from "@sytui/host-node";
import { createComponentReconciler, type RenderedElement, type UIElement } from "@sytui/jsx";

import type {
  ComponentTestNativeOutput,
  ComponentTestViewport,
} from "./component-renderer-types.ts";

const MAX_NATIVE_DRAIN = 128;
const MAX_NATIVE_OUTPUT_BYTES = 4_194_304;
const MAX_NATIVE_READY_CHECKS = 1_000_000;

export interface NativeComponentCommit extends ComponentTestNativeOutput {
  readonly applied: NativeAppliedCommit;
}

export interface NativeComponentRenderRequest {
  readonly element: UIElement;
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly rendered: RenderedElement;
  readonly viewport: ComponentTestViewport;
}

/** Owns the native session used by one component-test renderer. */
export class NativeComponentRenderer {
  readonly #session: NativeSessionHandle;
  readonly #reconciler: ReturnType<typeof createComponentReconciler>;
  #lastCommit: NativeComponentCommit | null = null;
  #disposed = false;

  constructor(sessionGeneration: bigint) {
    this.#session = createNativeSession();
    try {
      this.#reconciler = createComponentReconciler({ session: sessionGeneration });
    } catch (cause: unknown) {
      this.#session.dispose();
      throw cause;
    }
  }

  commit(request: NativeComponentRenderRequest): NativeComponentCommit {
    if (this.#disposed) throw new Error("native component renderer is disposed");
    const reconciled = this.#reconciler.reconcile(request.element);
    const handles = [...reconciled.handles.values()];
    const sceneNodeIndexes = new Map(
      request.rendered.scene.nodes.map((node, index) => [node.id, index] as const),
    );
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
    const context = Object.freeze({
      sessionGeneration: request.artifacts.sessionGeneration,
      sceneRevision: request.artifacts.sceneRevision,
      rootEpoch: request.artifacts.sceneRevision,
      columns: request.viewport.columns,
      rows: request.viewport.rows,
      targetBindings: Object.freeze(targetBindings),
    });
    const commitWithContext = this.#session.commitWithContext;
    if (commitWithContext === undefined) {
      throw new Error("native component renderer requires contextual native commits");
    }
    const acknowledgement = commitWithContext.call(this.#session, reconciled.encoded, context);
    const applied = this.#drainApplied(acknowledgement);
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
        this.#drainApplied(acknowledgement);
        this.#drainOutput();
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

  #drainApplied(acknowledgement: NativeCommitAcknowledgement): NativeAppliedCommit {
    waitForNativeCommit(this.#session, acknowledgement.transaction);
    const events = this.#session.drainEvents(MAX_NATIVE_DRAIN);
    const event = events.find((candidate) => candidate.transaction === acknowledgement.transaction);
    const applied = event?.applied;
    if (applied === undefined) {
      throw new Error(
        `native commit ${acknowledgement.transaction} did not produce an applied witness`,
      );
    }
    return applied;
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

function waitForNativeCommit(session: NativeSessionHandle, transaction: string): void {
  const pendingReady = session.pendingReadyEvents;
  for (let attempt = 0; attempt < MAX_NATIVE_READY_CHECKS; attempt += 1) {
    const ready = pendingReady === undefined ? session.pendingEvents() : pendingReady();
    if (ready > 0) return;
  }
  throw new Error(
    `native commit ${transaction} did not become ready within ${MAX_NATIVE_READY_CHECKS} checks`,
  );
}

export function projectNativeComponentRender(
  rendered: RenderedElement,
  artifacts: InputInteractionArtifactSnapshot,
  native: NativeComponentCommit,
): Readonly<{
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly rendered: RenderedElement;
}> {
  const geometry = native.geometry;
  if (geometry === undefined) return Object.freeze({ artifacts, rendered });
  const projectedArtifacts = projectNativeArtifacts(artifacts, geometry);
  const projectedRendered = projectNativeAccessibility(rendered, geometry, projectedArtifacts);
  return Object.freeze({ artifacts: projectedArtifacts, rendered: projectedRendered });
}

function projectNativeArtifacts(
  artifacts: InputInteractionArtifactSnapshot,
  geometry: NativeInteractionGeometry,
): InputInteractionArtifactSnapshot {
  const placements = new Map(geometry.placements.map((placement) => [placement.node, placement]));
  const hitRegions = artifacts.hitRegions.map((region) => {
    const targetId = region.targetId.toString(10);
    const placement = placements.get(targetId);
    const nativeRegion = geometry.hitRegions?.find(
      (candidate) => candidate.target.node === targetId,
    );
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
  rendered: RenderedElement,
  geometry: NativeInteractionGeometry,
  artifacts: InputInteractionArtifactSnapshot,
): RenderedElement {
  const placements = new Map(geometry.placements.map((placement) => [placement.node, placement]));
  const accessibility = Object.freeze({
    ...rendered.result.accessibility,
    nodes: Object.freeze(
      rendered.result.accessibility.nodes.map((node) => {
        const placement = placements.get(node.id);
        return placement === undefined
          ? node
          : Object.freeze({
              ...node,
              bounds: Object.freeze({
                ...placement.rect,
                coordinateSpace: "surface-cells" as const,
              }),
            });
      }),
    ),
  });
  const result = Object.freeze({
    ...rendered.result,
    accessibility,
    hitRegions: artifacts.hitRegions,
  });
  return Object.freeze({
    ...rendered,
    interaction: Object.freeze({ ...rendered.interaction, hitRegions: artifacts.hitRegions }),
    result,
  });
}
