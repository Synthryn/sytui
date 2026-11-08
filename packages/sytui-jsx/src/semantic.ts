import { resolveTextSelection } from "./text-selection-intent.ts";
import {
  contractSuccess,
  semanticRoleSemantics,
  SYTUI_CORE_CONTRACT_ID,
  SYTUI_CORE_REVISION,
  SEMANTIC_ROLE_VALUES,
  validateContractValue,
  type ActionBinding,
  type ContractResult,
  type PrimitiveProps,
  type SceneNode,
  type SceneSnapshot,
  type SceneSurface,
  type SemanticInput,
  type SurfaceRoot,
} from "@sytui/spec";
import {
  DEFAULT_THEME,
  createStyleCompiler,
  type StyleCompiler,
  type StyleEnvironment,
  type StyleLayoutApproximationEvidence,
  type StyleState,
  type StyleStateSnapshot,
  type StyleTheme,
  type CompiledDeclaredStyle,
} from "@sytui/core";

import type { InputSelection } from "./input-selection.ts";
import type { UtilityDiagnostic } from "./types-style.ts";

import { resolveElementActions } from "./element-actions.ts";
import { resolveViewportElement } from "./elements.ts";
import { primitiveKind } from "./semantic-primitive-kind.ts";
import {
  compileUIStyleCompilation,
  type UIElement,
  type UIPropValue,
  type RenderContext,
} from "./types.ts";
import { createRenderContext, nativeAdmissionFor } from "./native-admission.ts";
import type { TextWrapProvider } from "./text-wrap.ts";
import {
  createNativeBackgroundIntentResolver,
  type NativeBackgroundIntent,
  type NativeBackgroundIntentResolver,
} from "./semantic-native-style.ts";
import {
  nativeElementForDraft,
  nativeElementForHostIdentity,
  sceneStyleFor,
} from "./semantic-native.ts";
import { inputNodeIdsFor, inputSelectionFor } from "./semantic-inputs.ts";
import {
  createSceneIdentityLedger,
  identifierValue,
  nodeScope,
  type SceneIdentityLedger,
  UINT64_MAX,
} from "./semantic-identifiers.ts";
import {
  arrayValue,
  booleanValue,
  nonNegativeInteger,
  pointerFocusOptedOut,
  recordValue,
  layerValue,
  triState,
  liveValue,
  stringValue,
} from "./semantic-values.ts";
import { describeCause, SemanticInputError, semanticFailure } from "./semantic-errors.ts";
import { pointerRoutesValue } from "./semantic-pointer-routes.ts";
import { actionIdForKey } from "./action-key.ts";
import { boundedUIKey, pathScopedAnchorId } from "./semantic-anchor.ts";
import { childIdentityFor } from "./child-identity.ts";
import { motionClassNameFor, semanticStyleInputs } from "./semantic-motion.ts";
import {
  elementLifecycleMetadataFor,
  type UIElementLifecycleMetadata,
} from "./element-lifecycle.ts";
import {
  pruneDanglingGeneratedInvokerRelationships,
  semanticOverlayInvokerFor,
  type SemanticOverlayInvoker,
} from "./overlay-invoker-metadata.ts";

const MAX_DIMENSION = 32_768;
const MAX_NODES = 65_536;
const MAX_BINDINGS = 4_096;
const MAX_TEXT = 1_000_000;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;

export interface SemanticProjectionOptions {
  readonly sessionGeneration: bigint;
  readonly revision: bigint;
  readonly baseRevision: bigint | null;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  /** Committed focus used to lower stateful style predicates in one projection. */
  readonly focusedNodeId?: bigint | null;
  /** Optional theme and environment used while lowering JSX style authoring. */
  readonly theme?: StyleTheme;
  readonly styleEnvironment?: StyleEnvironment;
  /** Stateful recipe predicates derived from the committed interaction artifacts. */
  readonly styleState?: StyleStateSnapshot;
  /** Rust wrap provider handed to viewport elements resolved during this projection. */
  readonly textWrap?: TextWrapProvider;
  readonly strictUtilities?: boolean;
  readonly onUtilityWarning?: (
    diagnostic: UtilityDiagnostic & {
      readonly element: string;
      readonly elementId: string;
      readonly elementKey: string | null;
      readonly className: string | null;
    },
  ) => void;
}

type StyleLayoutEvidenceMap = ReadonlyMap<string, readonly StyleLayoutApproximationEvidence[]>;

export interface SemanticProjection {
  readonly scene: SceneSnapshot;
  readonly inputSelections: ReadonlyMap<string, InputSelection>;
  readonly inputNodeIds: ReadonlyMap<UIElement, string>;
  /** Resolved element to its retained host identity, for reading native layout back onto elements. */
  readonly hostIdentities: ReadonlyMap<UIElement, string>;
  /** Native reconciliation consumes the same viewport/state-resolved tree. */
  readonly nativeRoot: UIElement;
  /** Scene node ID to deterministic retained host identity. */
  readonly targetIdentities: ReadonlyMap<string, string>;
  /** Scene node ID to opaque host-only lifecycle metadata. */
  readonly lifecycleMetadata: ReadonlyMap<string, UIElementLifecycleMetadata>;
  /** Synthetic surface roots have no retained host identity by design. */
  readonly syntheticNodeIds: ReadonlySet<string>;
  /** Node IDs with explicit non-cell layout approximation evidence. */
  readonly styleLayoutApproximations: StyleLayoutEvidenceMap;
  /** Logical scene IDs retained beside, not inside, the serializable scene. */
  readonly overlayInvokers: ReadonlyMap<string, SemanticOverlayInvoker>;
  /** Focusable nodes whose style opts out of pointer focus (host policy, not scene data). */
  readonly pointerFocusOptOuts: ReadonlySet<string>;
}

interface NodeDraft {
  readonly primaryTextScope?: boolean;
  readonly element: UIElement;
  readonly id: string;
  readonly hostIdentity: string;
  nativeElement: UIElement;
  node: SceneNode;
}

interface ProjectionState {
  readonly options: SemanticProjectionOptions;
  readonly renderContext: RenderContext;
  readonly styleCompiler: StyleCompiler;
  readonly resolveNativeBackgroundIntent: NativeBackgroundIntentResolver;
  readonly utilityAliases: Readonly<Record<string, string>>;
  readonly drafts: NodeDraft[];
  readonly draftsByHostIdentity: Map<string, NodeDraft>;
  readonly identity: SceneIdentityLedger;
  readonly activeSourceElements: Set<UIElement>;
  readonly activeElements: Set<UIElement>;
  readonly usedActionIds: Set<string>;
  readonly inputSelections: Map<string, InputSelection>;
  readonly focusedSubtrees: Map<string, boolean>;
  readonly focusedNodeId: string | null;
  readonly styleState: StyleStateSnapshot | undefined;
  readonly targetIdentities: Map<string, string>;
  readonly lifecycleMetadata: Map<string, UIElementLifecycleMetadata>;
  readonly syntheticNodeIds: Set<string>;
  readonly styleLayoutApproximations: Map<string, readonly StyleLayoutApproximationEvidence[]>;
  readonly overlayInvokers: Map<string, SemanticOverlayInvoker>;
  readonly pointerFocusOptOuts: Set<string>;
}

type ResolvedPaint = NonNullable<ReturnType<typeof compileUIStyleCompilation>>["ir"]["paint"];
type DeclaredStyleResolution = readonly [
  CompiledDeclaredStyle,
  ResolvedPaint | undefined,
  readonly StyleLayoutApproximationEvidence[],
  StyleState,
  NativeBackgroundIntent | undefined,
];

const DEFAULT_STYLE: CompiledDeclaredStyle = Object.freeze({
  layout: Object.freeze({
    direction: "column",
    width: Object.freeze({ kind: "auto" }),
    height: Object.freeze({ kind: "auto" }),
    ...Object.freeze({ gap: 0, padding: 0 }),
    justify: "start",
    align: "stretch",
    textAlign: "start",
    ...Object.freeze({ paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0 }),
    overflow: "visible",
    ...Object.freeze({ overflowX: "visible", overflowY: "visible", scrollbarWidth: 0 }),
    ...Object.freeze({ minWidth: null, minHeight: null }),
    ...Object.freeze({ flexGrow: null, flexShrink: null, flexBasis: null }),
  }),
  paint: Object.freeze({
    foreground: "default",
    background: "default",
    emphasis: Object.freeze([]),
  }),
  interaction: Object.freeze({ disabled: false, focusable: false, pointerEvents: "auto" }),
});

// Compilations are pure functions of the compile input, and StyleCompiler keys
// every entry by the full effective theme, so a compiler can serve every
// lowering that uses the same theme object. Themes are keyed by identity: a new
// or replaced theme gets a fresh compiler, and a mutated unfrozen theme misses
// by content instead of returning a stale compilation.
let defaultStyleCompiler: StyleCompiler | undefined;
const themedStyleCompilers = new WeakMap<StyleTheme, StyleCompiler>();

function styleCompilerFor(theme: StyleTheme | undefined): StyleCompiler {
  if (theme === undefined) return (defaultStyleCompiler ??= createStyleCompiler());
  let compiler = themedStyleCompilers.get(theme);
  if (compiler === undefined) {
    compiler = createStyleCompiler({ theme });
    themedStyleCompilers.set(theme, compiler);
  }
  return compiler;
}

/** Projects a framework-neutral UIElement tree into the public scene contract. */
export function lowerSemanticTree(
  element: UIElement,
  options: SemanticProjectionOptions,
): ContractResult<SceneSnapshot> {
  const projected = lowerSemanticTreeWithMetadata(element, options);
  if (!projected.ok) return projected;
  return contractSuccess(projected.value.scene);
}

/** Projects once while retaining renderer-only input metadata keyed by node ID. */
export function lowerSemanticTreeWithMetadata(
  element: UIElement,
  options: SemanticProjectionOptions,
): ContractResult<SemanticProjection> {
  try {
    validateOptions(options);
    const state: ProjectionState = {
      options,
      renderContext: createRenderContext(
        options.viewport,
        nativeAdmissionFor(options),
        options.textWrap,
      ),
      styleCompiler: styleCompilerFor(options.theme),
      resolveNativeBackgroundIntent: createNativeBackgroundIntentResolver(),
      utilityAliases: Object.freeze({
        ...(options.theme?.utilityAliases ?? DEFAULT_THEME.utilityAliases),
      }),
      drafts: [],
      draftsByHostIdentity: new Map<string, NodeDraft>(),
      identity: createSceneIdentityLedger(),
      activeSourceElements: new Set<UIElement>(),
      activeElements: new Set<UIElement>(),
      usedActionIds: new Set<string>(),
      inputSelections: new Map(),
      focusedSubtrees: new Map<string, boolean>(),
      focusedNodeId: focusedNodeKey(options.focusedNodeId),
      styleState: options.styleState,
      targetIdentities: new Map<string, string>(),
      lifecycleMetadata: new Map<string, UIElementLifecycleMetadata>(),
      syntheticNodeIds: new Set<string>(),
      styleLayoutApproximations: new Map(),
      overlayInvokers: new Map(),
      pointerFocusOptOuts: new Set<string>(),
    };
    const rootElement = resolveViewportElement(element, state.renderContext);
    const rootId = walkElement(rootElement, "0", state);
    let mainRootId = rootId;
    if (rootElement.kind === "portal") {
      state.identity.registerPortal(stringValue(rootElement.props.target) ?? "main", rootId);
      mainRootId = addSyntheticRoot(state, "main");
    }
    const surfaces: SceneSurface[] = [
      Object.freeze({
        id: "1",
        kind: "fullscreen",
        columns: options.viewport.columns,
        rows: options.viewport.rows,
        ownership: "entire-viewport",
      }),
    ];
    const roots: SurfaceRoot[] = [Object.freeze({ surfaceId: "1", nodeId: mainRootId })];
    for (const [target, portalIds] of state.identity.portalGroups) {
      const surfaceId = state.identity.portalSurfaceId(target);
      const wrapper = addPortalRoot(state, target, surfaceId, portalIds);
      surfaces.push(
        Object.freeze({
          id: surfaceId,
          kind: "fixed",
          columns: options.viewport.columns,
          rows: options.viewport.rows,
          ownership: "owned-region",
        }),
      );
      roots.push(Object.freeze({ surfaceId, nodeId: wrapper }));
    }
    if (state.drafts.length > MAX_NODES) {
      return semanticFailure("at most 65536 scene nodes", String(state.drafts.length));
    }
    pruneDanglingGeneratedInvokerRelationships(
      state.overlayInvokers,
      state.targetIdentities,
      state.draftsByHostIdentity,
    );
    const scene: SceneSnapshot = Object.freeze({
      spec: Object.freeze({
        contractId: SYTUI_CORE_CONTRACT_ID,
        revision: SYTUI_CORE_REVISION,
      }),
      sessionGeneration: String(options.sessionGeneration),
      baseRevision: options.baseRevision === null ? null : String(options.baseRevision),
      revision: String(options.revision),
      surfaces: Object.freeze(surfaces),
      roots: Object.freeze(roots),
      nodes: Object.freeze(state.drafts.map((draft) => draft.node)),
    });
    const validated = validateContractValue("SceneSnapshot", scene);
    if (!validated.ok) return validated;
    return contractSuccess(
      Object.freeze({
        inputSelections: state.inputSelections,
        inputNodeIds: inputNodeIdsFor(state.drafts),
        hostIdentities: new Map(state.drafts.map((draft) => [draft.element, draft.hostIdentity])),
        nativeRoot: nativeElementForHostIdentity("root", state.draftsByHostIdentity),
        scene,
        styleLayoutApproximations: state.styleLayoutApproximations,
        overlayInvokers: state.overlayInvokers,
        pointerFocusOptOuts: state.pointerFocusOptOuts,
        syntheticNodeIds: state.syntheticNodeIds,
        targetIdentities: state.targetIdentities,
        lifecycleMetadata: state.lifecycleMetadata,
      }),
    );
  } catch (cause: unknown) {
    return semanticFailure("a bounded terminal primitive tree", describeCause(cause));
  }
}

function validateOptions(options: SemanticProjectionOptions): void {
  if (
    options.sessionGeneration < 0n ||
    options.sessionGeneration > UINT64_MAX ||
    options.revision < 1n ||
    options.revision > UINT64_MAX ||
    (options.baseRevision !== null &&
      (options.baseRevision < 0n || options.baseRevision > UINT64_MAX))
  ) {
    throw new SemanticInputError("scene revisions must be unsigned 64-bit values");
  }
  validateDimension(options.viewport.columns, "viewport columns");
  validateDimension(options.viewport.rows, "viewport rows");
}

function validateDimension(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_DIMENSION) {
    throw new SemanticInputError(`${label} is outside the supported cell range`);
  }
}

function walkElement(
  sourceElement: UIElement,
  path: string,
  state: ProjectionState,
  parentScope = "root",
  parentHostIdentity: string | null = null,
  childIndex = 0,
): string {
  if (state.activeSourceElements.has(sourceElement)) {
    throw new SemanticInputError("semantic element tree contains a cycle");
  }
  state.activeSourceElements.add(sourceElement);
  try {
    return walkResolvedViewportElement(
      sourceElement,
      path,
      state,
      parentScope,
      parentHostIdentity,
      childIndex,
    );
  } finally {
    state.activeSourceElements.delete(sourceElement);
  }
}

function walkResolvedViewportElement(
  sourceElement: UIElement,
  path: string,
  state: ProjectionState,
  parentScope = "root",
  parentHostIdentity: string | null = null,
  childIndex = 0,
): string {
  const element = resolveViewportElement(sourceElement, state.renderContext);
  if (state.activeElements.has(element)) {
    throw new SemanticInputError("semantic element tree contains a cycle");
  }
  state.activeElements.add(element);
  try {
    return walkResolvedElement(element, path, state, parentScope, parentHostIdentity, childIndex);
  } finally {
    state.activeElements.delete(element);
  }
}

function walkResolvedElement(
  element: UIElement,
  path: string,
  state: ProjectionState,
  parentScope = "root",
  parentHostIdentity: string | null = null,
  childIndex = 0,
): string {
  if (element.kind === "text" && element.children.length > 0) {
    throw new SemanticInputError("text elements cannot contain children");
  }
  const id = state.identity.nodeIdFor(element, path, parentScope);
  const invoker = semanticOverlayInvokerFor(element);
  if (invoker !== undefined) state.overlayInvokers.set(id, invoker);
  const hostIdentity =
    parentHostIdentity === null
      ? "root"
      : childIdentityFor(parentHostIdentity, element, childIndex);
  const { props, bindings, primaryTextScope } = resolveTextSelection(
    element,
    primitiveProps(element, state.options.viewport.columns),
    actionBindings(element, id, state),
    state.draftsByHostIdentity.get(parentHostIdentity ?? "")?.primaryTextScope ?? false,
  );
  const anchorId = overlayAnchorId(element, state, parentHostIdentity);
  const focused = state.focusedNodeId === id;
  const draft: NodeDraft = {
    primaryTextScope,
    element,
    id,
    hostIdentity,
    nativeElement: element,
    node: Object.freeze({
      id,
      kind: primitiveKind(element),
      children: Object.freeze([]),
      props,
      style: sceneStyleFor(DEFAULT_STYLE),
      semantics: semanticInput(element),
      bindings,
      ...(anchorId === undefined ? {} : { anchorId }),
      portalTarget:
        element.kind === "portal"
          ? state.identity.portalSurfaceId(stringValue(element.props.target) ?? "main")
          : null,
    }),
  };
  state.drafts.push(draft);
  state.draftsByHostIdentity.set(hostIdentity, draft);
  state.targetIdentities.set(id, hostIdentity);
  const lifecycle = elementLifecycleMetadataFor(element);
  if (lifecycle !== undefined) state.lifecycleMetadata.set(id, lifecycle);
  if (props.kind === "input") {
    const selection = inputSelectionFor(element.props, props.value);
    if (selection !== null) state.inputSelections.set(id, selection);
  }
  const children: string[] = [];
  for (let index = 0; index < element.children.length; index += 1) {
    const child = element.children[index];
    if (child === undefined) continue;
    const childId = walkElement(
      child,
      `${path}.${index}`,
      state,
      nodeScope(element, id, path, parentScope),
      hostIdentity,
      index,
    );
    const childDraft = state.drafts.find((candidate) => candidate.id === childId);
    if (childDraft?.element.kind === "portal") {
      state.identity.registerPortal(
        stringValue(childDraft.element.props.target) ?? "main",
        childId,
      );
    } else {
      children.push(childId);
    }
  }
  const focusWithin =
    focused || children.some((childId) => state.focusedSubtrees.get(childId) === true);
  state.focusedSubtrees.set(id, focusWithin);
  const resolvedStyle = declaredStyle(
    element.props.style,
    element.props.className,
    id,
    state,
    focused,
    focusWithin,
    element,
  );
  if (pointerFocusOptedOut(element.props.style)) state.pointerFocusOptOuts.add(id);
  const disabled = resolvedStyle[3].disabled || resolvedStyle[0].interaction.disabled;
  const resolvedBindings = resolveElementActions(element, draft.node.bindings, disabled);
  draft.node = Object.freeze({
    ...draft.node,
    children: Object.freeze(children),
    style: sceneStyleFor(resolvedStyle[0]),
    bindings: resolvedBindings ?? draft.node.bindings,
  });
  if (resolvedStyle[2].length === 0) state.styleLayoutApproximations.delete(id);
  else state.styleLayoutApproximations.set(id, resolvedStyle[2]);
  draft.nativeElement = nativeElementForDraft(
    element,
    props,
    resolvedStyle[0],
    state.draftsByHostIdentity,
    hostIdentity,
    state.options.focusedNodeId === undefined ? undefined : focused,
    resolvedStyle[1],
    motionClassNameFor(element, resolvedStyle[3], state.utilityAliases),
    resolvedStyle[4],
    resolvedBindings,
  );
  return id;
}

function addSyntheticRoot(state: ProjectionState, seed: string): string {
  const id = state.identity.syntheticRootId(seed);
  state.syntheticNodeIds.add(id);
  state.drafts.unshift({
    element: emptyElement("view"),
    id,
    hostIdentity: "",
    nativeElement: emptyElement("view"),
    node: Object.freeze({
      id,
      kind: "View",
      children: Object.freeze([]),
      props: Object.freeze({ kind: "view", label: null }),
      style: sceneStyleFor(DEFAULT_STYLE),
      semantics: null,
      bindings: Object.freeze([]),
      portalTarget: null,
    }),
  });
  return id;
}

function addPortalRoot(
  state: ProjectionState,
  target: string,
  surfaceId: string,
  portalIds: readonly string[],
): string {
  const id = state.identity.portalRootId(target, surfaceId);
  state.syntheticNodeIds.add(id);
  state.drafts.push({
    element: emptyElement("view"),
    id,
    hostIdentity: "",
    nativeElement: emptyElement("view"),
    node: Object.freeze({
      id,
      kind: "View",
      children: Object.freeze([...portalIds]),
      props: Object.freeze({ kind: "view", label: null }),
      style: sceneStyleFor(DEFAULT_STYLE),
      semantics: null,
      bindings: Object.freeze([]),
      portalTarget: null,
    }),
  });
  return id;
}

function emptyElement(kind: "view"): UIElement {
  return Object.freeze({ kind, key: null, props: Object.freeze({}), children: Object.freeze([]) });
}

function primitiveProps(element: UIElement, columns: number): PrimitiveProps {
  const props = element.props;
  const narrow = columns < 40;
  switch (element.kind) {
    case "custom-surface":
      return Object.freeze({
        kind: "custom-surface",
        protocol: stringValue(props.protocol) ?? "sytui.custom-surface/0.1",
        alt: stringValue(props.alt) ?? "custom surface",
      });
    case "input":
      return Object.freeze({
        kind: "input",
        value: responsiveString(props, "value", narrow) ?? "",
        placeholder: stringValue(props.placeholder) ?? "",
        multiline: booleanValue(props.multiline) ?? false,
      });
    case "overlay":
      return Object.freeze({ kind: "overlay", layer: layerValue(props.layer) });
    case "portal":
      return Object.freeze({ kind: "portal" });
    case "scroll-area":
      return Object.freeze({
        kind: "scroll-area",
        offsetColumn: nonNegativeInteger(props.offsetColumn) ?? 0,
        offsetRow: nonNegativeInteger(props.offsetRow) ?? 0,
      });
    case "text":
      return textProps(props, narrow);
    case "fragment":
      return Object.freeze({ kind: "view", label: null });
    case "view":
      return Object.freeze({
        kind: "view",
        label: responsiveString(props, "label", narrow),
      });
  }
}

function overlayAnchorId(
  element: UIElement,
  state: ProjectionState,
  parentHostIdentity: string | null,
): string | undefined {
  if (element.kind !== "overlay") return undefined;
  const value = element.props.anchorId;
  if (value !== undefined && value !== null) return identifierValue(value, "anchor ID");
  const requestedKey = element.props.anchorKey;
  if (requestedKey === undefined || requestedKey === null) return undefined;
  return pathScopedAnchorId(requestedKey, parentHostIdentity, state.drafts);
}

function textProps(
  props: Readonly<{ readonly [key: string]: UIPropValue }>,
  narrow: boolean,
): PrimitiveProps {
  const glyph = stringValue(props.glyph);
  if (glyph !== null && !IDENTIFIER_PATTERN.test(glyph)) {
    throw new SemanticInputError("text glyph names require a stable identifier");
  }
  return Object.freeze({
    kind: "text",
    text: responsiveString(props, "text", narrow) ?? "",
    selectable: booleanValue(props.selectable) ?? false,
    ...(glyph === null ? {} : { glyph }),
  });
}

function responsiveString(
  props: Readonly<{ readonly [key: string]: UIPropValue }>,
  name: string,
  narrow: boolean,
): string | null {
  const responsive = recordValue(props.responsive);
  const responsiveName = narrow ? `narrow${capitalize(name)}` : `wide${capitalize(name)}`;
  return stringValue(responsive?.[responsiveName]) ?? stringValue(props[name]);
}

function capitalize(value: string): string {
  return `${value.slice(0, 1).toUpperCase()}${value.slice(1)}`;
}

function declaredStyle(
  value: UIPropValue | undefined,
  className: UIPropValue | undefined,
  id: string,
  state: ProjectionState,
  focused: boolean,
  focusWithin: boolean,
  element: UIElement,
): DeclaredStyleResolution {
  const styleInputs = semanticStyleInputs(value, className, state.utilityAliases);
  const compile = (styleState?: StyleState) =>
    compileUIStyleCompilation(
      styleInputs.value,
      state.styleCompiler,
      state.options.styleEnvironment,
      styleState,
      styleInputs.className,
      {
        strict: state.options.strictUtilities ?? false,
        warn: (diagnostic) =>
          state.options.onUtilityWarning?.({
            ...diagnostic,
            element: element.kind,
            elementId: id,
            elementKey: element.key,
            className: typeof className === "string" ? className : null,
          }),
      },
    );
  const baseline = compile();
  const committed = state.styleState?.states[id];
  const semanticSelected = semanticStateBoolean(element, "selected");
  const semanticDisabled = semanticStateBoolean(element, "disabled");
  const styleState: StyleState = Object.freeze({
    active: committed?.active ?? false,
    disabled: (baseline?.style.interaction.disabled ?? false) || (semanticDisabled ?? false),
    focus: committed?.focus ?? (state.focusedNodeId === null ? false : focused),
    focusWithin: committed?.focusWithin ?? (state.focusedNodeId === null ? false : focusWithin),
    hover: committed?.hover ?? false,
    selected: semanticSelected ?? committed?.selected ?? false,
    checked: semanticStateBoolean(element, "checked") ?? committed?.checked ?? false,
  });
  const resolved = hasStatefulStyle(styleState) ? compile(styleState) : baseline;
  if (resolved === undefined) {
    return [DEFAULT_STYLE, undefined, Object.freeze([]), styleState, undefined];
  }
  const style = styleState.disabled
    ? Object.freeze({
        ...resolved.style,
        interaction: Object.freeze({ ...resolved.style.interaction, disabled: true }),
      })
    : resolved.style;
  return [
    style,
    resolved.ir.paint,
    resolved.layoutApproximations,
    styleState,
    state.resolveNativeBackgroundIntent(element.props.style, resolved),
  ];
}

const hasStatefulStyle = (state: StyleState): boolean =>
  state.focus ||
  state.focusWithin ||
  state.checked === true ||
  state.hover ||
  state.selected ||
  state.active ||
  state.disabled;

function focusedNodeKey(value: bigint | null | undefined): string | null {
  return value === undefined || value === null ? null : value.toString(10);
}

function semanticInput(element: UIElement): SemanticInput | null {
  const source = recordValue(element.props.semantics);
  if (source === null) return null;
  const role = semanticRole(stringValue(source.role));
  if (role === null) throw new SemanticInputError("semantics require a supported role");
  const state = recordValue(source.state);
  const policy = semanticRoleSemantics(role);
  return Object.freeze({
    role,
    name: stringValue(source.name) ?? labelForElement(element),
    description: stringValue(source.description),
    value: stringValue(source.value),
    state: semanticState(state, policy),
    relationships: Object.freeze(
      (arrayValue(source.relationships) ?? []).map((value) =>
        identifierValue(value, "relationship"),
      ),
    ),
    live: liveValue(source.live, policy.defaultLive),
    sensitive: booleanValue(source.sensitive) ?? false,
  });
}
function semanticState(
  source: Readonly<Record<string, UIPropValue>> | null,
  policy: ReturnType<typeof semanticRoleSemantics>,
): SemanticInput["state"] {
  return Object.freeze({
    checked: semanticStateValue(source, "checked", policy.state.checked === "required"),
    disabled: booleanValue(source?.disabled) ?? false,
    expanded: semanticStateValue(source, "expanded", policy.state.expanded === "required"),
    selected: booleanValue(source?.selected) ?? false,
  });
}

function semanticStateValue(
  source: Readonly<Record<string, UIPropValue>> | null,
  key: "checked" | "expanded",
  required: boolean,
): boolean | null {
  const value = triState(source?.[key]);
  if (source !== null && Object.hasOwn(source, key)) return value;
  return required ? false : null;
}

/** Raw semantic state consumed by canonical style lowering and eligibility invalidation. */
export function semanticStyleState(value: UIPropValue | undefined): UIPropValue | undefined {
  return recordValue(value)?.state;
}

function semanticStateBoolean(
  element: UIElement,
  key: "checked" | "disabled" | "selected",
): boolean | undefined {
  const state = recordValue(semanticStyleState(element.props.semantics));
  return booleanValue(state?.[key]) ?? undefined;
}

function actionBindings(
  element: UIElement,
  nodeIdentifier: string,
  state: ProjectionState,
): readonly ActionBinding[] {
  const values = arrayValue(element.props.bindings);
  if (values === null) return Object.freeze([]);
  if (values.length > MAX_BINDINGS) throw new SemanticInputError("too many action bindings");
  const result: ActionBinding[] = [];
  for (let index = 0; index < values.length; index += 1) {
    const source = recordValue(values[index]);
    if (source === null) throw new SemanticInputError("bindings must be bounded objects");
    const commandId = stringValue(source.commandId);
    if (commandId === null || !IDENTIFIER_PATTERN.test(commandId)) {
      throw new SemanticInputError("bindings require a stable command ID");
    }
    const actionId = identifierValue(
      source.actionId ??
        (source.actionKey === undefined
          ? `action:${nodeIdentifier}:${commandId}:${index}`
          : actionIdForKey(nodeIdentifier, boundedUIKey(source.actionKey, "action key"))),
      "action ID",
      state.usedActionIds,
    );
    result.push(
      Object.freeze({
        actionId,
        commandId,
        title: stringValue(source.title) ?? commandId,
        disabled: booleanValue(source.disabled) ?? false,
        keyboardRoutes: Object.freeze(routeKeys(source.keyboardRoutes)),
        pointerRoutes: Object.freeze(pointerRoutesValue(source.pointerRoutes)),
      }),
    );
  }
  return Object.freeze(result);
}

function routeKeys(
  value: UIPropValue | undefined,
): readonly { readonly keys: readonly string[] }[] {
  const routes = arrayValue(value);
  // An omitted route list keeps the browser-familiar Enter affordance. An
  // explicit empty list is a deliberate pointer-only binding and must remain
  // keyboard-inert all the way into the scene contract.
  if (value === undefined || routes === null)
    return Object.freeze([{ keys: Object.freeze(["Enter"]) }]);
  if (routes.length === 0) return Object.freeze([]);
  return Object.freeze(
    routes.map((route) => {
      const source = recordValue(route);
      const keys = arrayValue(source?.keys);
      if (keys === null || keys.length === 0)
        throw new SemanticInputError("keyboard routes require keys");
      return Object.freeze({
        keys: Object.freeze(keys.map((key) => boundedString(key, "keyboard key"))),
      });
    }),
  );
}

function labelForElement(element: UIElement): string {
  return stringValue(element.props.label) ?? stringValue(element.props.text) ?? element.kind;
}

function boundedString(value: UIPropValue, label: string): string {
  const text = stringValue(value);
  if (text === null || text.length === 0 || text.length > MAX_TEXT)
    throw new SemanticInputError(`${label} must be bounded text`);
  return text;
}

const semanticRole = (value: string | null): SemanticInput["role"] | null =>
  value === null ? null : (SEMANTIC_ROLE_VALUES.find((candidate) => candidate === value) ?? null);
