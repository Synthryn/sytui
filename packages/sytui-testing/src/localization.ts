import { createElement, type UIElement } from "@sytui/jsx";
import type { InputInteractionArtifactSnapshot, NativeInteractionGeometry } from "@sytui/host-node";
import type { AccessibilitySnapshot, SceneSnapshot, SemanticSnapshot } from "@sytui/spec";

import { createComponentTestRenderer } from "./component-renderer.ts";
import {
  prepareComponentRender,
  type ComponentSemanticRender,
} from "./component-renderer-commit.ts";
import {
  NativeComponentRenderer,
  projectNativeComponentRender,
} from "./component-renderer-native.ts";
import { outputFor } from "./component-renderer-helpers.ts";
import type {
  ComponentTestNativeOutput,
  ComponentTestViewport,
} from "./component-renderer-types.ts";
import {
  countLayer,
  layerForStage,
  mutationForCase,
  nativeRootMutation,
  parseCases,
  patchArtifactIdentity,
  removeRootTarget,
  semanticLeakSource,
  semanticProjectionMutation,
  stableSerialize,
  stageForCase,
  stageOrder,
  type LocalizationMutation,
  type NativeLocalizationMutation,
  type SemanticLocalizationMutation,
} from "./localization-cases.ts";
import {
  EMPTY_COUNTS,
  LOCALIZATION_LAYERS,
  SESSION_GENERATION,
  VIEWPORT,
  type LocalizationCase,
  type LocalizationMutationBoundary,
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
  LocalizationMutationBoundary,
  LocalizationNativeEvidence,
  LocalizationObservation,
  LocalizationPipelineOptions,
  LocalizationPipelineSummary,
  LocalizationRun,
  LocalizationStage,
} from "./localization-types.ts";

type LocalizationBoundarySignatures = Readonly<Record<LocalizationMutationBoundary, string>>;

const localizationBoundarySignatures = new WeakMap<object, LocalizationBoundarySignatures>();
const LOCALIZATION_BOUNDARIES: readonly LocalizationMutationBoundary[] = Object.freeze([
  "authored",
  "semantic",
  "native",
]);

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
  const observations = parsed.cases.map((candidate) =>
    observeCase(candidate, baselineResult.value, options),
  );
  const passed = observations.filter((observation) => observation.pass).length;
  const supported = observations.filter((observation) => observation.verified).length;
  const leakageNegativeControl = runLeakageNegativeControl(baselineResult.value, options);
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
    leakageNegativeControl,
    pass:
      observations.length === 30 &&
      passed >= 28 &&
      supported === observations.length &&
      leakageNegativeControl,
  });
}

function executePipeline(
  options: LocalizationPipelineOptions,
  mutation?: LocalizationMutation,
): LocalizationPipelineResult {
  if (mutation?.boundary === "native") return executeNativeBoundary(options, mutation);
  if (mutation?.boundary === "semantic") return executeSemanticBoundary(options, mutation);
  return executeAuthoredBoundary(options, mutation);
}

function executeAuthoredBoundary(
  options: LocalizationPipelineOptions,
  mutation?: Extract<LocalizationMutation, { readonly boundary: "authored" }>,
): LocalizationPipelineResult {
  const viewport = mutation?.viewport ?? options.viewport ?? VIEWPORT;
  const sessionGeneration =
    mutation?.sessionGeneration ?? options.sessionGeneration ?? SESSION_GENERATION;
  const authored = mutation?.authored ?? createAuthoredScene();
  let renderer: ReturnType<typeof createComponentTestRenderer> | null = null;
  try {
    renderer = createComponentTestRenderer(authored, {
      actionPolicy: "allow-unmanaged",
      focusedNodeId: mutation?.focusedNodeId ?? null,
      sessionGeneration,
      viewport,
    });
    if (mutation?.rerender === true) {
      const rerendered = renderer.rerender(authored);
      if (!rerendered.ok) throw new Error(`localization rerender failed: ${rerendered.error.code}`);
    }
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

function executeSemanticBoundary(
  options: LocalizationPipelineOptions,
  mutation: SemanticLocalizationMutation,
): LocalizationPipelineResult {
  const viewport = options.viewport ?? VIEWPORT;
  const sessionGeneration = options.sessionGeneration ?? SESSION_GENERATION;
  const prepared = prepareComponentRender({
    baseRevision: null,
    element: mutation.authored,
    focusedNodeId: null,
    inputSelection: undefined,
    revision: 1n,
    sessionGeneration,
    styleEnvironment: undefined,
    styleState: undefined,
    theme: undefined,
    themeProfileHash: undefined,
    unicodeProfile: undefined,
    viewport,
  });
  if (!prepared.ok) return pipelineFailure("semantic", prepared.error.code);
  const projection = semanticProjectionMutation(prepared.value.semantic, mutation.field);
  if (projection === null) return pipelineFailure("semantic", "semantic mutation was unavailable");
  return executePreparedNative(
    mutation.authored,
    projection.source,
    projection.artifacts,
    projection.source.nativeRoot,
    projection.artifacts,
    viewport,
    projection.focusedNodeId,
  );
}

function executeNativeBoundary(
  options: LocalizationPipelineOptions,
  mutation: NativeLocalizationMutation,
): LocalizationPipelineResult {
  const viewport = options.viewport ?? VIEWPORT;
  const sessionGeneration = options.sessionGeneration ?? SESSION_GENERATION;
  const authored = mutation.authored;
  const prepared = prepareComponentRender({
    baseRevision: null,
    element: authored,
    focusedNodeId: null,
    inputSelection: undefined,
    revision: 1n,
    sessionGeneration,
    styleEnvironment: undefined,
    styleState: undefined,
    theme: undefined,
    themeProfileHash: undefined,
    unicodeProfile: undefined,
    viewport,
  });
  if (!prepared.ok) return pipelineFailure("semantic", prepared.error.code);
  const semantic = mutation.semanticLeak
    ? semanticLeakSource(prepared.value.semantic)
    : prepared.value.semantic;
  const artifacts =
    mutation.nativeArtifacts ??
    (mutation.dropRootTarget === true
      ? removeRootTarget(prepared.value.artifacts)
      : mutation.artifactIdentity === undefined
        ? prepared.value.artifacts
        : patchArtifactIdentity(prepared.value.artifacts, mutation.artifactIdentity));
  return executePreparedNative(
    authored,
    semantic,
    artifacts,
    mutation.nativeRoot ?? nativeRootMutation(semantic.nativeRoot, mutation.field),
    artifacts,
    mutation.nativeViewport ?? viewport,
    null,
    mutation.warmup,
  );
}

function executePreparedNative(
  authored: UIElement,
  semantic: ComponentSemanticRender,
  artifacts: InputInteractionArtifactSnapshot,
  nativeRoot: UIElement,
  nativeArtifacts: InputInteractionArtifactSnapshot,
  viewport: ComponentTestViewport,
  focusedNodeId: bigint | null,
  warmup = false,
): LocalizationPipelineResult {
  let native: NativeComponentRenderer | null = null;
  try {
    native = new NativeComponentRenderer(BigInt(nativeArtifacts.sessionGeneration));
    const request = {
      artifacts: nativeArtifacts,
      element: semantic.element,
      nativeRoot,
      scene: semantic.scene,
      syntheticNodeIds: semantic.syntheticNodeIds,
      targetIdentities: semantic.targetIdentities,
      unicodeProfile: semantic.unicodeProfile,
      themeProfileHash: semantic.themeProfileHash,
      theme: semantic.theme,
      styleEnvironment: semantic.styleEnvironment,
      viewport,
    } as const;
    if (warmup) native.commit(request);
    const nativeCommit = native.commit(request);
    const projected = projectNativeComponentRender(semantic, artifacts, nativeCommit);
    const rendered = outputFor(projected.rendered, [], focusedNodeId, nativeCommit);
    const nativeEvidence = nativeEvidenceFor(
      nativeCommit,
      BigInt(nativeArtifacts.sessionGeneration),
      nativeArtifacts.sceneRevision,
      viewport,
    );
    const result = artifactsForOutput(
      authored,
      semantic.scene,
      rendered.semantic,
      rendered.accessibility,
      nativeEvidence,
    );
    native.dispose();
    native = null;
    return Object.freeze({ ok: true, value: result });
  } catch (cause: unknown) {
    if (native !== null) {
      try {
        native.dispose();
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
  const artifacts = Object.freeze({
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
  localizationBoundarySignatures.set(artifacts, boundarySignaturesFor(artifacts));
  return artifacts;
}

function boundarySignaturesFor(
  artifacts: LocalizationPipelineArtifacts,
): Readonly<Record<LocalizationMutationBoundary, string>> {
  return Object.freeze({
    authored: stableSerialize(artifacts.authored),
    semantic: stableSerialize({
      scene: artifacts.scene,
      semantic: artifacts.semantic,
      textualAccessibility: artifacts.accessibility.textualProjection,
    }),
    native: stableSerialize(artifacts.native),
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
  const ansiSpans = applied.ansiSpans;
  if (geometry === undefined || frame === undefined || ansiSpans === undefined) {
    throw new Error(
      "native localization requires applied geometry, frame, and ANSI span witnesses",
    );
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
    ansiSpans,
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
  const rootNodeId = scene.roots[0]?.nodeId;
  const firstPlacement =
    (rootNodeId === undefined
      ? undefined
      : native.geometry.placements.find((placement) => placement.node === rootNodeId)) ??
    native.geometry.placements[0];
  const firstSpan = native.frame.spans[0];
  const firstHit = native.geometry.hitRegions?.[0];
  const inputNode = scene.nodes.find((node) => node.props.kind === "input");
  const applied = native.applied;
  return Object.freeze({
    semantic: Object.freeze({
      revision: scene.revision,
      focusNode: semantic.focusedNodeId ?? "none",
      actionId: firstNode?.bindings[0]?.actionId ?? "none",
      selection: inputNode?.props.kind === "input" ? inputNode.props.value : "none",
      sceneNodeCount: String(scene.nodes.length),
      bindingCount: String(scene.nodes.reduce((count, node) => count + node.bindings.length, 0)),
      generation: scene.sessionGeneration,
      portalCount: String(scene.nodes.filter((node) => node.props.kind === "portal").length),
      accessibleText: accessibility.textualProjection.map((record) => record.text).join("|"),
      semanticNodeCount: String(semantic.nodes.length),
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
      ansiSpanCount: String(native.ansiSpans.length),
      unicodeWidth: String(
        native.frame.spans.reduce((width, span) => Math.max(width, span.width), 0),
      ),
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
  baseline: LocalizationPipelineArtifacts,
  options: LocalizationPipelineOptions,
): LocalizationObservation {
  const mutation = mutationForCase(candidate, baseline);
  const execution = mutation === null ? null : executePipeline(options, mutation);
  const mutated = execution?.ok === true ? execution.value.evidence : baseline.evidence;
  const observedLayers = LOCALIZATION_LAYERS.filter(
    (layer) => serializeRecord(mutated[layer]) !== serializeRecord(baseline.evidence[layer]),
  );
  const failedStage = execution?.ok === false ? execution.stage : null;
  const changedLayers =
    failedStage === null
      ? observedLayers
      : Object.freeze([layerForStage(failedStage), ...observedLayers]).filter(
          (layer, index, layers) => layers.indexOf(layer) === index,
        );
  const firstFailureLayer = changedLayers[0] ?? null;
  const firstFailureStage = firstFailureLayer;
  const intendedStage = stageForCase(candidate);
  const firstFailureIndex = firstFailureStage === null ? -1 : stageOrder(firstFailureStage);
  const intendedIndex = stageOrder(intendedStage);
  const mutationBoundary = mutation?.boundary ?? null;
  const firstDivergenceBoundary =
    execution?.ok === true ? firstDivergenceBetween(baseline, execution.value) : null;
  const fieldChanged =
    execution?.ok === true &&
    mutated[candidate.layer][candidate.field] !==
      baseline.evidence[candidate.layer][candidate.field];
  const unrelatedGoldenChurn =
    candidate.evidenceStatus === "unavailable" ||
    mutationBoundary === null ||
    firstDivergenceBoundary !== mutationBoundary ||
    execution?.ok !== true ||
    !fieldChanged ||
    firstFailureStage === null ||
    firstFailureIndex < intendedIndex ||
    firstFailureLayer !== candidate.layer;
  return Object.freeze({
    id: candidate.id,
    mutationBoundary,
    firstDivergenceBoundary,
    intendedLayer: candidate.layer,
    firstFailureLayer: firstFailureStage === null ? null : layerForStage(firstFailureStage),
    firstFailureStage,
    intendedStage,
    changedLayers: Object.freeze(changedLayers),
    unrelatedGoldenChurn,
    fieldChanged,
    evidenceStatus: candidate.evidenceStatus,
    verified: candidate.evidenceStatus === "observed",
    pass: !unrelatedGoldenChurn && candidate.evidenceStatus === "observed",
  });
}

function firstDivergenceBetween(
  baseline: LocalizationPipelineArtifacts,
  mutated: LocalizationPipelineArtifacts,
): LocalizationMutationBoundary | null {
  const baselineSignatures = localizationBoundarySignatures.get(baseline);
  const mutatedSignatures = localizationBoundarySignatures.get(mutated);
  if (baselineSignatures === undefined || mutatedSignatures === undefined) return null;
  return (
    LOCALIZATION_BOUNDARIES.find(
      (boundary) => baselineSignatures[boundary] !== mutatedSignatures[boundary],
    ) ?? null
  );
}

function runLeakageNegativeControl(
  baseline: LocalizationPipelineArtifacts,
  options: LocalizationPipelineOptions,
): boolean {
  const mutation: NativeLocalizationMutation = Object.freeze({
    boundary: "native",
    field: "frameHash",
    authored: baseline.authored,
    semanticLeak: true,
  });
  const execution = executePipeline(options, mutation);
  if (!execution.ok) return false;
  const mutated = execution.value;
  const firstDivergenceBoundary = firstDivergenceBetween(baseline, mutated);
  const semanticChanged =
    serializeRecord(mutated.evidence.semantic) !== serializeRecord(baseline.evidence.semantic);
  const nativeChanged =
    serializeRecord(mutated.evidence["native-applied"]) !==
    serializeRecord(baseline.evidence["native-applied"]);
  return (
    mutation.boundary === "native" &&
    firstDivergenceBoundary !== mutation.boundary &&
    firstDivergenceBoundary === "semantic" &&
    semanticChanged &&
    nativeChanged
  );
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
    leakageNegativeControl: false,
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
