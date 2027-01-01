import {
  ACCESSIBILITY_REVISION,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  semanticRoleSemantics,
  sha256Text,
  validateContractValue,
  type AccessibilityNode,
  type AccessibilitySnapshot,
  type ContractResult,
  type SemanticState,
} from "../spec/index.ts";

const UINT64_MAX = 18_446_744_073_709_551_615n;
export const MAX_ACCESSIBILITY_NODES = 4096;
const MAX_TEXT = 65_536;
const MAX_LINES = 4096;
const MAX_DIMENSION = 32_768;

type AccessibilityAction = AccessibilityNode["actions"][number];
type AccessibilityRole = AccessibilityNode["role"];

interface AccessibilitySourceBounds {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

interface AccessibilitySourceTextRange {
  readonly start: number;
  readonly end: number;
}

export interface AccessibilitySourceNode {
  readonly id: bigint;
  readonly parentId: bigint | null;
  readonly role: AccessibilityRole;
  readonly name: string;
  readonly description?: string | null;
  readonly value?: string | null;
  readonly text?: string;
  readonly state: SemanticState;
  readonly relationships?: readonly bigint[];
  readonly actions?: readonly AccessibilityAction[];
  readonly textRange?: AccessibilitySourceTextRange | null;
  readonly bounds?: AccessibilitySourceBounds | null;
  readonly sensitive?: boolean;
  readonly live?: "assertive" | "off" | "polite";
}

export interface AccessibilityProjectionInput {
  readonly sessionGeneration: bigint;
  readonly revision: bigint;
  readonly focusedNodeId: bigint | null;
  readonly nodes: readonly AccessibilitySourceNode[];
  readonly previousSnapshot?: AccessibilitySnapshot | null;
  readonly recovery?: boolean;
  readonly fullResync?: boolean;
}

export interface AccessibilityOpenViewOptions {
  readonly includeDescriptions?: boolean;
  readonly maxLines?: number;
}

interface AccessibilityTextLine {
  readonly nodeId: string;
  readonly order: number;
  readonly text: string;
}

export interface AccessibilityView {
  readonly kind: "accessibility-view";
  readonly revision: string;
  readonly focusedNodeId: string | null;
  readonly lines: readonly string[];
  readonly records: readonly AccessibilityTextLine[];
  readonly semanticHash: string;
}

/** Snapshots this module built and validated; frozen, so a later projection need not validate them again. */
const VALIDATED_SNAPSHOTS = new WeakSet<object>();

export function createAccessibilitySnapshot(
  input: AccessibilityProjectionInput,
): ContractResult<AccessibilitySnapshot> {
  try {
    validateProjectionInput(input);
    const previousSnapshot = input.previousSnapshot ?? null;
    if (previousSnapshot !== null && !VALIDATED_SNAPSHOTS.has(previousSnapshot)) {
      const previousValidation = validateContractValue("AccessibilitySnapshot", previousSnapshot);
      if (!previousValidation.ok) return previousValidation;
    }
    const sessionGeneration = uint64(input.sessionGeneration, "session generation");
    const revision = uint64(input.revision, "revision");
    const fullResync = requiresFullResync(input, previousSnapshot, sessionGeneration);
    const ids = new Set<string>();
    const nodes: AccessibilityNode[] = [];
    const textualProjection: AccessibilityTextLine[] = [];
    const candidateLiveUpdates: AccessibilitySnapshot["liveUpdates"][number][] = [];

    for (const source of input.nodes) {
      const id = uint64(source.id, "node ID");
      if (ids.has(id)) invalid("unique accessibility node IDs", id);
      ids.add(id);
    }

    for (const source of input.nodes) {
      const id = uint64(source.id, "node ID");
      const parentId = source.parentId === null ? null : uint64(source.parentId, "parent node ID");
      if (parentId !== null && !ids.has(parentId)) {
        reference("parent IDs that name a projected node", parentId);
      }
      const sensitive = source.sensitive === true;
      const name = accessibilityName(source.name);
      const description = source.description ?? null;
      const value = sensitive ? null : (source.value ?? null);
      const text = accessibilityText(name, value, description, source.text, sensitive);
      const live = source.live ?? semanticRoleSemantics(source.role).defaultLive;
      const actions = uniqueActions(source.actions ?? []);
      const node = Object.freeze({
        id,
        parentId,
        role: source.role,
        name,
        description:
          description === null ? null : boundedText(description, "accessibility description"),
        value: value === null ? null : boundedText(value, "accessibility value"),
        state: freezeState(source.state),
        relationships: normalizeRelationships(source.relationships ?? [], ids),
        actions: Object.freeze(actions),
        textRange:
          source.textRange === undefined || source.textRange === null
            ? null
            : normalizeTextRange(source.textRange),
        bounds:
          source.bounds === undefined || source.bounds === null
            ? null
            : normalizeBounds(source.bounds),
        redacted: sensitive,
      });
      nodes.push(node);
      textualProjection.push(Object.freeze({ nodeId: id, order: textualProjection.length, text }));
      if (live !== "off" && text !== "") {
        candidateLiveUpdates.push(Object.freeze({ nodeId: id, politeness: live, text }));
      }
    }

    const liveUpdates = fullResync
      ? candidateLiveUpdates
      : filterChangedLiveUpdates(previousSnapshot, candidateLiveUpdates, textualProjection);
    const shared = shareRecords(previousSnapshot, nodes, textualProjection, liveUpdates);

    const focusedNodeId = normalizeFocusedNodeId(input.focusedNodeId, ids);
    const snapshot: AccessibilitySnapshot = Object.freeze({
      spec: Object.freeze({
        contractId: "accessibility" as const,
        revision: ACCESSIBILITY_REVISION,
      }),
      sessionGeneration,
      revision,
      focusedNodeId,
      nodes: shared.nodes,
      textualProjection: shared.textualProjection,
      liveUpdates: shared.liveUpdates,
      fullResync,
    });
    const validated = validateContractValue("AccessibilitySnapshot", snapshot);
    if (!validated.ok) return validated;
    VALIDATED_SNAPSHOTS.add(snapshot);
    return contractSuccess(snapshot);
  } catch (cause: unknown) {
    return accessibilityFailure(cause);
  }
}

/**
 * Equal records keep the previous snapshot's frozen objects: consumers then skip them by
 * identity (the schema validation of this snapshot included) instead of walking them again.
 */
function shareRecords(
  previous: AccessibilitySnapshot | null,
  nodes: readonly AccessibilityNode[],
  textualProjection: readonly AccessibilityTextLine[],
  liveUpdates: readonly AccessibilitySnapshot["liveUpdates"][number][],
): Pick<AccessibilitySnapshot, "liveUpdates" | "nodes" | "textualProjection"> {
  return {
    nodes: reuseEqual(nodes, previous?.nodes, (item) => item.id),
    textualProjection: reuseEqual(
      textualProjection,
      previous?.textualProjection,
      (item) => item.nodeId,
    ),
    liveUpdates: reuseEqual(liveUpdates, previous?.liveUpdates, (item) => item.nodeId),
  };
}

/** `next` with every item that equals the same-keyed previous item replaced by that item; `previous` itself when nothing changed. */
function reuseEqual<Item extends object>(
  next: readonly Item[],
  previous: readonly Item[] | undefined,
  keyOf: (item: Item) => string,
): readonly Item[] {
  if (previous === undefined) return Object.freeze(next);
  const byKey = new Map(previous.map((item) => [keyOf(item), item]));
  let identical = next.length === previous.length;
  const shared = next.map((item, index) => {
    const known = byKey.get(keyOf(item));
    const chosen = known !== undefined && sameJson(known, item) ? known : item;
    if (chosen !== previous[index]) identical = false;
    return chosen;
  });
  return identical ? previous : Object.freeze(shared);
}

function requiresFullResync(
  input: AccessibilityProjectionInput,
  previous: AccessibilitySnapshot | null,
  sessionGeneration: string,
): boolean {
  return (
    previous === null ||
    input.fullResync === true ||
    input.recovery === true ||
    previous.sessionGeneration !== sessionGeneration
  );
}

function sameJson(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every(
    (key) =>
      Object.hasOwn(right, key) &&
      sameJson(Reflect.get(left, key) as unknown, Reflect.get(right, key) as unknown),
  );
}

function filterChangedLiveUpdates(
  previousSnapshot: AccessibilitySnapshot | null,
  updates: readonly AccessibilitySnapshot["liveUpdates"][number][],
  currentProjection: readonly AccessibilityTextLine[],
): readonly AccessibilitySnapshot["liveUpdates"][number][] {
  if (previousSnapshot === null) return updates;

  const previousTextByNodeId = new Map<string, string>(
    previousSnapshot.textualProjection.map((record) => [record.nodeId, record.text]),
  );
  const previousUpdateByNodeId = new Map<string, AccessibilitySnapshot["liveUpdates"][number]>(
    previousSnapshot.liveUpdates.map((update) => [update.nodeId, update]),
  );
  const currentTextByNodeId = new Map<string, string>(
    currentProjection.map((record) => [record.nodeId, record.text]),
  );

  return updates.filter((update) =>
    hasChangedLiveUpdate(update, previousTextByNodeId, previousUpdateByNodeId, currentTextByNodeId),
  );
}

function hasChangedLiveUpdate(
  update: AccessibilitySnapshot["liveUpdates"][number],
  previousTextByNodeId: ReadonlyMap<string, string>,
  previousUpdateByNodeId: ReadonlyMap<string, AccessibilitySnapshot["liveUpdates"][number]>,
  currentTextByNodeId: ReadonlyMap<string, string>,
): boolean {
  const previousText = previousTextByNodeId.get(update.nodeId);
  if (previousText !== update.text) return true;
  const previousUpdate = previousUpdateByNodeId.get(update.nodeId);
  if (previousUpdate !== undefined) {
    return previousUpdate.politeness !== update.politeness;
  }
  // An incremental frame may omit a live update; its textual projection still shows the text is not new.
  return currentTextByNodeId.get(update.nodeId) !== previousText;
}

/** `snapshot` carried into a later frame: what it announced is not announced again. */
export function announcedAlready(snapshot: AccessibilitySnapshot): AccessibilitySnapshot {
  if (!snapshot.fullResync && snapshot.liveUpdates.length === 0) return snapshot;
  return Object.freeze({ ...snapshot, liveUpdates: Object.freeze([]), fullResync: false });
}

export function openAccessibilityView(
  snapshot: AccessibilitySnapshot,
  options: AccessibilityOpenViewOptions = {},
): ContractResult<AccessibilityView> {
  try {
    const validated = validateContractValue("AccessibilitySnapshot", snapshot);
    if (!validated.ok) return validated;
    const maxLines = options.maxLines ?? MAX_LINES;
    if (!Number.isSafeInteger(maxLines) || maxLines < 1 || maxLines > MAX_LINES) {
      invalid("a maximum accessibility view line count between 1 and 4096", String(maxLines));
    }
    const includeDescriptions = options.includeDescriptions ?? true;
    const nodesById = new Map<string, AccessibilityNode>(
      snapshot.nodes.map((node) => [node.id, node]),
    );
    const records = snapshot.textualProjection.slice(0, maxLines).map((record) => {
      const node = nodesById.get(record.nodeId);
      const description =
        includeDescriptions && node?.description !== null ? node?.description : null;
      const text =
        description === null || description === undefined
          ? record.text
          : `${record.text} — ${description}`;
      return Object.freeze({ nodeId: record.nodeId, order: record.order, text });
    });
    const focusedNodeId = snapshot.focusedNodeId;
    const lines = records
      .flatMap((record) =>
        splitAccessibilityLines(record.text).map((text, lineIndex) => ({
          focused: record.nodeId === focusedNodeId && lineIndex === 0,
          text,
        })),
      )
      .slice(0, maxLines)
      .map(({ focused, text }) => `${focused ? "> " : "  "}${text}`);
    const view = Object.freeze({
      kind: "accessibility-view" as const,
      revision: snapshot.revision,
      focusedNodeId,
      lines: Object.freeze(lines),
      records: Object.freeze(records),
      semanticHash: sha256Text(
        JSON.stringify({ focusedNodeId, records, revision: snapshot.revision }),
      ),
    });
    return contractSuccess(view);
  } catch (cause: unknown) {
    return accessibilityFailure(cause);
  }
}

function splitAccessibilityLines(value: string): readonly string[] {
  return value.split(/\r\n|\r|\n/u);
}

export const accessibility = Object.freeze({ openView: openAccessibilityView });

function validateProjectionInput(input: AccessibilityProjectionInput): void {
  if (input === null || typeof input !== "object")
    invalid("an accessibility projection input", "non-object");
  const { nodes } = input;
  if (!Array.isArray(input.nodes))
    invalid(`at most ${MAX_ACCESSIBILITY_NODES} accessibility nodes`, "non-array");
  const over = nodes[MAX_ACCESSIBILITY_NODES];
  if (over !== undefined) {
    const named = over.sensitive === true || over.name === "" ? "" : ` "${over.name}"`;
    invalid(
      `at most ${MAX_ACCESSIBILITY_NODES} accessibility nodes`,
      `${nodes.length} accessibility nodes, over the limit of ${MAX_ACCESSIBILITY_NODES}; the first one over is a ${over.role}${named}`,
    );
  }
  uint64(input.sessionGeneration, "session generation");
  uint64(input.revision, "revision");
  if (input.focusedNodeId !== null) uint64(input.focusedNodeId, "focused node ID");
}

function normalizeBounds(bounds: AccessibilitySourceBounds): AccessibilityNode["bounds"] {
  for (const value of [bounds.column, bounds.row, bounds.width, bounds.height]) {
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_DIMENSION) {
      invalid("non-negative cell bounds within the terminal dimension limit", String(value));
    }
  }
  return Object.freeze({ ...bounds, coordinateSpace: "surface-cells" as const });
}

function normalizeTextRange(range: AccessibilitySourceTextRange): AccessibilityNode["textRange"] {
  if (
    !Number.isSafeInteger(range.start) ||
    !Number.isSafeInteger(range.end) ||
    range.start < 0 ||
    range.end < range.start ||
    range.end > MAX_TEXT
  ) {
    invalid("an ordered text range within the accessibility text limit", "invalid range");
  }
  return Object.freeze({ start: range.start, end: range.end });
}

function uniqueActions(actions: readonly AccessibilityAction[]): readonly AccessibilityAction[] {
  const unique: AccessibilityAction[] = [];
  for (const action of actions) {
    if (!unique.includes(action)) unique.push(action);
  }
  return unique;
}

function normalizeRelationships(
  relationships: readonly bigint[],
  ids: ReadonlySet<string>,
): readonly string[] {
  return Object.freeze(
    relationships.map((entry) => {
      const relationshipId = uint64(entry, "relationship ID");
      if (!ids.has(relationshipId)) {
        reference("relationship IDs that name a projected node", relationshipId);
      }
      return relationshipId;
    }),
  );
}

function normalizeFocusedNodeId(
  focusedNodeId: bigint | null,
  ids: ReadonlySet<string>,
): string | null {
  if (focusedNodeId === null) return null;
  const normalized = uint64(focusedNodeId, "focused node ID");
  if (!ids.has(normalized)) {
    reference("a focused node ID that names a projected node", normalized);
  }
  return normalized;
}

function accessibilityText(
  name: string,
  value: string | null,
  description: string | null,
  text: string | undefined,
  sensitive: boolean,
): string {
  const supplied = sensitive || text === undefined ? "" : boundedText(text, "accessibility text");
  if (supplied !== "") return supplied;
  const parts = name === "" ? [] : [boundedText(name, "accessibility name")];
  if (!sensitive && value !== null && value !== "")
    parts.push(boundedText(value, "accessibility value"));
  if (description !== null && description !== "") {
    parts.push(boundedText(description, "accessibility description"));
  }
  return parts.join(": ");
}

function accessibilityName(value: string): string {
  const bounded = boundedText(value, "accessibility name");
  // Empty is a node without a name, as the web leaves a list or a form.
  if (bounded !== "" && bounded.trim().length === 0) {
    invalid("an accessibility name with more than spaces", "blank");
  }
  return bounded;
}

function boundedText(value: string, label: string): string {
  if (value.length > MAX_TEXT)
    invalid(`${label} no longer than ${MAX_TEXT} characters`, String(value.length));
  return value;
}

function uint64(value: bigint, label: string): string {
  if (typeof value !== "bigint" || value < 0n || value > UINT64_MAX) {
    invalid(`${label} as an unsigned 64-bit bigint`, String(value));
  }
  return String(value);
}

/** Optional keys keep one canonical form: false flags, a null pressed state and undefined values are omitted. */
function freezeState(state: SemanticState): SemanticState {
  return Object.freeze({
    ...(state.activeDescendant === undefined ? {} : { activeDescendant: state.activeDescendant }),
    checked: state.checked,
    ...(state.current === undefined ? {} : { current: state.current }),
    disabled: state.disabled,
    expanded: state.expanded,
    ...(state.invalid === true ? { invalid: true } : {}),
    ...(state.level === undefined ? {} : { level: state.level }),
    ...(state.modal === true ? { modal: true } : {}),
    ...(state.multiselectable === true ? { multiselectable: true } : {}),
    ...(state.orientation === undefined ? {} : { orientation: state.orientation }),
    ...(state.posInSet === undefined ? {} : { posInSet: state.posInSet }),
    ...(state.pressed === undefined || state.pressed === null ? {} : { pressed: state.pressed }),
    ...(state.readOnly === true ? { readOnly: true } : {}),
    ...(state.required === true ? { required: true } : {}),
    selected: state.selected,
    ...(state.setSize === undefined ? {} : { setSize: state.setSize }),
    ...(state.sort === undefined ? {} : { sort: state.sort }),
  });
}

function invalid(expected: string, received: string): never {
  throw new AccessibilityInputError(expected, received);
}

class AccessibilityInputError extends Error {
  readonly code: "SYTUI_CROSS_REFERENCE_INVALID" | "SYTUI_SCHEMA_VALIDATION_FAILED";
  readonly expected: string;
  readonly received: string;

  constructor(
    expected: string,
    received: string,
    code:
      | "SYTUI_CROSS_REFERENCE_INVALID"
      | "SYTUI_SCHEMA_VALIDATION_FAILED" = "SYTUI_SCHEMA_VALIDATION_FAILED",
  ) {
    super(`invalid accessibility projection: ${received}`);
    this.name = "AccessibilityInputError";
    this.code = code;
    this.expected = expected;
    this.received = received;
  }
}

function reference(expected: string, received: string): never {
  throw new AccessibilityInputError(expected, received, "SYTUI_CROSS_REFERENCE_INVALID");
}

function accessibilityFailure(cause: unknown): ContractResult<never> {
  const isInput = cause instanceof AccessibilityInputError;
  return contractFailure({
    code: isInput ? cause.code : "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: [isInput ? cause.expected : "a valid accessibility projection"],
    received: [isInput ? cause.received : cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
    remedy: "repair the semantic projection and retry",
    context: contractErrorContext({
      contractId: "accessibility",
      contractRevision: ACCESSIBILITY_REVISION,
    }),
  });
}
