import {
  type SceneRenderInteraction,
  type StyleStateSnapshot,
  type StyleEnvironment,
  type StyleLayoutApproximationEvidence,
  type StyleTheme,
  type UnicodeProfileId,
} from "@sytui/core";
import {
  createInputInteractionArtifactSnapshot,
  loadNativeTextWrap,
  type InputInteractionArtifactSnapshot,
  type InputInteractionArtifactSource,
  type NativeLayoutProbe,
  type NativeLayoutProbeStyle,
} from "@sytui/host-node";
import {
  semanticArtifactsForScene,
  copyElementLifecycleMetadata,
  type InputSelection,
  type UIElement,
  type UIPropValue,
} from "@sytui/jsx";
import {
  copyDefaultTextSelection,
  projectSemanticWithNativeAdmission,
  resolveViewportTreeWithNativeAdmission,
  copyOverlayInvokerMetadata,
  type NativeSurfaceAdmission,
} from "@sytui/jsx/_internal/semantic-projection";
import type { AccessibilitySnapshot, ContractResult, SceneSnapshot } from "@sytui/spec";

import type { ComponentTestViewport } from "./component-renderer-types.ts";

export interface ComponentRenderRequest {
  readonly element: UIElement;
  readonly baseRevision: bigint | null;
  readonly focusedNodeId: bigint | null | undefined;
  readonly inputSelection: InputSelection | null | undefined;
  readonly revision: bigint;
  readonly sessionGeneration: bigint;
  readonly styleEnvironment: StyleEnvironment | undefined;
  readonly styleState: StyleStateSnapshot | undefined;
  readonly theme: StyleTheme | undefined;
  readonly themeProfileHash: string | undefined;
  readonly unicodeProfile: UnicodeProfileId | undefined;
  readonly viewport: ComponentTestViewport;
  readonly nativeAdmission?: NativeSurfaceAdmission;
}

export interface ComponentSemanticRender {
  readonly element: UIElement;
  /** The viewport/state-resolved tree admitted to the native reconciler. */
  readonly nativeRoot: UIElement;
  readonly scene: SceneSnapshot;
  readonly accessibility: AccessibilitySnapshot;
  readonly interaction: SceneRenderInteraction;
  readonly inputSelections: ReadonlyMap<string, InputSelection>;
  /** Opaque element lifecycle hooks carried beside semantic output. */
  readonly lifecycleTargets: InputInteractionArtifactSnapshot["lifecycleTargets"];
  /** Maps semantic node IDs to the retained host identities that own them. */
  readonly targetIdentities: ReadonlyMap<string, string>;
  /** Synthetic scene surface roots are not public interaction targets. */
  readonly syntheticNodeIds: ReadonlySet<string>;
  readonly overlayInvokers: NonNullable<Parameters<typeof semanticArtifactsForScene>[3]>;
  readonly unicodeProfile: UnicodeProfileId | undefined;
  readonly themeProfileHash: string | undefined;
  readonly theme: StyleTheme | undefined;
  readonly styleEnvironment: StyleEnvironment | undefined;
  readonly styleLayoutApproximations: ReadonlyMap<
    string,
    readonly StyleLayoutApproximationEvidence[]
  >;
}

export interface PreparedComponentRender {
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly semantic: ComponentSemanticRender;
}

export function canonicalInputNodeIdsFor(
  element: UIElement,
  options: Parameters<typeof projectSemanticWithNativeAdmission>[1],
  nativeAdmission?: NativeSurfaceAdmission,
): ReadonlyMap<UIElement, string> {
  if (options.focusedNodeId === undefined || options.focusedNodeId === null) return new Map();
  const projected = projectSemanticWithNativeAdmission(element, options, nativeAdmission);
  return projected.ok ? projected.value.inputNodeIds : new Map();
}

/** Lower component semantics before native reconciliation and frame admission. */
export function prepareComponentRender(
  request: ComponentRenderRequest,
): ContractResult<PreparedComponentRender> {
  const element = resolveElementTree(request.element, request.viewport, request.nativeAdmission);
  const projected = projectSemanticWithNativeAdmission(
    element,
    {
      baseRevision: request.baseRevision,
      focusedNodeId: request.focusedNodeId,
      revision: request.revision,
      sessionGeneration: request.sessionGeneration,
      styleEnvironment: request.styleEnvironment,
      styleState: request.styleState,
      theme: request.theme,
      viewport: request.viewport,
    },
    request.nativeAdmission,
  );
  if (!projected.ok) return projected;
  const artifacts = semanticArtifactsForScene(
    projected.value.scene,
    request.focusedNodeId,
    projected.value.syntheticNodeIds,
    projected.value.overlayInvokers,
    projected.value.pointerFocusOptOuts,
  );
  if (!artifacts.ok) return artifacts;
  const accessibility = artifacts.value.accessibility;
  const interaction = artifacts.value.interaction;
  const inputSelections = new Map<string, InputSelection>(projected.value.inputSelections);
  const focusedNodeId = request.focusedNodeId;
  if (
    request.inputSelection !== undefined &&
    focusedNodeId !== undefined &&
    focusedNodeId !== null
  ) {
    if (request.inputSelection === null) inputSelections.delete(focusedNodeId.toString(10));
    else inputSelections.set(focusedNodeId.toString(10), request.inputSelection);
  }
  const semantic: ComponentSemanticRender = Object.freeze({
    accessibility,
    element,
    nativeRoot: projected.value.nativeRoot,
    inputSelections,
    lifecycleTargets: Object.freeze(
      [...projected.value.lifecycleMetadata].map(([nodeId, metadata]) =>
        Object.freeze({ nodeId: BigInt(nodeId), metadata }),
      ),
    ),
    interaction,
    scene: projected.value.scene,
    overlayInvokers: projected.value.overlayInvokers,
    styleEnvironment: request.styleEnvironment,
    styleLayoutApproximations: projected.value.styleLayoutApproximations,
    syntheticNodeIds: projected.value.syntheticNodeIds,
    targetIdentities: projected.value.targetIdentities,
    theme: request.theme,
    themeProfileHash: request.themeProfileHash,
    unicodeProfile: request.unicodeProfile,
  });
  const source: InputInteractionArtifactSource = Object.freeze({
    accessibility,
    bindings: interaction.bindings,
    commandTargets: interaction.commandTargets,
    focusOrder: interaction.focusOrder,
    focusScopes: interaction.focusScopes,
    hitRegions: Object.freeze([]),
    lifecycleTargets: semantic.lifecycleTargets,
    parents: interaction.parents,
    sceneRevision: projected.value.scene.revision,
    sessionGeneration: projected.value.scene.sessionGeneration,
    targets: interaction.targets,
  });
  return {
    ok: true,
    value: Object.freeze({
      artifacts: createInputInteractionArtifactSnapshot(source),
      semantic,
    }),
  };
}

/** Native layout the renderer asks for the placed width of each viewport factory's element. */
export interface ComponentLayoutProbe {
  readonly probe: NativeLayoutProbe;
  readonly style: NativeLayoutProbeStyle;
}

type MeasureLayout = NonNullable<Parameters<typeof resolveViewportTreeWithNativeAdmission>[4]>;

interface ProbeMeasure {
  viewport: ComponentTestViewport;
  style: NativeLayoutProbeStyle;
  readonly measure: MeasureLayout;
}

/**
 * One measure function per probe: `settleViewportTree` keeps its settled-width seeds by the
 * function's identity, so a fresh closure per commit would discard them. Each commit refreshes
 * the viewport and style the function reads, and commits never overlap.
 */
const probeMeasures = new WeakMap<NativeLayoutProbe, ProbeMeasure>();

function stableMeasure(
  layout: ComponentLayoutProbe,
  viewport: ComponentTestViewport,
): MeasureLayout {
  let entry = probeMeasures.get(layout.probe);
  if (entry === undefined) {
    const created: ProbeMeasure = {
      viewport,
      style: layout.style,
      measure: (tree, targets, role) =>
        layout.probe.measure(tree, targets, created.viewport, created.style, role),
    };
    entry = created;
    probeMeasures.set(layout.probe, entry);
  }
  entry.viewport = viewport;
  entry.style = layout.style;
  return entry.measure;
}

/**
 * Resolve every viewport element in `element` for `viewport`, as a frame would. With a `layout`
 * probe, each factory resolves at the width Rust layout placed it, not the frame width.
 */
export function resolveElementTree(
  element: UIElement,
  viewport: ComponentTestViewport,
  nativeAdmission: NativeSurfaceAdmission | undefined,
  layout?: ComponentLayoutProbe,
): UIElement {
  const resolved = resolveViewportTreeWithNativeAdmission(
    element,
    viewport,
    nativeAdmission,
    loadNativeTextWrap(),
    layout === undefined ? undefined : stableMeasure(layout, viewport),
  );
  return withResponsiveProps(resolved, viewport.columns);
}

function withResponsiveProps(source: UIElement, columns: number): UIElement {
  const props = resolvedProps(source, columns);
  const children = source.children.map((child) => withResponsiveProps(child, columns));
  if (
    props === source.props &&
    children.every((child, index) => child === source.children[index])
  ) {
    return source;
  }
  const projected = Object.freeze({ ...source, children: Object.freeze(children), props });
  copyDefaultTextSelection(source, projected);
  copyOverlayInvokerMetadata(source, projected);
  return copyElementLifecycleMetadata(source, projected);
}

function resolvedProps(element: UIElement, columns: number): UIElement["props"] {
  const responsive = recordValue(element.props.responsive);
  if (responsive === null) return element.props;
  const narrow = columns < 40;
  const candidates: readonly (readonly [string, string])[] = [
    ["label", narrow ? "narrowLabel" : "wideLabel"],
    ["text", narrow ? "narrowText" : "wideText"],
    ["value", narrow ? "narrowValue" : "wideValue"],
  ];
  let next: { [key: string]: UIPropValue } | null = null;
  for (const [name, responsiveName] of candidates) {
    const value = responsive[responsiveName];
    if (typeof value !== "string" || element.props[name] === value) continue;
    next ??= { ...element.props };
    next[name] = value;
  }
  return next === null ? element.props : Object.freeze(next);
}

function recordValue(value: UIPropValue | undefined): Readonly<Record<string, UIPropValue>> | null {
  return value !== undefined && isRecord(value) ? value : null;
}

function isRecord(value: UIPropValue): value is Readonly<Record<string, UIPropValue>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
