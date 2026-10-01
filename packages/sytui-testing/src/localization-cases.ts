import {
  createElement,
  semanticArtifactsForScene,
  type UIElement,
  type UIPropValue,
} from "@sytui/jsx";
import {
  createInputInteractionArtifactSnapshot,
  type InputInteractionArtifactSnapshot,
} from "@sytui/host-node";
import type { SceneSnapshot } from "@sytui/spec";

import type { ComponentSemanticRender } from "./component-renderer-commit.ts";
import type { ComponentTestViewport } from "./component-renderer-types.ts";
import {
  LOCALIZATION_LAYERS,
  type LocalizationCase,
  type LocalizationEvidenceStatus,
  type LocalizationLayer,
  type LocalizationPipelineArtifacts,
  type LocalizationStage,
} from "./localization-types.ts";

export interface AuthoredLocalizationMutation {
  readonly boundary: "authored";
  readonly field: string;
  readonly authored: UIElement;
  readonly focusedNodeId?: bigint | null;
  readonly rerender?: boolean;
  readonly sessionGeneration?: bigint;
  readonly viewport?: ComponentTestViewport;
}

export interface SemanticLocalizationMutation {
  readonly boundary: "semantic";
  readonly field: string;
  readonly authored: UIElement;
}

export interface NativeLocalizationMutation {
  readonly boundary: "native";
  readonly field: string;
  readonly authored: UIElement;
  readonly nativeRoot?: UIElement;
  readonly nativeArtifacts?: InputInteractionArtifactSnapshot;
  readonly nativeViewport?: ComponentTestViewport;
  readonly warmup?: boolean;
  readonly semanticLeak?: boolean;
  readonly dropRootTarget?: boolean;
  readonly artifactIdentity?: "sceneRevision" | "sessionGeneration";
}

export type LocalizationMutation =
  | AuthoredLocalizationMutation
  | SemanticLocalizationMutation
  | NativeLocalizationMutation;

export function mutationForCase(
  candidate: LocalizationCase,
  baseline: LocalizationPipelineArtifacts,
): LocalizationMutation | null {
  if (candidate.evidenceStatus === "unavailable") return null;
  if (candidate.layer === "native-applied") return nativeMutation(candidate.field, baseline);
  if (
    candidate.field === "revision" ||
    candidate.field === "focusNode" ||
    candidate.field === "generation"
  ) {
    return semanticMutation(candidate.field, baseline);
  }
  return authoredMutation(candidate.field, baseline);
}

function semanticMutation(
  field: string,
  baseline: LocalizationPipelineArtifacts,
): LocalizationMutation | null {
  if (field !== "revision" && field !== "focusNode" && field !== "generation") return null;
  return Object.freeze({ boundary: "semantic", field, authored: baseline.authored });
}

function authoredMutation(
  field: string,
  baseline: LocalizationPipelineArtifacts,
): LocalizationMutation | null {
  const authored = baseline.authored;
  switch (field) {
    case "sceneNodeCount":
      return Object.freeze({
        boundary: "authored",
        field,
        authored: appendUnsemanticText(authored, "authored additional node"),
      });
    case "bindingCount":
      return Object.freeze({
        boundary: "authored",
        field,
        authored: appendRootBinding(authored),
      });
    case "actionId":
      return Object.freeze({ boundary: "authored", field, authored: patchRootBinding(authored) });
    case "selection":
      return Object.freeze({
        boundary: "authored",
        field,
        authored: patchFirstKind(authored, "input", { value: "changed" }),
      });
    case "portalCount":
      return Object.freeze({
        boundary: "authored",
        field,
        authored: appendPortal(authored),
      });
    case "semanticNodeCount":
      return Object.freeze({
        boundary: "authored",
        field,
        authored: appendSemanticText(authored, "authored additional semantic node"),
      });
    case "accessibleText":
      return Object.freeze({
        boundary: "authored",
        field,
        authored: patchFirstKind(authored, "text", { text: "changed" }),
      });
    default:
      return null;
  }
}

function nativeMutation(
  field: string,
  baseline: LocalizationPipelineArtifacts,
): LocalizationMutation | null {
  const authored = baseline.authored;
  switch (field) {
    case "viewportColumns":
      return Object.freeze({
        boundary: "native",
        field,
        authored,
        nativeViewport: {
          columns: baseline.native.frame.columns + 1,
          rows: baseline.native.frame.rows,
        },
      });
    case "viewportRows":
      return Object.freeze({
        boundary: "native",
        field,
        authored,
        nativeViewport: {
          columns: baseline.native.frame.columns,
          rows: baseline.native.frame.rows + 1,
        },
      });
    case "spanOwner":
    case "hitOwner":
      return Object.freeze({ boundary: "native", field, authored, dropRootTarget: true });
    case "transactionId":
      return Object.freeze({ boundary: "native", field, authored, warmup: true });
    case "appliedRevision":
    case "rootEpoch":
      return Object.freeze({
        boundary: "native",
        field,
        authored,
        artifactIdentity: "sceneRevision",
      });
    case "appliedGeneration":
      return Object.freeze({
        boundary: "native",
        field,
        authored,
        artifactIdentity: "sessionGeneration",
      });
    case "ansiSpanCount":
      return Object.freeze({ boundary: "native", field, authored });
    case "nativeCellCount":
      return Object.freeze({
        boundary: "native",
        field,
        authored,
        nativeViewport: {
          columns: baseline.native.frame.columns + 1,
          rows: baseline.native.frame.rows,
        },
      });
    case "panelWidth":
    case "panelHeight":
    case "clipRect":
    case "styleId":
    case "unicodeWidth":
    case "frameHash":
    case "geometryHash":
    case "outputBytes":
    case "nativeSpanCount":
    case "outputWitness":
      return Object.freeze({ boundary: "native", field, authored });
    default:
      return null;
  }
}

export interface SemanticProjectionMutation {
  readonly source: ComponentSemanticRender;
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly focusedNodeId: bigint | null;
}

export function semanticProjectionMutation(
  source: ComponentSemanticRender,
  field: string,
): SemanticProjectionMutation | null {
  let scene = source.scene;
  let focusedNodeId: bigint | null = null;
  switch (field) {
    case "revision":
      scene = Object.freeze({ ...scene, revision: incrementUint64(scene.revision) });
      break;
    case "generation":
      scene = Object.freeze({
        ...scene,
        sessionGeneration: incrementUint64(scene.sessionGeneration),
      });
      break;
    case "focusNode": {
      const focusable = source.interaction.targets.find(
        (target) => target.focusable && !target.disabled,
      );
      if (focusable === undefined) return null;
      focusedNodeId = focusable.nodeId;
      break;
    }
    default:
      return null;
  }
  const semanticResult = semanticArtifactsForScene(
    scene,
    focusedNodeId,
    source.syntheticNodeIds,
    source.overlayInvokers,
  );
  if (!semanticResult.ok) return null;
  const interaction = semanticResult.value.interaction;
  const artifacts = createInputInteractionArtifactSnapshot({
    accessibility: semanticResult.value.accessibility,
    bindings: interaction.bindings,
    commandTargets: interaction.commandTargets,
    focusOrder: interaction.focusOrder,
    focusScopes: interaction.focusScopes,
    hitRegions: interaction.hitRegions,
    lifecycleTargets: source.lifecycleTargets,
    parents: interaction.parents,
    sceneRevision: scene.revision,
    sessionGeneration: scene.sessionGeneration,
    targets: interaction.targets,
  });
  return Object.freeze({
    artifacts,
    focusedNodeId,
    source: Object.freeze({
      ...source,
      accessibility: semanticResult.value.accessibility,
      interaction,
      scene,
    }),
  });
}

export function semanticLeakSource(source: ComponentSemanticRender): ComponentSemanticRender {
  const scene = patchFirstSceneBinding(source.scene, "leaked-native-action");
  return Object.freeze({ ...source, scene });
}

export function nativeRootMutation(root: UIElement, field: string): UIElement {
  switch (field) {
    case "panelWidth":
    case "clipRect":
      return patchRootStyle(root, { width: { kind: "cells", value: 41 } });
    case "panelHeight":
      return patchRootStyle(root, { height: { kind: "cells", value: 7 } });
    case "styleId":
    case "frameHash":
      return patchFirstStyle(root, { foreground: "red" });
    case "ansiSpanCount":
      return appendUnsemanticText(root, "native additional ANSI span");
    case "unicodeWidth":
      return patchFirstKind(root, "text", { text: "界界界界界界界界界界界界界界界界" });
    case "geometryHash":
      return patchRootStyle(root, { width: { kind: "cells", value: 42 } });
    case "outputBytes":
    case "outputWitness":
      return appendUnsemanticText(root, "native output evidence");
    case "nativeSpanCount":
      return patchElement(root, {}, [
        ...root.children,
        createElement("text", { text: "native additional span" }),
      ]);
    default:
      return root;
  }
}

export function patchArtifactIdentity(
  artifacts: InputInteractionArtifactSnapshot,
  field: "sceneRevision" | "sessionGeneration",
): InputInteractionArtifactSnapshot {
  const revision =
    field === "sceneRevision" ? incrementUint64(artifacts.sceneRevision) : artifacts.sceneRevision;
  const sessionGeneration =
    field === "sessionGeneration"
      ? incrementUint64(artifacts.sessionGeneration)
      : artifacts.sessionGeneration;
  return createInputInteractionArtifactSnapshot({
    accessibility: Object.freeze({
      ...artifacts.accessibility,
      revision,
      sessionGeneration,
    }),
    bindings: artifacts.bindings,
    commandTargets: artifacts.commandTargets ?? [],
    focusOrder: artifacts.focusOrder,
    focusScopes: artifacts.focusScopes,
    hitRegions: artifacts.hitRegions,
    lifecycleTargets: artifacts.lifecycleTargets,
    parents: artifacts.parents,
    sceneRevision: revision,
    sessionGeneration,
    targets: artifacts.targets,
  });
}

export function removeRootTarget(
  artifacts: InputInteractionArtifactSnapshot,
): InputInteractionArtifactSnapshot {
  const rootNodeId = artifacts.targets[0]?.nodeId;
  if (rootNodeId === undefined) return artifacts;
  const root = rootNodeId.toString(10);
  return createInputInteractionArtifactSnapshot({
    accessibility: artifacts.accessibility,
    bindings: artifacts.bindings.filter((binding) => binding.targetId !== rootNodeId),
    commandTargets:
      artifacts.commandTargets?.filter((target) => target.nodeId !== rootNodeId) ?? [],
    focusOrder: artifacts.focusOrder.filter((nodeId) => nodeId !== rootNodeId),
    focusScopes: artifacts.focusScopes.map((scope) =>
      Object.freeze({
        ...scope,
        nodeIds: Object.freeze(scope.nodeIds.filter((nodeId) => nodeId.toString(10) !== root)),
      }),
    ),
    hitRegions: artifacts.hitRegions.filter((region) => region.targetId !== rootNodeId),
    lifecycleTargets: artifacts.lifecycleTargets?.filter((target) => target.nodeId !== rootNodeId),
    parents: artifacts.parents.filter((parent) => parent.childId !== rootNodeId),
    sceneRevision: artifacts.sceneRevision,
    sessionGeneration: artifacts.sessionGeneration,
    targets: artifacts.targets.filter((target) => target.nodeId !== rootNodeId),
  });
}

function patchFirstSceneBinding(scene: SceneSnapshot, actionId: string): SceneSnapshot {
  let changed = false;
  const nodes = scene.nodes.map((node) => {
    if (changed || node.bindings.length === 0) return node;
    const first = node.bindings[0];
    if (first === undefined) return node;
    changed = true;
    return Object.freeze({
      ...node,
      bindings: Object.freeze([Object.freeze({ ...first, actionId }), ...node.bindings.slice(1)]),
    });
  });
  return changed ? Object.freeze({ ...scene, nodes: Object.freeze(nodes) }) : scene;
}

function incrementUint64(value: string): string {
  return (BigInt(value) + 1n).toString(10);
}

function patchRootBinding(authored: UIElement): UIElement {
  const bindings = authored.props.bindings;
  if (!isUIPropArray(bindings) || bindings.length === 0) return authored;
  const first = bindings[0];
  if (!isPropertyRecord(first)) return authored;
  return patchRootProps(authored, {
    bindings: Object.freeze([
      Object.freeze({ ...first, actionId: "changed-action" }),
      ...bindings.slice(1),
    ]),
  });
}

function patchFirstKind(
  element: UIElement,
  kind: UIElement["kind"],
  props: Readonly<Record<string, UIElement["props"][string]>>,
): UIElement {
  let changed = false;
  const visit = (current: UIElement): UIElement => {
    if (!changed && current.kind === kind) {
      changed = true;
      return patchElement(current, props);
    }
    const children = current.children.map(visit);
    return children.some((child, index) => child !== current.children[index])
      ? patchElement(current, {}, children)
      : current;
  };
  return visit(element);
}

function patchFirstStyle(
  element: UIElement,
  paint: Readonly<Record<string, UIPropValue>>,
): UIElement {
  let changed = false;
  const visit = (current: UIElement): UIElement => {
    if (!changed && current.kind === "text") {
      changed = true;
      const source = isPropertyRecord(current.props.style) ? current.props.style : {};
      const currentPaint = isPropertyRecord(source.paint) ? source.paint : {};
      return patchElement(current, {
        style: Object.freeze({
          ...source,
          paint: Object.freeze({ ...currentPaint, ...paint }),
        }),
      });
    }
    const children = current.children.map(visit);
    return children.some((child, index) => child !== current.children[index])
      ? patchElement(current, {}, children)
      : current;
  };
  return visit(element);
}

function appendUnsemanticText(authored: UIElement, text: string): UIElement {
  return patchElement(authored, {}, [...authored.children, createElement("text", { text })]);
}

function appendSemanticText(authored: UIElement, text: string): UIElement {
  return patchElement(authored, {}, [
    ...authored.children,
    createElement("text", {
      text,
      semantics: { role: "heading", name: text },
    }),
  ]);
}

function appendPortal(authored: UIElement): UIElement {
  return patchElement(authored, {}, [
    ...authored.children,
    createElement("portal", { target: "main" }),
  ]);
}

function appendRootBinding(authored: UIElement): UIElement {
  const bindings = authored.props.bindings;
  if (!isUIPropArray(bindings)) return authored;
  return patchRootProps(authored, {
    bindings: Object.freeze([
      ...bindings,
      Object.freeze({
        actionId: "localization-extra-action",
        commandId: "localization-extra-command",
        title: "localization extra command",
      }),
    ]),
  });
}

function patchRootStyle(
  authored: UIElement,
  layoutOrPaint: Readonly<Record<string, UIElement["props"][string]>>,
): UIElement {
  const source = isPropertyRecord(authored.props.style) ? authored.props.style : {};
  const key =
    Object.hasOwn(layoutOrPaint, "width") || Object.hasOwn(layoutOrPaint, "height")
      ? "layout"
      : "paint";
  const nested = isPropertyRecord(source[key]) ? source[key] : {};
  return patchRootProps(authored, {
    style: Object.freeze({ ...source, [key]: Object.freeze({ ...nested, ...layoutOrPaint }) }),
  });
}

function patchRootProps(
  authored: UIElement,
  props: Readonly<Record<string, UIElement["props"][string]>>,
): UIElement {
  return patchElement(authored, props);
}

function patchElement(
  element: UIElement,
  props: Readonly<Record<string, UIElement["props"][string]>>,
  children: readonly UIElement[] = element.children,
): UIElement {
  return Object.freeze({
    ...element,
    children: Object.freeze([...children]),
    props: Object.freeze({ ...element.props, ...props }),
  });
}

function isPropertyRecord(
  value: UIPropValue | undefined,
): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isUIPropArray(value: UIPropValue | undefined): value is readonly UIPropValue[] {
  return Array.isArray(value);
}

export function stableSerialize(value: unknown): string {
  return stableSerializeValue(value, new WeakSet<object>());
}

function stableSerializeValue(value: unknown, active: WeakSet<object>): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "bigint":
      return `bigint:${JSON.stringify(value.toString(10))}`;
    case "boolean":
    case "number":
    case "string":
      return JSON.stringify(value);
    case "undefined":
      return "undefined";
    case "function":
    case "symbol":
      return `[${typeof value}]`;
    case "object":
      break;
  }
  if (active.has(value)) return "[Circular]";
  active.add(value);
  let result: string;
  if (value instanceof Uint8Array) {
    result = `[${Array.from(value, (byte) => String(byte)).join(",")}]`;
  } else if (Array.isArray(value)) {
    result = `[${value.map((item) => stableSerializeValue(item, active)).join(",")}]`;
  } else {
    const record = recordEntries(value);
    const keys = Object.keys(record).toSorted();
    result = `{${keys
      .map((key) => `${JSON.stringify(key)}:${stableSerializeValue(record[key], active)}`)
      .join(",")}}`;
  }
  active.delete(value);
  return result;
}

function recordEntries(value: object): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.keys(value).flatMap((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return descriptor !== undefined && "value" in descriptor ? [[key, descriptor.value]] : [];
    }),
  );
}

export const FIELD_NAMES: Readonly<Record<LocalizationLayer, readonly string[]>> = Object.freeze({
  semantic: Object.freeze([
    "revision",
    "focusNode",
    "actionId",
    "selection",
    "sceneNodeCount",
    "bindingCount",
    "generation",
    "portalCount",
    "accessibleText",
    "semanticNodeCount",
  ]),
  "native-applied": Object.freeze([
    "viewportColumns",
    "viewportRows",
    "panelWidth",
    "panelHeight",
    "spanOwner",
    "clipRect",
    "styleId",
    "hitOwner",
    "ansiSpanCount",
    "unicodeWidth",
    "transactionId",
    "frameHash",
    "geometryHash",
    "outputBytes",
    "appliedRevision",
    "appliedGeneration",
    "rootEpoch",
    "nativeSpanCount",
    "nativeCellCount",
    "outputWitness",
  ]),
});

const FIELD_EVIDENCE_STATUS: Readonly<
  Record<LocalizationLayer, Readonly<Record<string, LocalizationEvidenceStatus>>>
> = Object.freeze({
  semantic: Object.freeze({
    revision: "observed",
    focusNode: "observed",
    actionId: "observed",
    selection: "observed",
    sceneNodeCount: "observed",
    bindingCount: "observed",
    generation: "observed",
    portalCount: "observed",
    accessibleText: "observed",
    semanticNodeCount: "observed",
  }),
  "native-applied": Object.freeze({
    viewportColumns: "observed",
    viewportRows: "observed",
    panelWidth: "observed",
    panelHeight: "observed",
    spanOwner: "observed",
    clipRect: "observed",
    styleId: "observed",
    hitOwner: "observed",
    ansiSpanCount: "observed",
    unicodeWidth: "observed",
    transactionId: "observed",
    frameHash: "observed",
    geometryHash: "observed",
    outputBytes: "observed",
    appliedRevision: "observed",
    appliedGeneration: "observed",
    rootEpoch: "observed",
    nativeSpanCount: "observed",
    nativeCellCount: "observed",
    outputWitness: "observed",
  }),
});

export function parseCases(
  input: unknown,
):
  | { readonly ok: true; readonly cases: readonly LocalizationCase[] }
  | { readonly ok: false; readonly errors: readonly string[] } {
  if (!Array.isArray(input)) return { ok: false, errors: ["fixture is not an array"] };
  const errors: string[] = [];
  const ids = new Set<string>();
  const cases: LocalizationCase[] = [];
  input.forEach((value, index) => {
    if (!isRecord(value)) {
      errors.push(`case ${index} is not an object`);
      return;
    }
    const id = readString(value.id);
    const layer = readLayer(value.layer);
    const field = readString(value.field);
    const defect = readString(value.defect);
    const claim = readString(value.claim);
    const declaredStatus = readEvidenceStatus(value.evidenceStatus);
    if (id === null || layer === null || field === null || defect === null || claim === null) {
      errors.push(`case ${index} has an invalid field`);
      return;
    }
    if (value.evidenceStatus !== undefined && declaredStatus === null) {
      errors.push(`case ${index} has an invalid evidenceStatus`);
      return;
    }
    if (ids.has(id)) errors.push(`duplicate case id ${id}`);
    ids.add(id);
    if (!FIELD_NAMES[layer].includes(field)) {
      errors.push(`case ${index} targets unavailable ${layer} field ${field}`);
    }
    const inferredStatus = evidenceStatusFor(layer, field);
    if (declaredStatus !== null && declaredStatus !== inferredStatus) {
      errors.push(`case ${index} evidenceStatus does not match ${layer}.${field}`);
      return;
    }
    const evidenceStatus = declaredStatus ?? inferredStatus;
    cases.push(Object.freeze({ id, layer, field, defect, claim, evidenceStatus }));
  });
  if (cases.length !== 30) errors.push(`expected 30 cases, received ${cases.length}`);
  for (const layer of LOCALIZATION_LAYERS) {
    const expected = layer === "semantic" ? 10 : 20;
    if (countLayer(cases, layer) !== expected) {
      errors.push(`expected ${expected} ${layer} cases`);
    }
  }
  return errors.length === 0
    ? { ok: true, cases: Object.freeze(cases) }
    : { ok: false, errors: Object.freeze(errors) };
}

export function countLayer(cases: readonly LocalizationCase[], layer: LocalizationLayer): number {
  return cases.filter((candidate) => candidate.layer === layer).length;
}

export function evidenceStatusFor(
  layer: LocalizationLayer,
  field: string,
): LocalizationEvidenceStatus {
  return FIELD_EVIDENCE_STATUS[layer][field] ?? "unavailable";
}

export function stageForCase(candidate: LocalizationCase): LocalizationStage {
  return candidate.layer;
}

export function layerForStage(stage: LocalizationStage): LocalizationLayer {
  return stage;
}

export function stageOrder(stage: LocalizationStage): number {
  return stage === "semantic" ? 0 : 1;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function readLayer(value: unknown): LocalizationLayer | null {
  if (value === "semantic" || value === "native-applied") return value;
  return null;
}

function readEvidenceStatus(value: unknown): LocalizationEvidenceStatus | null {
  if (value === "observed" || value === "unavailable") return value;
  if (value === undefined) return null;
  return null;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
