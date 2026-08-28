import {
  createNativeSession,
  type InputInteractionArtifactSnapshot,
  type NativeAppliedCommit,
  type NativeCommitAcknowledgement,
  type NativeFrameSnapshot,
  type NativeInteractionGeometry,
  type NativeSessionHandle,
} from "@sytui/host-node";
import { type LayoutPlacement, type LayoutResult } from "@sytui/core";
import {
  normalizeJsonValue,
  serializeCanonicalJson,
  sha256Text,
  validateContractValue,
  type CellFrame,
  type CellLinkRecord,
  type CellStyleRecord,
  type FrameCell,
  type JsonObject,
  type OwnerSpan,
} from "@sytui/spec";
import { createComponentReconciler, type RenderedElement } from "@sytui/jsx";

import type {
  ComponentTestNativeOutput,
  ComponentTestViewport,
} from "./component-renderer-types.ts";

const MAX_NATIVE_DRAIN = 128;
const MAX_NATIVE_OUTPUT_BYTES = 4_194_304;
const MAX_NATIVE_READY_TURNS = 256;

type NativeSynchronousSession = NativeSessionHandle &
  Required<Pick<NativeSessionHandle, "waitForCommit">>;

export interface NativeComponentCommit extends ComponentTestNativeOutput {
  readonly applied: NativeAppliedCommit;
}

export interface NativeComponentRenderRequest {
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly rendered: RenderedElement;
  readonly viewport: ComponentTestViewport;
}

/** Owns the native session used by one component-test renderer. */
export class NativeComponentRenderer {
  readonly #session: NativeSynchronousSession;
  readonly #reconciler: ReturnType<typeof createComponentReconciler>;
  #lastCommit: NativeComponentCommit | null = null;
  #disposed = false;

  constructor(sessionGeneration: bigint) {
    const session = createNativeSession();
    try {
      if (!hasNativeSynchronousCommit(session)) {
        throw new Error("native component renderer requires bounded native commit completion");
      }
      this.#session = session;
      this.#reconciler = createComponentReconciler({ session: sessionGeneration });
    } catch (cause: unknown) {
      session.dispose();
      throw cause;
    }
  }

  commit(request: NativeComponentRenderRequest): NativeComponentCommit {
    const acknowledgement = this.#admitCommit(request);
    waitForNativeCommit(this.#session, acknowledgement.transaction);
    return this.#publishCommit(acknowledgement);
  }

  /**
   * Await a native completion without monopolizing the JavaScript event loop.
   * The synchronous commit boundary remains for compatibility with the
   * renderer constructor; callers that can yield should prefer this method.
   */
  async commitAsync(request: NativeComponentRenderRequest): Promise<NativeComponentCommit> {
    const acknowledgement = this.#admitCommit(request);
    await waitForNativeCommitAsync(this.#session, acknowledgement.transaction);
    return this.#publishCommit(acknowledgement);
  }

  #admitCommit(request: NativeComponentRenderRequest): NativeCommitAcknowledgement {
    if (this.#disposed) throw new Error("native component renderer is disposed");
    const reconciled = this.#reconciler.reconcile(request.rendered.element);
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
      colorDepth: request.rendered.result.styleEnvironment.colorDepth,
      noColor: request.rendered.result.styleEnvironment.noColor,
      targetBindings: Object.freeze(targetBindings),
    });
    const commitWithContext = this.#session.commitWithContext;
    if (commitWithContext === undefined) {
      throw new Error("native component renderer requires contextual native commits");
    }
    return commitWithContext.call(this.#session, reconciled.encoded, context);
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
  const events = session.drainEvents(MAX_NATIVE_DRAIN);
  const event = events.find((candidate) => candidate.transaction === acknowledgement.transaction);
  const applied = event?.applied;
  if (applied === undefined) {
    throw new Error(
      `native commit ${acknowledgement.transaction} did not produce an applied witness`,
    );
  }
  return applied;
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

export function projectNativeComponentRender(
  rendered: RenderedElement,
  artifacts: InputInteractionArtifactSnapshot,
  native: NativeComponentCommit,
): Readonly<{
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly rendered: RenderedElement;
}> {
  const geometry = native.geometry;
  const nativeFrame = native.applied.nativeFrame;
  if (geometry === undefined || nativeFrame === undefined) {
    throw new Error("native component renderer requires applied frame and geometry evidence");
  }
  const projectedArtifacts = projectNativeArtifacts(artifacts, geometry);
  const projectedRendered = projectNativeAccessibility(rendered, geometry, projectedArtifacts);
  const frame = nativeCellFrame(rendered.cellFrame, nativeFrame, native.applied.sceneRevision);
  const layout = nativeLayout(geometry, native.applied.columns, native.applied.rows);
  const result = Object.freeze({ ...projectedRendered.result, frame, layout });
  return Object.freeze({
    artifacts: projectedArtifacts,
    rendered: Object.freeze({ ...projectedRendered, cellFrame: frame, result }),
  });
}

function nativeCellFrame(
  source: CellFrame,
  native: NativeFrameSnapshot,
  sceneRevision: string,
): CellFrame {
  const sourceByPosition = new Map(
    source.spans.map(
      (span) => [`${span.row}:${span.startColumn}:${span.width}:${span.text}`, span] as const,
    ),
  );
  const styleIds = new Set(native.spans.map((span) => span.styleId));
  const styles: CellStyleRecord[] = [
    Object.freeze({
      id: "0",
      foreground: "default",
      background: "default",
      attributes: Object.freeze([]),
    }),
  ];
  for (const styleId of styleIds) {
    const style = nativeStyle(styleId);
    if (style !== null) styles.push(Object.freeze(style));
  }
  const sourceLinks = new Map(source.links.map((link) => [link.id, link] as const));
  const links = new Map<string, CellLinkRecord>();
  const spans: OwnerSpan[] = native.spans.map((span) => {
    const sourceSpan = sourceByPosition.get(
      `${span.row}:${span.column}:${span.width}:${span.text}`,
    );
    if (sourceSpan?.linkId !== null && sourceSpan?.linkId !== undefined) {
      const link = sourceLinks.get(sourceSpan.linkId);
      if (link !== undefined) links.set(link.id, link);
    }
    return Object.freeze({
      id: span.id,
      row: span.row,
      startColumn: span.column,
      width: span.width,
      text: span.text,
      styleId: span.styleId,
      linkId: sourceSpan?.linkId ?? null,
      semanticOwner: sourceSpan?.semanticOwner ?? "0",
      hitOwner: sourceSpan?.hitOwner ?? null,
      sourceStart: sourceSpan?.sourceStart ?? null,
      sourceEnd: sourceSpan?.sourceEnd ?? null,
    });
  });
  const cells: FrameCell[] = native.cells.map((cell) => {
    switch (cell.kind) {
      case "empty":
        return Object.freeze({ kind: "empty" as const, styleId: "0", linkId: null });
      case "head":
        if (cell.spanId === null) throw new Error("native head cell has no span ID");
        return Object.freeze({ kind: "head" as const, spanId: cell.spanId });
      case "continuation":
        if (cell.spanId === null || cell.headOffset === null) {
          throw new Error("native continuation cell has incomplete span metadata");
        }
        return Object.freeze({
          kind: "continuation" as const,
          spanId: cell.spanId,
          headOffset: cell.headOffset,
        });
    }
  });
  const payload = Object.freeze({
    spec: Object.freeze({ contractId: "CellFrame" as const, revision: "0.2" as const }),
    frameId: native.frameHash,
    sceneRevision,
    columns: native.columns,
    rows: native.rows,
    unicodeProfileHash: source.unicodeProfileHash,
    themeProfileHash: source.themeProfileHash,
    cursor: native.cursor === null ? null : Object.freeze({ ...native.cursor }),
    styles: Object.freeze(styles),
    links: Object.freeze([...links.values()]),
    spans: Object.freeze(spans),
    cells: Object.freeze(cells),
  });
  const frame = Object.freeze({
    ...payload,
    frameHash: sha256Text(canonicalJson(payload)),
  });
  const validation = validateContractValue("CellFrame", frame);
  if (!validation.ok) {
    throw new Error(
      `native component frame evidence was invalid: ${validation.error.received.join(", ")}`,
    );
  }
  return frame;
}

function canonicalJson(value: unknown): string {
  const normalized = normalizeJsonValue(value);
  if (!normalized.ok) {
    throw new Error(
      `native component frame evidence could not be canonicalized: ${normalized.error.code}`,
    );
  }
  return serializeCanonicalJson(normalized.value);
}

interface NativeStyleInput {
  readonly id: string;
  readonly foreground: string;
  readonly background: string;
  readonly attributes: readonly ("bold" | "dim" | "inverse" | "italic" | "underline")[];
}

function nativeStyle(styleId: string): NativeStyleInput | null {
  const id = BigInt(styleId);
  if (id === 0n) return null;
  const compactMarker = 1n << 63n;
  if ((id & compactMarker) === 0n) {
    return {
      id: styleId,
      foreground: "default",
      background: "default",
      attributes: Object.freeze([]),
    };
  }
  const attributes: NativeStyleInput["attributes"] = [
    ...(id & 1n ? ["bold" as const] : []),
    ...(id & (1n << 1n) ? ["dim" as const] : []),
    ...(id & (1n << 2n) ? ["italic" as const] : []),
    ...(id & (1n << 3n) ? ["underline" as const] : []),
    ...(id & (1n << 4n) ? ["inverse" as const] : []),
  ];
  return {
    id: styleId,
    foreground: compactColor(Number((id >> 8n) & 0xffn)),
    background: compactColor(Number((id >> 16n) & 0xffn)),
    attributes: Object.freeze(attributes),
  };
}

function compactColor(code: number): string {
  const colors = [
    "default",
    "black",
    "red",
    "green",
    "yellow",
    "blue",
    "magenta",
    "cyan",
    "white",
    "bright-black",
    "bright-red",
    "bright-green",
    "bright-yellow",
    "bright-blue",
    "bright-magenta",
    "bright-cyan",
    "bright-white",
  ] as const;
  return colors[code] ?? "default";
}

function nativeLayout(
  geometry: NativeInteractionGeometry,
  columns: number,
  rows: number,
): LayoutResult {
  const placements: LayoutPlacement[] = geometry.placements.map((placement) =>
    Object.freeze({
      id: placement.node,
      ownerId: placement.owner,
      rect: nativeRect(placement.rect),
      contentRect: nativeRect(placement.contentRect),
      clippedRect: placement.clippedRect === null ? null : nativeRect(placement.clippedRect),
      visible: placement.visible,
      isOverlay: placement.isOverlay,
      zIndex: placement.zIndex,
      sourceOrder: placement.sourceOrder,
    }),
  );
  const activeConditions = geometry.activeConditions ?? [];
  const canonicalPlacements: readonly JsonObject[] = placements.map(
    (placement): JsonObject => ({
      id: placement.id,
      ownerId: placement.ownerId,
      rect: {
        x: placement.rect.x,
        y: placement.rect.y,
        width: placement.rect.width,
        height: placement.rect.height,
      },
      contentRect: {
        x: placement.contentRect.x,
        y: placement.contentRect.y,
        width: placement.contentRect.width,
        height: placement.contentRect.height,
      },
      clippedRect:
        placement.clippedRect === null
          ? null
          : {
              x: placement.clippedRect.x,
              y: placement.clippedRect.y,
              width: placement.clippedRect.width,
              height: placement.clippedRect.height,
            },
      visible: placement.visible,
      isOverlay: placement.isOverlay,
      zIndex: placement.zIndex,
      sourceOrder: placement.sourceOrder,
    }),
  );
  const canonical = serializeCanonicalJson({
    viewport: { columns, rows },
    activeConditions,
    placements: canonicalPlacements,
  });
  return Object.freeze({
    viewport: Object.freeze({ columns, rows }),
    placements: Object.freeze(placements),
    activeConditions: Object.freeze([...activeConditions]),
    diagnostics: Object.freeze([]),
    canonicalJson: canonical,
    semanticHash: sha256Text(canonical),
  });
}

function nativeRect(rect: NativeInteractionGeometry["placements"][number]["rect"]): {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
} {
  return Object.freeze({ x: rect.column, y: rect.row, width: rect.width, height: rect.height });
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
