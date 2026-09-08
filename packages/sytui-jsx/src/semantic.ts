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

import { resolveViewportElement } from "./elements.ts";
import { customPaintSemanticSource } from "./custom-paint.ts";
import { primitiveKind } from "./semantic-primitive-kind.ts";
import {
  compileUIStyleCompilation,
  type UIElement,
  type UIPropValue,
  type RenderContext,
} from "./types.ts";
import {
  nativeElementForDraft,
  nativeElementForHostIdentity,
  sceneStyleFor,
} from "./semantic-native.ts";
import { inputNodeIdsFor } from "./semantic-inputs.ts";
import {
  arrayValue,
  booleanValue,
  nonNegativeInteger,
  recordValue,
  stringValue,
} from "./semantic-values.ts";
import { describeCause, SemanticInputError, semanticFailure } from "./semantic-errors.ts";
import { actionIdForKey } from "./action-key.ts";
import { boundedUIKey, pathScopedAnchorId } from "./semantic-anchor.ts";

const MAX_DIMENSION = 32_768;
const MAX_NODES = 65_536;
const MAX_BINDINGS = 4_096;
const MAX_TEXT = 1_000_000;
const UINT64_MAX = 18_446_744_073_709_551_615n;
const DECIMAL_PATTERN = /^(?:0|[1-9][0-9]*)$/u;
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
}

export interface SemanticProjection {
  readonly scene: SceneSnapshot;
  readonly inputSelections: ReadonlyMap<string, InputSelection>;
  readonly inputNodeIds: ReadonlyMap<UIElement, string>;
  /** Native reconciliation consumes the same viewport/state-resolved tree. */
  readonly nativeRoot: UIElement;
  /** Scene node ID to deterministic retained host identity. */
  readonly targetIdentities: ReadonlyMap<string, string>;
  /** Synthetic surface roots have no retained host identity by design. */
  readonly syntheticNodeIds: ReadonlySet<string>;
  /** Node IDs with explicit non-cell layout approximation evidence. */
  readonly styleLayoutApproximations: ReadonlyMap<
    string,
    readonly StyleLayoutApproximationEvidence[]
  >;
}

interface NodeDraft {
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
  readonly drafts: NodeDraft[];
  readonly draftsByHostIdentity: Map<string, NodeDraft>;
  readonly usedNodeIds: Set<string>;
  readonly usedActionIds: Set<string>;
  readonly portalGroups: Map<string, string[]>;
  readonly portalSurfaceIds: Map<string, string>;
  readonly usedSurfaceIds: Set<string>;
  readonly inputSelections: Map<string, InputSelection>;
  readonly focusedSubtrees: Map<string, boolean>;
  readonly focusedNodeId: string | null;
  readonly styleState: StyleStateSnapshot | undefined;
  readonly targetIdentities: Map<string, string>;
  readonly syntheticNodeIds: Set<string>;
  readonly styleLayoutApproximations: Map<string, readonly StyleLayoutApproximationEvidence[]>;
}

type RichPaint = NonNullable<ReturnType<typeof compileUIStyleCompilation>>["richPaint"];
type DeclaredStyleResolution = readonly [
  CompiledDeclaredStyle,
  RichPaint | undefined,
  readonly StyleLayoutApproximationEvidence[],
];

const DEFAULT_STYLE: CompiledDeclaredStyle = Object.freeze({
  layout: Object.freeze({
    direction: "column",
    width: Object.freeze({ kind: "auto" }),
    height: Object.freeze({ kind: "auto" }),
    ...Object.freeze({ gap: 0, padding: 0 }),
    ...Object.freeze({ paddingTop: 0, paddingRight: 0, paddingBottom: 0, paddingLeft: 0 }),
    overflow: "visible",
    ...Object.freeze({ overflowX: "visible", overflowY: "visible", scrollbarWidth: 0 }),
    ...Object.freeze({ minWidth: null, minHeight: null }),
  }),
  paint: Object.freeze({
    foreground: "default",
    background: "default",
    emphasis: Object.freeze([]),
  }),
  interaction: Object.freeze({ disabled: false, focusable: false, pointerEvents: "auto" }),
});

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
      renderContext: Object.freeze({ viewport: options.viewport }),
      styleCompiler:
        options.theme === undefined
          ? createStyleCompiler()
          : createStyleCompiler({ theme: options.theme }),
      drafts: [],
      draftsByHostIdentity: new Map<string, NodeDraft>(),
      usedNodeIds: new Set<string>(),
      usedActionIds: new Set<string>(),
      portalGroups: new Map<string, string[]>(),
      portalSurfaceIds: new Map<string, string>(),
      usedSurfaceIds: new Set<string>(["1"]),
      inputSelections: new Map(),
      focusedSubtrees: new Map<string, boolean>(),
      focusedNodeId: focusedNodeKey(options.focusedNodeId),
      styleState: options.styleState,
      targetIdentities: new Map<string, string>(),
      syntheticNodeIds: new Set<string>(),
      styleLayoutApproximations: new Map(),
    };
    const rootElement = resolveViewportElement(element, state.renderContext);
    const rootId = walkElement(rootElement, "0", state);
    let mainRootId = rootId;
    if (rootElement.kind === "portal") {
      registerPortal(rootElement, rootId, state);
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
    for (const [target, portalIds] of state.portalGroups) {
      const surfaceId = portalSurfaceId(target, state);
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
        nativeRoot: nativeElementForHostIdentity("root", state.draftsByHostIdentity),
        scene,
        styleLayoutApproximations: state.styleLayoutApproximations,
        syntheticNodeIds: state.syntheticNodeIds,
        targetIdentities: state.targetIdentities,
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
  const element = resolveViewportElement(sourceElement, state.renderContext);
  if (element.kind === "text" && element.children.length > 0) {
    throw new SemanticInputError("text elements cannot contain children");
  }
  const id = nodeId(element, path, parentScope, state.usedNodeIds);
  const hostIdentity =
    parentHostIdentity === null
      ? "root"
      : childHostIdentity(parentHostIdentity, element, childIndex);
  const props = primitiveProps(element, state.options.viewport.columns);
  const semantics = semanticInput(element);
  const anchorId = overlayAnchorId(element, state, parentHostIdentity);
  const focused = state.focusedNodeId === id;
  const draft: NodeDraft = {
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
      semantics,
      bindings: actionBindings(element, id, state),
      ...(anchorId === undefined ? {} : { anchorId }),
      portalTarget:
        element.kind === "portal"
          ? portalSurfaceId(stringValue(element.props.target) ?? "main", state)
          : null,
    }),
  };
  state.drafts.push(draft);
  state.draftsByHostIdentity.set(hostIdentity, draft);
  state.targetIdentities.set(id, hostIdentity);
  if (props.kind === "input") {
    const selection = inputSelectionForElement(element, props.value);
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
      registerPortal(childDraft.element, childId, state);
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
  draft.node = Object.freeze({
    ...draft.node,
    children: Object.freeze(children),
    style: sceneStyleFor(resolvedStyle[0]),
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
  );
  return id;
}

function registerPortal(element: UIElement, id: string, state: ProjectionState): void {
  const target = stringValue(element.props.target) ?? "main";
  const ids = state.portalGroups.get(target) ?? [];
  if (!ids.includes(id)) ids.push(id);
  state.portalGroups.set(target, ids);
}

function addSyntheticRoot(state: ProjectionState, seed: string): string {
  const id = nodeIdFromSeed(`synthetic:${seed}`, state.usedNodeIds);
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
  const id = nodeIdFromSeed(`portal-root:${target}:${surfaceId}`, state.usedNodeIds);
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

function childHostIdentity(parentIdentity: string, child: UIElement, index: number): string {
  return `${parentIdentity}/${child.key === null ? `index:${index}` : `key:${encodeURIComponent(child.key)}`}`;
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
    case "custom-paint":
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

function inputSelectionForElement(element: UIElement, value: string): InputSelection | null {
  const props = element.props;
  const cursor = inputOffset(props.cursor, "cursor", value.length);
  const selectionStart = inputOffset(props.selectionStart, "selectionStart", value.length);
  const selectionEnd = inputOffset(props.selectionEnd, "selectionEnd", value.length);
  const viewport = inputViewportForElement(element);
  const nested = recordValue(props.selection);
  if (props.selection !== undefined && nested === null) {
    throw new SemanticInputError("input selection must be a bounded object");
  }
  const nestedStart = inputOffset(nested?.start, "selection.start", value.length);
  const nestedEnd = inputOffset(nested?.end, "selection.end", value.length);
  const start = selectionStart ?? nestedStart;
  const end = selectionEnd ?? nestedEnd;
  if (start !== undefined && end !== undefined && start > end) {
    throw new SemanticInputError("input selection start must not exceed selection end");
  }
  if (cursor === undefined && start === undefined && end === undefined && viewport === undefined)
    return null;
  if (cursor !== undefined && start !== undefined && cursor < start) {
    throw new SemanticInputError("input cursor must be inside its selection range");
  }
  if (cursor !== undefined && end !== undefined && cursor > end) {
    throw new SemanticInputError("input cursor must be inside its selection range");
  }
  return Object.freeze({
    ...(cursor === undefined ? {} : { cursor }),
    ...(start === undefined ? {} : { selectionStart: start }),
    ...(end === undefined ? {} : { selectionEnd: end }),
    ...(viewport === undefined ? {} : { viewport }),
  });
}

function inputViewportForElement(element: UIElement): InputSelection["viewport"] {
  const raw = element.props.viewport;
  if (raw === undefined) return undefined;
  const viewport = recordValue(raw);
  if (viewport === null) throw new SemanticInputError("input viewport must be a bounded object");
  const topLine = nonNegativeInteger(viewport.topLine);
  const leftColumn = nonNegativeInteger(viewport.leftColumn);
  if (topLine === null || leftColumn === null) {
    throw new SemanticInputError("input viewport offsets must be non-negative safe integers");
  }
  return Object.freeze({ leftColumn, topLine });
}

function inputOffset(
  value: UIPropValue | undefined,
  label: string,
  valueLength: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new SemanticInputError(`${label} must be a non-negative safe integer`);
  }
  if (value > valueLength) {
    throw new SemanticInputError(`${label} must not exceed the input value length`);
  }
  return value;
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
  const compile = (styleState?: StyleState) =>
    compileUIStyleCompilation(
      value,
      state.styleCompiler,
      state.options.styleEnvironment,
      styleState,
      className,
    );
  const baseline = compile();
  const committed = state.styleState?.states[id];
  const semanticSelected = semanticStateBoolean(element, "selected");
  const semanticDisabled = semanticStateBoolean(element, "disabled");
  const styleState: StyleState = Object.freeze({
    active: committed?.active ?? false,
    disabled:
      (baseline?.style.interaction.disabled ?? false) ||
      (semanticDisabled ?? false) ||
      (element.kind !== "overlay" && (committed?.disabled ?? false)),
    focus: committed?.focus ?? (state.focusedNodeId === null ? false : focused),
    focusWithin: committed?.focusWithin ?? (state.focusedNodeId === null ? false : focusWithin),
    hover: committed?.hover ?? false,
    selected: semanticSelected ?? committed?.selected ?? false,
  });
  const resolved = hasStatefulStyle(styleState) ? compile(styleState) : baseline;
  if (resolved === undefined) return [DEFAULT_STYLE, undefined, Object.freeze([])];
  const style = styleState.disabled
    ? Object.freeze({
        ...resolved.style,
        interaction: Object.freeze({ ...resolved.style.interaction, disabled: true }),
      })
    : resolved.style;
  return [style, resolved.richPaint, resolved.layoutApproximations];
}

const hasStatefulStyle = (state: StyleState): boolean =>
  state.focus ||
  state.focusWithin ||
  state.hover ||
  state.selected ||
  state.active ||
  state.disabled;

function focusedNodeKey(value: bigint | null | undefined): string | null {
  return value === undefined || value === null ? null : value.toString(10);
}

function semanticInput(element: UIElement): SemanticInput | null {
  const source = recordValue(customPaintSemanticSource(element));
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

function semanticStateBoolean(
  element: UIElement,
  key: "disabled" | "selected",
): boolean | undefined {
  const source = recordValue(element.props.semantics);
  const state = recordValue(source?.state);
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

function pointerRoutesValue(value: UIPropValue | undefined): readonly {
  readonly gesture: "activate" | "context" | "drag" | "scroll";
  readonly button: "auxiliary" | "primary" | "secondary" | null;
}[] {
  const routes = arrayValue(value);
  // An omitted route list keeps the browser-familiar primary activation
  // affordance. An explicit empty list is a deliberate pointer-inert binding.
  if (value === undefined || routes === null) {
    return Object.freeze([{ gesture: "activate", button: "primary" }]);
  }
  if (routes.length === 0) return Object.freeze([]);
  return Object.freeze(
    routes.map((route) => {
      const source = recordValue(route);
      const gesture = stringValue(source?.gesture);
      if (
        gesture !== "activate" &&
        gesture !== "context" &&
        gesture !== "drag" &&
        gesture !== "scroll"
      ) {
        throw new SemanticInputError("pointer routes require a supported gesture");
      }
      const button = stringValue(source?.button);
      return Object.freeze({
        gesture,
        button:
          button === "auxiliary" || button === "secondary"
            ? button
            : button === "primary"
              ? button
              : null,
      });
    }),
  );
}

function nodeId(element: UIElement, path: string, parentScope: string, used: Set<string>): string {
  const supplied = element.props.id;
  return supplied === undefined
    ? nodeIdFromSeed(
        element.key === null ? `node:path:${path}` : `node:key:${parentScope}:${element.key}`,
        used,
      )
    : identifierValue(supplied, "node ID", used);
}

function nodeScope(element: UIElement, id: string, path: string, parentScope: string): string {
  if (element.props.id !== undefined) return `id:${id}`;
  if (element.key !== null) return `key:${parentScope}:${element.key}`;
  return `path:${parentScope}:${path}`;
}

function identifierValue(value: UIPropValue, label: string, used?: Set<string>): string {
  const raw =
    typeof value === "bigint"
      ? String(value)
      : typeof value === "number"
        ? String(value)
        : stringValue(value);
  if (raw === null || raw.length === 0 || raw.length > 128)
    throw new SemanticInputError(`${label} must be bounded`);
  const normalized = DECIMAL_PATTERN.test(raw) ? String(BigInt(raw)) : hashIdentifier(raw);
  if (BigInt(normalized) > UINT64_MAX)
    throw new SemanticInputError(`${label} exceeds unsigned 64-bit range`);
  if (used !== undefined) {
    if (used.has(normalized)) throw new SemanticInputError(`duplicate ${label} ${normalized}`);
    used.add(normalized);
  }
  return normalized;
}

function nodeIdFromSeed(seed: string, used: Set<string>): string {
  let value = hashIdentifier(seed);
  for (let attempt = 0; attempt < 32; attempt += 1) {
    if (!used.has(value)) {
      used.add(value);
      return value;
    }
    value = String(BigInt(value) === UINT64_MAX ? 2n : BigInt(value) + 1n);
  }
  throw new SemanticInputError("stable node ID collision exceeds the retry bound");
}

function hashIdentifier(value: string): string {
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & UINT64_MAX;
  }
  const normalized = hash === 0n || hash === 1n ? 2n : hash;
  return String(normalized);
}

function portalSurfaceId(target: string, state: ProjectionState): string {
  const existing = state.portalSurfaceIds.get(target);
  if (existing !== undefined) return existing;
  const id = nodeIdFromSeed(`surface:${target}`, state.usedSurfaceIds);
  state.portalSurfaceIds.set(target, id);
  return id;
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

function layerValue(value: UIPropValue | undefined): "chrome" | "modal" | "popover" | "system" {
  return value === "chrome" || value === "modal" || value === "system" ? value : "popover";
}

const semanticRole = (value: string | null): SemanticInput["role"] | null =>
  value === null ? null : (SEMANTIC_ROLE_VALUES.find((candidate) => candidate === value) ?? null);
const triState = (value: UIPropValue | undefined): boolean | null =>
  typeof value === "boolean" ? value : null;
const liveValue = (
  value: UIPropValue | undefined,
  fallback: "assertive" | "off" | "polite" = "off",
): "assertive" | "off" | "polite" =>
  value === "assertive" || value === "polite" || value === "off" ? value : fallback;
