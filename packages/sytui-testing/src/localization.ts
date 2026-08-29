import { createElement, type UIElement } from "@sytui/jsx";
import type { NativeInteractionGeometry } from "@sytui/host-node";
import type { AccessibilitySnapshot, SceneSnapshot, SemanticSnapshot } from "@sytui/spec";

import { createComponentTestRenderer } from "./component-renderer.ts";
import type { ComponentTestNativeOutput } from "./component-renderer-types.ts";
import {
  countLayer,
  layerForStage,
  mutateEvidence,
  parseCases,
  stageForCase,
  stageOrder,
} from "./localization-cases.ts";
import {
  EMPTY_COUNTS,
  LOCALIZATION_LAYERS,
  SESSION_GENERATION,
  VIEWPORT,
  type LocalizationCase,
  type LocalizationEvidence,
  type LocalizationNativeEvidence,
  type LocalizationObservation,
  type LocalizationPipelineArtifacts,
  type LocalizationPipelineOptions,
  type LocalizationPipelineResult,
  type LocalizationRun,
} from "./localization-types.ts";

export { LOCALIZATION_LAYERS } from "./localization-types.ts";
export type {
  LocalizationCase,
  LocalizationEvidence,
  LocalizationEvidenceStatus,
  LocalizationLayer,
  LocalizationNativeEvidence,
  LocalizationObservation,
  LocalizationPipelineOptions,
  LocalizationPipelineSummary,
  LocalizationRun,
  LocalizationStage,
} from "./localization-types.ts";

/** Build a deterministic baseline from semantic metadata and applied native evidence. */
export function createLocalizationBaseline(
  options: LocalizationPipelineOptions = {},
): LocalizationEvidence {
  const pipeline = executePipeline(options);
  if (!pipeline.ok) throw new Error(`localization baseline unavailable: ${pipeline.error}`);
  return pipeline.value.evidence;
}

/** Serialize semantic and native evidence without terminal byte encoding. */
export function serializeLocalizationEvidence(evidence: LocalizationEvidence): string {
  return LOCALIZATION_LAYERS.map(
    (layer) => `${JSON.stringify(layer)}:${serializeRecord(evidence[layer])}`,
  ).join(",");
}

/** Run bounded mutations against semantic metadata and the native applied witness. */
export function runLocalizationSuite(
  input: unknown,
  options: LocalizationPipelineOptions = {},
): LocalizationRun {
  const parsed = parseCases(input);
  if (!parsed.ok) return invalidRun(parsed.errors);

  const baselineResult = executePipeline(options);
  if (!baselineResult.ok) {
    return Object.freeze({
      ...invalidRun([baselineResult.error]),
      pipeline: null,
    });
  }
  const baseline = baselineResult.value.evidence;
  const observations = parsed.cases.map((candidate) => observeCase(candidate, baseline));
  const passed = observations.filter((observation) => observation.pass).length;
  const supported = observations.filter((observation) => observation.verified).length;
  const counts = Object.freeze({
    semantic: countLayer(parsed.cases, "semantic"),
    "native-applied": countLayer(parsed.cases, "native-applied"),
  });
  return Object.freeze({
    fixtureValid: true,
    fixtureErrors: Object.freeze([]),
    total: observations.length,
    passed,
    threshold: 28,
    baseline,
    pipeline: baselineResult.value.summary,
    observations: Object.freeze(observations),
    counts,
    supported,
    unsupported: observations.length - supported,
    verified: supported === observations.length,
    pass: observations.length === 30 && passed >= 28,
  });
}

function executePipeline(options: LocalizationPipelineOptions): LocalizationPipelineResult {
  const viewport = options.viewport ?? VIEWPORT;
  const sessionGeneration = options.sessionGeneration ?? SESSION_GENERATION;
  const authored = createAuthoredScene();
  let renderer: ReturnType<typeof createComponentTestRenderer> | null = null;
  try {
    renderer = createComponentTestRenderer(authored, {
      actionPolicy: "allow-unmanaged",
      sessionGeneration,
      viewport,
    });
    const output = renderer.output;
    const native = nativeEvidenceFor(
      output.native,
      sessionGeneration,
      output.scene.revision,
      viewport,
    );
    const artifacts = artifactsForOutput(
      authored,
      output.scene,
      output.semantic,
      output.accessibility,
      native,
    );
    const disposed = renderer.dispose();
    renderer = null;
    if (!disposed.ok) return pipelineFailure("native-applied", disposed.error.code);
    return Object.freeze({ ok: true, value: artifacts });
  } catch (cause: unknown) {
    if (renderer !== null) {
      try {
        renderer.dispose();
      } catch (cleanup: unknown) {
        return pipelineFailure(
          "native-applied",
          `${describeCause(cause)}; cleanup failed: ${describeCause(cleanup)}`,
        );
      }
    }
    return pipelineFailure("native-applied", describeCause(cause));
  }
}

function artifactsForOutput(
  authored: UIElement,
  scene: SceneSnapshot,
  semantic: SemanticSnapshot,
  accessibility: AccessibilitySnapshot,
  native: LocalizationNativeEvidence,
): LocalizationPipelineArtifacts {
  const evidence = evidenceFromArtifacts(scene, semantic, accessibility, native);
  return Object.freeze({
    authored,
    scene,
    semantic,
    accessibility,
    native,
    evidence,
    summary: Object.freeze({
      authoredKind: "view",
      sceneRevision: scene.revision,
      nativeTransaction: native.applied.transaction,
      nativeFrameHash: native.frame.frameHash,
      nativeGeometryHash: native.geometry.geometryHash,
      viewportColumns: native.frame.columns,
      viewportRows: native.frame.rows,
      outputByteLength: native.outputByteLength,
    }),
  });
}

function nativeEvidenceFor(
  native: ComponentTestNativeOutput,
  sessionGeneration: bigint,
  sceneRevision: string,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): LocalizationNativeEvidence {
  const applied = native.applied;
  const geometry = applied.geometry;
  const frame = applied.nativeFrame;
  if (geometry === undefined || frame === undefined) {
    throw new Error("native localization requires an applied geometry and frame witness");
  }
  if (
    !native.acknowledgement.accepted ||
    native.acknowledgement.transaction !== applied.transaction ||
    applied.sceneRevision !== sceneRevision ||
    applied.sessionGeneration !== String(sessionGeneration) ||
    applied.columns !== viewport.columns ||
    applied.rows !== viewport.rows ||
    applied.columns !== frame.columns ||
    applied.rows !== frame.rows ||
    (geometry.witness !== undefined &&
      (geometry.witness.transaction !== applied.transaction ||
        geometry.witness.sessionGeneration !== applied.sessionGeneration ||
        geometry.witness.sceneRevision !== applied.sceneRevision ||
        geometry.witness.rootEpoch !== applied.rootEpoch ||
        geometry.witness.columns !== applied.columns ||
        geometry.witness.rows !== applied.rows))
  ) {
    throw new Error("native localization witness does not match the committed semantic revision");
  }
  return Object.freeze({
    acknowledgement: native.acknowledgement.transaction,
    applied,
    geometry,
    frame,
    outputByteLength: native.output.byteLength,
  });
}

function evidenceFromArtifacts(
  scene: SceneSnapshot,
  semantic: SemanticSnapshot,
  accessibility: AccessibilitySnapshot,
  native: LocalizationNativeEvidence,
): LocalizationEvidence {
  const firstNode = scene.nodes[0];
  const firstPlacement = native.geometry.placements[0];
  const firstSpan = native.frame.spans[0];
  const firstHit = native.geometry.hitRegions?.[0];
  const inputNode = scene.nodes.find((node) => node.props.kind === "input");
  const portalNode = scene.nodes.find((node) => node.props.kind === "portal");
  const cursor = native.frame.cursor;
  const applied = native.applied;
  return Object.freeze({
    semantic: Object.freeze({
      revision: scene.revision,
      focusNode: semantic.focusedNodeId ?? "none",
      actionId: firstNode?.bindings[0]?.actionId ?? "none",
      selection: inputNode?.props.kind === "input" ? inputNode.props.value : "none",
      errorCode: "unavailable",
      cancellation: "unavailable",
      generation: scene.sessionGeneration,
      portalOwner: portalNode?.portalTarget ?? "main",
      accessibleText: accessibility.textualProjection.map((record) => record.text).join("|"),
      closeReason: "unavailable",
    }),
    "native-applied": Object.freeze({
      viewportColumns: String(native.frame.columns),
      viewportRows: String(native.frame.rows),
      panelWidth: String(firstPlacement?.rect.width ?? 0),
      panelHeight: String(firstPlacement?.rect.height ?? 0),
      spanOwner: firstPlacement?.node ?? "none",
      clipRect: rectangleValue(firstPlacement?.clippedRect),
      styleId: firstSpan?.styleId ?? "none",
      hitOwner: firstHit?.owner.node ?? firstPlacement?.owner ?? "none",
      cursorIntent: cursor?.visible === true ? "visible" : "hidden",
      unicodeWidth: String(firstSpan?.width ?? 0),
      transactionId: applied.transaction,
      frameHash: native.frame.frameHash,
      geometryHash: native.geometry.geometryHash,
      outputBytes: String(native.outputByteLength),
      appliedRevision: applied.sceneRevision,
      appliedGeneration: applied.sessionGeneration,
      rootEpoch: applied.rootEpoch,
      nativeSpanCount: String(native.frame.spans.length),
      nativeCellCount: String(native.frame.cells.length),
      outputWitness: `${applied.transaction}:${native.frame.frameHash}:${native.outputByteLength}`,
    }),
  });
}

function observeCase(
  candidate: LocalizationCase,
  baseline: LocalizationEvidence,
): LocalizationObservation {
  const mutated = mutateEvidence(baseline, candidate);
  const changedLayers = LOCALIZATION_LAYERS.filter(
    (layer) => serializeRecord(mutated[layer]) !== serializeRecord(baseline[layer]),
  );
  const firstFailureLayer = changedLayers[0] ?? null;
  const firstFailureStage = firstFailureLayer;
  const intendedStage = stageForCase(candidate);
  const firstFailureIndex = firstFailureStage === null ? -1 : stageOrder(firstFailureStage);
  const intendedIndex = stageOrder(intendedStage);
  const unrelatedGoldenChurn =
    changedLayers.length !== 1 ||
    firstFailureIndex < intendedIndex ||
    firstFailureLayer !== candidate.layer;
  return Object.freeze({
    id: candidate.id,
    intendedLayer: candidate.layer,
    firstFailureLayer: firstFailureStage === null ? null : layerForStage(firstFailureStage),
    firstFailureStage,
    intendedStage,
    changedLayers: Object.freeze(changedLayers),
    unrelatedGoldenChurn,
    evidenceStatus: candidate.evidenceStatus,
    verified: candidate.evidenceStatus === "observed",
    pass: !unrelatedGoldenChurn,
  });
}

function invalidRun(errors: readonly string[]): LocalizationRun {
  return Object.freeze({
    fixtureValid: false,
    fixtureErrors: Object.freeze([...errors]),
    total: 0,
    passed: 0,
    threshold: 28,
    baseline: emptyEvidence(),
    pipeline: null,
    observations: Object.freeze([]),
    counts: EMPTY_COUNTS,
    supported: 0,
    unsupported: 0,
    verified: false,
    pass: false,
  });
}

function createAuthoredScene(): UIElement {
  return createElement("view", {
    id: "localization-root",
    label: "localization",
    style: {
      layout: {
        direction: "column",
        width: { kind: "cells", value: 60 },
        height: { kind: "cells", value: 8 },
        gap: 1,
        padding: 1,
        overflow: "clip",
      },
      paint: { foreground: "white", background: "black", emphasis: ["bold"] },
      interaction: { focusable: true, pointerEvents: "auto" },
    },
    semantics: { role: "application", name: "localization" },
    bindings: [
      {
        actionId: "open-command-palette",
        commandId: "open-command-palette",
        title: "open command palette",
        keyboardRoutes: [{ keys: ["Enter"] }],
        pointerRoutes: [{ gesture: "activate", button: "primary" }],
      },
    ],
    children: [
      createElement("text", {
        text: "SyTUI localization",
        selectable: true,
        semantics: { role: "heading", name: "SyTUI localization" },
      }),
      createElement("input", {
        value: "search",
        placeholder: "type to search",
        semantics: { role: "textbox", name: "search" },
      }),
    ],
  });
}

function emptyEvidence(): LocalizationEvidence {
  return Object.freeze({
    semantic: Object.freeze({}),
    "native-applied": Object.freeze({}),
  });
}

function pipelineFailure(
  stage: "semantic" | "native-applied",
  error: string,
): LocalizationPipelineResult {
  return Object.freeze({ ok: false, stage, error });
}

function rectangleValue(
  rectangle: NativeInteractionGeometry["placements"][number]["clippedRect"],
): string {
  return rectangle === null || rectangle === undefined
    ? "none"
    : `${rectangle.column},${rectangle.row},${rectangle.width},${rectangle.height}`;
}

function serializeRecord(record: Readonly<Record<string, string>>): string {
  const keys = Object.keys(record).toSorted();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${JSON.stringify(record[key])}`).join(",")}}`;
}

function describeCause(cause: unknown): string {
  return cause instanceof Error ? `${cause.name}:${cause.message}` : typeof cause;
}
