import type { NativeAnsiSpan } from "@sytui/host-node";
import type { LayoutPlacement, SceneRenderInteraction } from "@sytui/core";
import {
  normalizeJsonValue,
  type CellFrame,
  type SceneNode,
  type SceneSnapshot,
} from "@sytui/spec";
import type { ComponentTestOutput } from "./component-renderer-types.ts";
import { scenarioFailure, scenarioSuccess } from "./errors.ts";
import { diagnosticContext, hashJson, copyClosedDataRecord } from "./diagnostics-shared.ts";
import {
  captureDiagnosticAnsi,
  captureDiagnosticPng,
  captureDiagnosticText,
  type DiagnosticFrameCaptureOptions,
  type DiagnosticNativeAnsiRange,
  type DiagnosticNativeAnsiEvidence,
} from "./diagnostics-capture.ts";
import type { ScenarioRunnerResult } from "./types.ts";
import {
  VISUAL_INSPECTOR_SCHEMA,
  type ReadOnlyVisualInspector,
  type VisualInspectorColorDepth,
  type VisualInspectorFocus,
  type VisualInspectorFocusScope,
  type VisualInspectorHit,
  type VisualInspectorHitRegion,
  type VisualInspectorLayout,
  type VisualInspectorLayoutDiagnostic,
  type VisualInspectorLayoutPlacement,
  type VisualInspectorOptions,
  type VisualInspectorPaint,
  type VisualInspectorPaintSpan,
  type VisualInspectorPaintStyle,
  type VisualInspectorQueue,
  type VisualInspectorQueueInput,
  type VisualInspectorRect,
  type VisualInspectorRevisions,
  type VisualInspectorScene,
  type VisualInspectorSceneNode,
  type VisualInspectorSceneRoot,
  type VisualInspectorSceneSurface,
  type VisualInspectorSnapshot,
  type VisualInspectorTarget,
  type VisualInspectorWarning,
  type VisualPngCapture,
} from "./diagnostics-visual-types.ts";
import {
  MAX_VISUAL_COORDINATE,
  boundedArrayLength,
  boundedCoordinate,
  boundedOptionalInteger,
  boundedTextLength,
  idText,
  isBoundedInteger,
  isColorDepth,
  isInspectableOutput,
  safeColor,
  safeIdentifier,
  safeText,
  visualFailure,
} from "./diagnostics-visual-utils.ts";

const MAX_VISUAL_ENTRIES = 1_024;
const VISUAL_OPTION_KEYS = Object.freeze([
  "cellHeight",
  "cellWidth",
  "colorDepth",
  "maxEntries",
  "noColor",
  "queue",
  "redactSensitive",
]);
const QUEUE_OPTION_KEYS = Object.freeze([
  "capacity",
  "droppedEvents",
  "pendingEvents",
  "pendingInputEvents",
  "pendingOutputBytes",
  "wakeCount",
]);

interface NormalizedVisualOptions {
  readonly maxEntries: number;
  readonly redactSensitive: boolean;
  readonly queue: VisualInspectorQueueInput | null;
  readonly capture: DiagnosticFrameCaptureOptions;
}

/**
 * Construct a read-only development inspector from one coherent render
 * output. The returned surface only copies state and cannot dispatch work.
 */
export function createVisualInspector(
  input: unknown,
  options: VisualInspectorOptions = {},
): ScenarioRunnerResult<ReadOnlyVisualInspector> {
  try {
    if (!isInspectableOutput(input)) return visualFailure("visual inspector input is malformed");
    const normalized = normalizeVisualOptions(options, input);
    if (!normalized.ok) return normalized;
    const { capture: baseCapture, maxEntries, queue } = normalized.value;
    // Visual diagnostics are a redaction boundary. Keep accepting the legacy
    // option, but never let an opt-out turn a sensitive capture into a
    // payload that still claims to be redacted.
    const redactedNodeIds = sensitiveNodeIds(input);
    const capture = Object.freeze({
      ...baseCapture,
      redactSensitive: true,
      redactedNodeIds,
    });
    const redactedRanges = sensitiveCaptureRanges(
      input.frame,
      input.native.applied.ansiSpans,
      redactedNodeIds,
      input.native.output.byteLength,
    );
    const ansiEvidence: DiagnosticNativeAnsiEvidence = Object.freeze({
      output: input.native.output,
      ...(redactedRanges === undefined ? {} : { redactedRanges }),
    });
    const snapshot = buildVisualSnapshot(input, maxEntries, true, queue);
    const visualInspector: ReadOnlyVisualInspector = Object.freeze({
      captureAnsi: () => captureDiagnosticAnsi(ansiEvidence, capture),
      capturePng: () => captureDiagnosticPng(input.frame, capture),
      captureText: () => captureDiagnosticText(input.frame, capture),
      snapshot: () => snapshot,
    });
    return scenarioSuccess(visualInspector);
  } catch (cause: unknown) {
    return scenarioFailure(
      "SYTUI_DIAGNOSTIC_INVALID",
      "invalid-input",
      ["a complete immutable ComponentTestOutput"],
      ["visual inspector input could not be read safely"],
      "inspect the output returned by the test renderer",
      null,
      diagnosticContext("diagnostics.inspect", cause),
    );
  }
}

/** Alias that makes the development-only boundary explicit at call sites. */
export const createDiagnosticsInspector = createVisualInspector;

function normalizeVisualOptions(
  input: unknown,
  output: ComponentTestOutput,
): ScenarioRunnerResult<NormalizedVisualOptions> {
  const copied = copyClosedDataRecord(input, VISUAL_OPTION_KEYS);
  if (copied === null) return visualFailure("visual inspector options are not a closed record");
  const maxEntries = copied.maxEntries ?? MAX_VISUAL_ENTRIES;
  if (!isBoundedInteger(maxEntries, 1, MAX_VISUAL_ENTRIES)) {
    return visualFailure("visual inspector entry limit is outside its bounded range");
  }
  const redactSensitive = copied.redactSensitive ?? true;
  if (typeof redactSensitive !== "boolean") {
    return visualFailure("visual inspector redaction policy is invalid");
  }
  const noColor = copied.noColor ?? output.rendered.styleEnvironment.noColor;
  if (typeof noColor !== "boolean")
    return visualFailure("visual inspector color policy is invalid");
  const queueResult = normalizeQueue(copied.queue);
  if (!queueResult.ok) return queueResult;
  const colorDepth = copied.colorDepth ?? output.rendered.styleEnvironment.colorDepth;
  if (!isColorDepth(colorDepth)) return visualFailure("visual inspector color depth is invalid");
  const cellWidth = boundedOptionalInteger(copied.cellWidth, 1, 32);
  const cellHeight = boundedOptionalInteger(copied.cellHeight, 1, 32);
  if (!cellWidth.ok || !cellHeight.ok) {
    return visualFailure("visual inspector cell dimensions are outside their bounded range");
  }
  const capture = {
    cellHeight: cellHeight.value,
    cellWidth: cellWidth.value,
    colorDepth,
    noColor,
    redactSensitive,
  } satisfies DiagnosticFrameCaptureOptions;
  return scenarioSuccess(
    Object.freeze({ capture, maxEntries, queue: queueResult.value, redactSensitive }),
  );
}

function normalizeQueue(value: unknown): ScenarioRunnerResult<VisualInspectorQueueInput | null> {
  if (value === undefined || value === null) return scenarioSuccess(null);
  const copied = copyClosedDataRecord(value, QUEUE_OPTION_KEYS);
  if (copied === null) return visualFailure("native queue diagnostics are not a closed record");
  const normalized: Record<string, number> = {};
  for (const key of QUEUE_OPTION_KEYS) {
    const candidate = copied[key];
    if (candidate === undefined) continue;
    if (!isBoundedInteger(candidate, 0, MAX_VISUAL_COORDINATE * MAX_VISUAL_COORDINATE)) {
      return visualFailure("native queue diagnostics contain an invalid counter");
    }
    normalized[key] = candidate;
  }
  return scenarioSuccess(Object.freeze(normalized) as VisualInspectorQueueInput);
}

function buildVisualSnapshot(
  output: ComponentTestOutput,
  maxEntries: number,
  redactSensitive: boolean,
  queueInput: VisualInspectorQueueInput | null,
): VisualInspectorSnapshot {
  const scene = sceneDiagnostic(output.scene, output.interaction, maxEntries, redactSensitive);
  const layout = layoutDiagnostic(output.rendered.layout, maxEntries);
  const paint = paintDiagnostic(output.frame, output.rendered, maxEntries);
  const focus = focusDiagnostic(output, maxEntries);
  const hit = hitDiagnostic(output.interaction, maxEntries);
  const queue = queueDiagnostic(queueInput);
  const warnings = visualWarnings(output, layout, focus, hit, queue);
  const revisions = revisionDiagnostic(output);
  const viewport = Object.freeze({ columns: output.frame.columns, rows: output.frame.rows });
  const artifact = {
    authority: "diagnostic-only" as const,
    focus,
    hit,
    layout,
    paint,
    queue,
    redacted: true as const,
    revisions,
    scene,
    schema: VISUAL_INSPECTOR_SCHEMA,
    viewport,
    warnings,
  };
  const normalized = normalizeJsonValue(artifact);
  if (!normalized.ok) throw new Error("visual inspector artifact is not JSON-safe");
  return Object.freeze({
    artifactHash: hashJson(normalized.value),
    authority: "diagnostic-only",
    focus,
    hit,
    layout,
    paint,
    queue,
    redacted: true,
    revisions,
    scene,
    schema: VISUAL_INSPECTOR_SCHEMA,
    viewport,
    warnings,
  });
}

function revisionDiagnostic(output: ComponentTestOutput): VisualInspectorRevisions {
  return Object.freeze({
    accessibility: safeIdentifier(output.accessibility.revision),
    frame: safeIdentifier(output.frame.sceneRevision),
    scene: safeIdentifier(output.scene.revision),
    semantic: safeIdentifier(output.semantic.revision),
    sessionGeneration: safeIdentifier(output.scene.sessionGeneration),
  });
}

function sceneDiagnostic(
  scene: SceneSnapshot,
  interaction: SceneRenderInteraction,
  limit: number,
  redactSensitive: boolean,
): VisualInspectorScene {
  const parentIds = parentMap(interaction);
  const nodes: VisualInspectorSceneNode[] = [];
  const nodeLimit = boundedArrayLength(scene.nodes, limit);
  for (let index = 0; index < nodeLimit; index += 1) {
    const node = scene.nodes[index];
    if (node === undefined) continue;
    nodes.push(sceneNodeDiagnostic(node, parentIds, redactSensitive));
  }
  const roots = scene.roots.slice(0, limit).map((root) =>
    Object.freeze({
      nodeId: safeIdentifier(root.nodeId),
      surfaceId: safeIdentifier(root.surfaceId),
    }),
  );
  const surfaces = scene.surfaces.slice(0, limit).map((surface) =>
    Object.freeze({
      columns: boundedCoordinate(surface.columns),
      id: safeIdentifier(surface.id),
      kind: safeText(surface.kind),
      ownership: safeText(surface.ownership),
      rows: boundedCoordinate(surface.rows),
    }),
  );
  return Object.freeze({
    baseRevision: scene.baseRevision === null ? null : safeIdentifier(scene.baseRevision),
    nodeCount: nodeLimit,
    nodes: Object.freeze(nodes),
    revision: safeIdentifier(scene.revision),
    rootCount: Math.min(scene.roots.length, limit),
    roots: Object.freeze(roots),
    sessionGeneration: safeIdentifier(scene.sessionGeneration),
    surfaceCount: Math.min(scene.surfaces.length, limit),
    surfaces: Object.freeze(surfaces),
  });
}

function sceneNodeDiagnostic(
  node: SceneNode,
  parentIds: ReadonlyMap<string, string>,
  redactSensitive: boolean,
): VisualInspectorSceneNode {
  const semantics = node.semantics;
  const sensitive = semantics?.sensitive === true;
  const textLength = node.props.kind === "text" ? boundedTextLength(node.props.text) : 0;
  return Object.freeze({
    bindingCount: boundedArrayLength(node.bindings, MAX_VISUAL_ENTRIES),
    childCount: boundedArrayLength(node.children, MAX_VISUAL_ENTRIES),
    hasSemantics: semantics !== null,
    id: safeIdentifier(node.id),
    kind: safeText(node.kind),
    name:
      semantics === null
        ? null
        : redactSensitive && sensitive
          ? "<redacted>"
          : safeText(semantics.name),
    parentId: parentIds.get(node.id) ?? null,
    role: semantics === null ? null : safeText(semantics.role),
    sensitive,
    textLength,
  });
}

function layoutDiagnostic(
  layout: ComponentTestOutput["rendered"]["layout"],
  limit: number,
): VisualInspectorLayout {
  const placements: VisualInspectorLayoutPlacement[] = [];
  let clippedCount = 0;
  let visibleCount = 0;
  let overlayCount = 0;
  const placementLimit = boundedArrayLength(layout.placements, limit);
  for (let index = 0; index < placementLimit; index += 1) {
    const placement = layout.placements[index];
    if (placement === undefined) continue;
    if (placement.clippedRect !== null) clippedCount += 1;
    if (placement.visible) visibleCount += 1;
    if (placement.isOverlay) overlayCount += 1;
    placements.push(layoutPlacementDiagnostic(placement));
  }
  const diagnostics: VisualInspectorLayoutDiagnostic[] = layout.diagnostics
    .slice(0, limit)
    .map((diagnostic) =>
      Object.freeze({
        axis: diagnostic.axis === null ? null : safeText(diagnostic.axis),
        code: safeText(diagnostic.code),
        nodeId: safeIdentifier(diagnostic.nodeId),
      }),
    );
  return Object.freeze({
    activeConditions: Object.freeze(layout.activeConditions.slice(0, limit).map(safeText)),
    clippedCount,
    diagnostics: Object.freeze(diagnostics),
    overlayCount,
    placementCount: placementLimit,
    placements: Object.freeze(placements),
    viewport: Object.freeze({
      columns: boundedCoordinate(layout.viewport.columns),
      rows: boundedCoordinate(layout.viewport.rows),
    }),
    visibleCount,
  });
}

function layoutPlacementDiagnostic(placement: LayoutPlacement): VisualInspectorLayoutPlacement {
  return Object.freeze({
    clippedRect: placement.clippedRect === null ? null : layoutRect(placement.clippedRect),
    contentRect: layoutRect(placement.contentRect),
    id: safeIdentifier(placement.id),
    isOverlay: placement.isOverlay,
    ownerId: placement.ownerId === null ? null : safeIdentifier(placement.ownerId),
    rect: layoutRect(placement.rect),
    sourceOrder: boundedCoordinate(placement.sourceOrder),
    visible: placement.visible,
    zIndex: boundedCoordinate(placement.zIndex),
  });
}

function layoutRect(
  rect: Readonly<{
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  }>,
): Readonly<{
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}> {
  return Object.freeze({
    height: boundedCoordinate(rect.height),
    width: boundedCoordinate(rect.width),
    x: boundedCoordinate(rect.x),
    y: boundedCoordinate(rect.y),
  });
}

function paintDiagnostic(
  frame: CellFrame,
  rendered: ComponentTestOutput["rendered"],
  limit: number,
): VisualInspectorPaint {
  const styles: VisualInspectorPaintStyle[] = frame.styles.slice(0, limit).map((style) =>
    Object.freeze({
      attributes: Object.freeze(style.attributes.slice(0, MAX_VISUAL_ENTRIES).map(safeText)),
      background: safeColor(style.background),
      foreground: safeColor(style.foreground),
      id: safeIdentifier(style.id),
    }),
  );
  const spans: VisualInspectorPaintSpan[] = frame.spans.slice(0, limit).map((span) =>
    Object.freeze({
      hitOwner: span.hitOwner === null ? null : safeIdentifier(span.hitOwner),
      id: safeIdentifier(span.id),
      row: boundedCoordinate(span.row),
      semanticOwner: safeIdentifier(span.semanticOwner),
      startColumn: boundedCoordinate(span.startColumn),
      styleId: safeIdentifier(span.styleId),
      textLength: boundedTextLength(span.text),
      width: boundedCoordinate(span.width),
    }),
  );
  return Object.freeze({
    linkCount: Math.min(frame.links.length, limit),
    spanCount: Math.min(frame.spans.length, limit),
    spans: Object.freeze(spans),
    styleCount: Math.min(frame.styles.length, limit),
    styles: Object.freeze(styles),
    theme: Object.freeze({
      ascii: rendered.theme.ascii,
      colorDepth: safeText(rendered.theme.colorDepth),
      id: safeText(rendered.theme.id),
      mode: safeText(rendered.theme.mode),
      noColor: rendered.theme.noColor,
    }),
  });
}

function focusDiagnostic(output: ComponentTestOutput, limit: number): VisualInspectorFocus {
  const scopes: VisualInspectorFocusScope[] = [];
  const scopeLimit = boundedArrayLength(output.interaction.focusScopes, limit);
  for (let index = 0; index < scopeLimit; index += 1) {
    const scope = output.interaction.focusScopes[index];
    if (scope === undefined) continue;
    scopes.push(
      Object.freeze({
        id: safeText(scope.id),
        inert: scope.inert === true,
        invokerId:
          scope.invokerId === undefined || scope.invokerId === null
            ? null
            : idText(scope.invokerId),
        modal: scope.modal === true,
        nodeIds: Object.freeze(scope.nodeIds.slice(0, limit).map(idText)),
        parentId:
          scope.parentId === undefined || scope.parentId === null ? null : safeText(scope.parentId),
      }),
    );
  }
  return Object.freeze({
    focusOrder: Object.freeze(output.interaction.focusOrder.slice(0, limit).map(idText)),
    focusedNodeId:
      output.semantic.focusedNodeId === null ? null : safeIdentifier(output.semantic.focusedNodeId),
    scopes: Object.freeze(scopes),
    selectedNodeIds: Object.freeze(
      output.semantic.selectedNodeIds.slice(0, limit).map(safeIdentifier),
    ),
  });
}

function hitDiagnostic(interaction: SceneRenderInteraction, limit: number): VisualInspectorHit {
  const regions: VisualInspectorHitRegion[] = [];
  let visibleRegionCount = 0;
  let pointerEnabledRegionCount = 0;
  const regionLimit = boundedArrayLength(interaction.hitRegions, limit);
  for (let index = 0; index < regionLimit; index += 1) {
    const region = interaction.hitRegions[index];
    if (region === undefined) continue;
    if (region.visible) visibleRegionCount += 1;
    if (region.pointerEvents === "auto") pointerEnabledRegionCount += 1;
    regions.push(
      Object.freeze({
        clipRect:
          region.clipRect === undefined || region.clipRect === null
            ? null
            : interactionRect(region.clipRect),
        disabled: region.disabled === true,
        layer: safeText(region.layer),
        ownerId: idText(region.ownerId),
        ownerSpan:
          region.ownerSpan === undefined || region.ownerSpan === null
            ? null
            : interactionRect(region.ownerSpan),
        paintOrder: boundedCoordinate(region.paintOrder),
        pointerEvents: safeText(region.pointerEvents),
        rect: interactionRect(region.rect),
        targetId: idText(region.targetId),
        visible: region.visible,
      }),
    );
  }
  const targets: VisualInspectorTarget[] = interaction.targets.slice(0, limit).map((target) =>
    Object.freeze({
      disabled: target.disabled,
      focusable: target.focusable,
      layer: safeText(target.layer),
      nodeId: idText(target.nodeId),
      parentId: target.parentId === null ? null : idText(target.parentId),
      pointerEvents: safeText(target.pointerEvents),
      visible: target.visible,
    }),
  );
  return Object.freeze({
    pointerEnabledRegionCount,
    regionCount: regionLimit,
    regions: Object.freeze(regions),
    targets: Object.freeze(targets),
    visibleRegionCount,
  });
}

function interactionRect(
  rect: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  }>,
): VisualInspectorRect {
  return Object.freeze({
    column: boundedCoordinate(rect.column),
    height: boundedCoordinate(rect.height),
    row: boundedCoordinate(rect.row),
    width: boundedCoordinate(rect.width),
  });
}

function queueDiagnostic(input: VisualInspectorQueueInput | null): VisualInspectorQueue {
  if (input === null) {
    return Object.freeze({
      available: false,
      capacity: null,
      droppedEvents: 0,
      pendingEvents: 0,
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: 0,
    });
  }
  return Object.freeze({
    available: true,
    capacity: input.capacity === undefined ? null : boundedCoordinate(input.capacity),
    droppedEvents: boundedCoordinate(input.droppedEvents ?? 0),
    pendingEvents: boundedCoordinate(input.pendingEvents ?? 0),
    pendingInputEvents: boundedCoordinate(input.pendingInputEvents ?? 0),
    pendingOutputBytes: boundedCoordinate(input.pendingOutputBytes ?? 0),
    wakeCount: boundedCoordinate(input.wakeCount ?? 0),
  });
}

function visualWarnings(
  output: ComponentTestOutput,
  layout: VisualInspectorLayout,
  focus: VisualInspectorFocus,
  hit: VisualInspectorHit,
  queue: VisualInspectorQueue,
): readonly VisualInspectorWarning[] {
  const warnings: VisualInspectorWarning[] = [];
  if (!queue.available) {
    warnings.push(
      warning(
        "queue-unavailable",
        "native queue state was not supplied",
        "provide an immutable queue snapshot when diagnosing wake behavior",
      ),
    );
  }
  if (queue.pendingEvents > 0 || queue.pendingInputEvents > 0 || queue.pendingOutputBytes > 0) {
    warnings.push(
      warning(
        "queue-backlog",
        "native queue has pending work",
        "drain or inspect the host queue without dispatching from the inspector",
      ),
    );
  }
  if (queue.droppedEvents > 0) {
    warnings.push(
      warning(
        "queue-dropped",
        "native queue reports dropped events",
        "compare the trace gap before relying on this visual snapshot",
      ),
    );
  }
  if (layout.diagnostics.length > 0) {
    warnings.push(
      warning(
        "layout-diagnostic",
        "layout solver reported bounded diagnostics",
        "inspect placement constraints before changing paint or focus",
      ),
    );
  }
  if (layout.clippedCount > 0) {
    warnings.push(
      warning(
        "layout-clipped",
        "one or more placements are clipped",
        "check the clipped rectangle and viewport bounds",
      ),
    );
  }
  if (focus.focusedNodeId !== null && !focus.focusOrder.includes(focus.focusedNodeId)) {
    warnings.push(
      warning(
        "focus-missing",
        "focused node is absent from the focus order",
        "reconcile focus after the next admitted scene revision",
      ),
    );
  }
  if (hit.regionCount > hit.visibleRegionCount) {
    warnings.push(
      warning(
        "hit-region-hidden",
        "some hit regions are not visible",
        "use visible paint order and clipping when diagnosing pointer routing",
      ),
    );
  }
  if (output.frame.columns > MAX_VISUAL_ENTRIES || output.frame.rows > MAX_VISUAL_ENTRIES) {
    warnings.push(
      warning(
        "capture-bounded",
        "capture previews use bounded viewport dimensions",
        "inspect the frame hash before comparing a clipped preview",
      ),
    );
  }
  return Object.freeze(warnings);
}

function sensitiveNodeIds(output: ComponentTestOutput): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const node of output.scene.nodes) {
    if (node.semantics?.sensitive !== true) continue;
    const bounds = output.accessibility.nodes.find((candidate) => candidate.id === node.id)?.bounds;
    if (bounds === null || bounds === undefined) {
      for (const span of output.frame.spans) ids.add(span.semanticOwner);
      continue;
    }
    let matched = false;
    for (const span of output.frame.spans) {
      if (
        span.row >= bounds.row &&
        span.row < bounds.row + bounds.height &&
        span.startColumn < bounds.column + bounds.width &&
        span.startColumn + span.width > bounds.column
      ) {
        ids.add(span.semanticOwner);
        matched = true;
      }
    }
    if (!matched) ids.add(node.id);
  }
  return ids;
}

function sensitiveCaptureRanges(
  frame: CellFrame,
  ansiSpans: readonly NativeAnsiSpan[] | undefined,
  redactedNodeIds: ReadonlySet<string>,
  outputLength: number,
): readonly DiagnosticNativeAnsiRange[] | undefined {
  if (redactedNodeIds.size === 0) return undefined;
  if (ansiSpans === undefined || ansiSpans.length === 0) {
    return outputLength === 0
      ? Object.freeze([])
      : Object.freeze([{ start: 0, end: outputLength }]);
  }
  const ranges = ansiSpans.flatMap((ansiSpan) => {
    const ansiEnd = ansiSpan.column + ansiSpan.width;
    const sensitive = frame.spans.some(
      (span) =>
        redactedNodeIds.has(span.semanticOwner) &&
        span.row === ansiSpan.row &&
        span.startColumn < ansiEnd &&
        span.startColumn + span.width > ansiSpan.column,
    );
    return sensitive ? [{ start: ansiSpan.start, end: ansiSpan.end }] : [];
  });
  if (ranges.length === 0 && outputLength > 0) {
    return Object.freeze([{ start: 0, end: outputLength }]);
  }
  return Object.freeze(ranges);
}

function warning(
  code: VisualInspectorWarning["code"],
  message: string,
  remedy: string,
): VisualInspectorWarning {
  return Object.freeze({ code, message, remedy });
}

function parentMap(interaction: SceneRenderInteraction): ReadonlyMap<string, string> {
  const parents = new Map<string, string>();
  for (const parent of interaction.parents) {
    if (parent.parentId !== null) parents.set(idText(parent.childId), idText(parent.parentId));
  }
  return parents;
}

export type {
  ReadOnlyVisualInspector,
  VisualInspectorColorDepth,
  VisualInspectorFocus,
  VisualInspectorFocusScope,
  VisualInspectorHit,
  VisualInspectorHitRegion,
  VisualInspectorLayout,
  VisualInspectorLayoutDiagnostic,
  VisualInspectorLayoutPlacement,
  VisualInspectorOptions,
  VisualInspectorPaint,
  VisualInspectorPaintSpan,
  VisualInspectorPaintStyle,
  VisualInspectorQueue,
  VisualInspectorQueueInput,
  VisualInspectorRect,
  VisualInspectorRevisions,
  VisualInspectorScene,
  VisualInspectorSceneNode,
  VisualInspectorSceneRoot,
  VisualInspectorSceneSurface,
  VisualInspectorSnapshot,
  VisualInspectorTarget,
  VisualInspectorWarning,
  VisualPngCapture,
};
