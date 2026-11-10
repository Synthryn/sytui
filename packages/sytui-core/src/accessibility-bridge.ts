import {
  ACCESSIBILITY_REVISION,
  contractErrorContext,
  contractFailure,
  contractSuccess,
  isSemanticRole,
  normalizeJsonValue,
  parseJsonStrict,
  SEMANTIC_ROLE_VALUES,
  serializeCanonicalJson,
  sha256Text,
  validateContractValue,
  type AccessibilitySnapshot,
  type BridgeAction,
  type ContractError,
  type ContractResult,
  type JsonObject,
  type JsonValue,
} from "@sytui/spec";

import { createAccessibilitySnapshot, type AccessibilityProjectionInput } from "./accessibility.ts";

const UINT64_MAX = 18_446_744_073_709_551_615n;
const ACCESSIBILITY_CONTRACT_REVISION = ACCESSIBILITY_REVISION;
const LEGACY_ACCESSIBILITY_CONTRACT_REVISIONS = ["0.2", "0.3", "0.4", "0.5", "0.6", "0.7"] as const;

type LegacyAccessibilityContractRevision = (typeof LEGACY_ACCESSIBILITY_CONTRACT_REVISIONS)[number];

const ACCESSIBILITY_ROLES_02 = new Set(
  [
    "application button chart dialog document grid heading link list listitem log menu menuitem",
    "progressbar region status tab tablist tabpanel textbox tree treeitem",
  ]
    .join(" ")
    .split(" "),
);
const ACCESSIBILITY_ROLES_03 = new Set([...ACCESSIBILITY_ROLES_02, "checkbox"]);
const ACCESSIBILITY_ROLES_04 = new Set(
  [
    "application alert button checkbox chart cell columnheader combobox dialog document form grid",
    "heading link listbox list listitem log menu menuitem option progressbar radio region row separator",
    "status switch tab tablist tabpanel textbox toolbar tree treeitem",
  ]
    .join(" ")
    .split(" "),
);
/** Accessibility 0.8 added these roles; every other current role predates it. */
const ACCESSIBILITY_ROLES_ADDED_08: readonly string[] = [
  "menuitemcheckbox",
  "menuitemradio",
  "alertdialog",
  "navigation",
];
const ACCESSIBILITY_ROLES_07 = new Set<string>(
  SEMANTIC_ROLE_VALUES.filter((role) => !ACCESSIBILITY_ROLES_ADDED_08.includes(role)),
);
const ACCESSIBILITY_ROLES_BY_LEGACY_REVISION: Readonly<
  Record<LegacyAccessibilityContractRevision, ReadonlySet<string>>
> = Object.freeze({
  "0.2": ACCESSIBILITY_ROLES_02,
  "0.3": ACCESSIBILITY_ROLES_03,
  "0.4": ACCESSIBILITY_ROLES_04,
  "0.5": ACCESSIBILITY_ROLES_04,
  "0.6": ACCESSIBILITY_ROLES_07,
  "0.7": ACCESSIBILITY_ROLES_07,
});

const SUPPORTED_ACCESSIBILITY_CONTRACT_REVISIONS = Object.freeze([
  ...LEGACY_ACCESSIBILITY_CONTRACT_REVISIONS,
  ACCESSIBILITY_CONTRACT_REVISION,
]);

export const ACCESSIBILITY_BRIDGE_REVISION = "0.1" as const;
export const ACCESSIBILITY_BRIDGE_FEATURE = "accessibility-bridge" as const;

export type AccessibilityBridgeRevision = typeof ACCESSIBILITY_BRIDGE_REVISION;
export type AccessibilityBridgeState = "cancelled" | "empty" | "ready";

export interface AccessibilityBridgeOptions {
  readonly sessionGeneration: bigint;
}

export interface AccessibilityBridgeProjection {
  readonly kind: "accessibility-bridge";
  readonly bridgeRevision: AccessibilityBridgeRevision;
  readonly projectionEpoch: string;
  readonly projectionIdentity: string;
  readonly snapshot: AccessibilitySnapshot;
}

export interface AccessibilityBridgeSnapshot {
  readonly bridgeRevision: AccessibilityBridgeRevision;
  readonly state: AccessibilityBridgeState;
  readonly sessionGeneration: string;
  readonly projectionEpoch: string | null;
  readonly projectionIdentity: string | null;
  readonly projectionRevision: string | null;
  readonly focusedNodeId: string | null;
}

export interface AccessibilityBridgeSnapshotMessage {
  readonly bridgeRevision: AccessibilityBridgeRevision;
  readonly kind: "snapshot";
  readonly projectionEpoch: string;
  readonly projectionIdentity: string;
  readonly snapshot: AccessibilitySnapshot;
}

export interface AccessibilityBridgeActionMessage {
  readonly bridgeRevision: AccessibilityBridgeRevision;
  readonly kind: "action";
  readonly action: BridgeAction;
  readonly projectionEpoch: string;
  readonly projectionIdentity: string;
}

export interface AccessibilityBridgeResyncMessage {
  readonly bridgeRevision: AccessibilityBridgeRevision;
  readonly kind: "resync";
  readonly sessionGeneration?: string;
}

export type AccessibilityBridgeMessage =
  | AccessibilityBridgeActionMessage
  | AccessibilityBridgeResyncMessage
  | AccessibilityBridgeSnapshotMessage;

export interface AccessibilityBridgeActionReceipt {
  readonly kind: "action-accepted";
  readonly bridgeRevision: AccessibilityBridgeRevision;
  readonly action: BridgeAction;
  readonly projectionEpoch: string;
  readonly projectionIdentity: string;
  readonly sessionGeneration: string;
  readonly revision: string;
  readonly focusedNodeId: string | null;
}

export type AccessibilityBridgeReceiveResult =
  | AccessibilityBridgeActionReceipt
  | AccessibilityBridgeProjection;

export type AccessibilityBridgeErrorCode =
  | "SYTUI_ACCESSIBILITY_BRIDGE_CLOSED"
  | "SYTUI_ACCESSIBILITY_BRIDGE_INVALID_GENERATION";

export class AccessibilityBridgeError extends Error {
  readonly code: AccessibilityBridgeErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: AccessibilityBridgeErrorCode, received: string) {
    super(`${code}: ${received}`);
    this.name = "AccessibilityBridgeError";
    this.code = code;
    this.expected = "a valid optional accessibility bridge state";
    this.received = received;
    this.remedy = "repair the bridge configuration or continue without the optional feature";
  }
}

export class AccessibilityBridgeConfigurationError extends AccessibilityBridgeError {
  constructor(received: string) {
    super("SYTUI_ACCESSIBILITY_BRIDGE_INVALID_GENERATION", received);
    this.name = "AccessibilityBridgeConfigurationError";
  }
}

/** Versioned, native-free semantic projection for an optional cooperating host. */
export class AccessibilityBridge {
  readonly #sessionGeneration: string;
  #projection: AccessibilitySnapshot | null = null;
  #projectionEpoch = 0n;
  #projectionIdentity: string | null = null;
  #cancelled = false;

  constructor(options: AccessibilityBridgeOptions | bigint) {
    const generation = typeof options === "bigint" ? options : options.sessionGeneration;
    this.#sessionGeneration = validateGeneration(generation);
  }

  get projection(): AccessibilitySnapshot | null {
    return this.#projection;
  }

  get snapshot(): AccessibilityBridgeSnapshot {
    return Object.freeze({
      bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
      state: this.#cancelled ? "cancelled" : this.#projection === null ? "empty" : "ready",
      sessionGeneration: this.#sessionGeneration,
      projectionEpoch: this.#projection === null ? null : this.#projectionEpoch.toString(),
      projectionIdentity: this.#projectionIdentity,
      projectionRevision: this.#projection?.revision ?? null,
      focusedNodeId: this.#projection?.focusedNodeId ?? null,
    });
  }

  publish(input: AccessibilityProjectionInput): ContractResult<AccessibilityBridgeProjection> {
    if (this.#cancelled) return unavailable("publish after bridge cancellation");
    if (String(input.sessionGeneration) !== this.#sessionGeneration) {
      return staleGeneration(input.sessionGeneration, this.#sessionGeneration);
    }
    const result = createAccessibilitySnapshot(input);
    if (!result.ok) return result;
    const identity = projectionIdentity(result.value);
    if (this.#projection !== null) {
      const candidateRevision = BigInt(result.value.revision);
      const currentRevision = BigInt(this.#projection.revision);
      if (
        candidateRevision < currentRevision ||
        (candidateRevision === currentRevision && !result.value.fullResync)
      ) {
        return staleRevision(result.value.revision, this.#projection.revision);
      }
      if (candidateRevision === currentRevision && identity !== this.#projectionIdentity) {
        this.#projectionEpoch += 1n;
      }
    } else {
      this.#projectionEpoch = 1n;
    }
    this.#projectionIdentity = identity;
    this.#projection = result.value;
    return contractSuccess(makeProjection(result.value, identity, this.#projectionEpoch));
  }

  requestResync(): ContractResult<AccessibilityBridgeProjection> {
    if (this.#cancelled) return unavailable("request resync after bridge cancellation");
    if (this.#projection === null) return unavailable("request resync before a projection");
    const identity = this.#projectionIdentity;
    if (identity === null || this.#projectionEpoch === 0n) {
      return unavailable("request resync without a projection identity");
    }
    const snapshot = Object.freeze({ ...this.#projection, fullResync: true });
    this.#projection = snapshot;
    return contractSuccess(makeProjection(snapshot, identity, this.#projectionEpoch));
  }

  receive(message: AccessibilityBridgeMessage): ContractResult<AccessibilityBridgeReceiveResult> {
    if (this.#cancelled) return unavailable("receive after bridge cancellation");
    if (message.bridgeRevision !== ACCESSIBILITY_BRIDGE_REVISION) {
      return malformedMessage();
    }
    if (message.kind === "action") {
      return this.acceptAction({
        action: message.action,
        projectionEpoch: message.projectionEpoch,
        projectionIdentity: message.projectionIdentity,
      });
    }
    if (message.kind === "resync") {
      if (
        message.sessionGeneration !== undefined &&
        !isCanonicalUint64(message.sessionGeneration)
      ) {
        return malformedResyncGeneration();
      }
      if (
        message.sessionGeneration !== undefined &&
        message.sessionGeneration !== this.#sessionGeneration
      ) {
        return staleGeneration(message.sessionGeneration, this.#sessionGeneration);
      }
      return this.requestResync();
    }
    return malformedMessage();
  }

  acceptAction(message: unknown): ContractResult<AccessibilityBridgeActionReceipt> {
    if (this.#cancelled) return unavailable("accept action after bridge cancellation");
    const parsed = parseAccessibilityBridgeActionEnvelope(message);
    if (!parsed.ok) return parsed;
    const projection = this.#projection;
    if (projection === null) return unavailable("accept action before a projection");
    const action = parsed.value.action;
    if (action.sessionGeneration !== this.#sessionGeneration) {
      return staleGeneration(action.sessionGeneration, this.#sessionGeneration);
    }
    if (action.revision !== projection.revision) {
      return staleRevision(action.revision, projection.revision);
    }
    if (
      parsed.value.projectionEpoch !== this.#projectionEpoch.toString() ||
      parsed.value.projectionIdentity !== this.#projectionIdentity
    ) {
      return staleProjection();
    }
    const node = projection.nodes.find((candidate) => candidate.id === action.nodeId);
    if (node === undefined) return crossReference("a projected accessibility node", action.nodeId);
    if (node.state.disabled) return crossReference("an enabled accessibility node", action.nodeId);
    if (!node.actions.includes(action.action)) return undeclaredAction(action.action);
    if (action.action === "set-value" && action.value === null) {
      return crossReference("a non-null set-value action", "null");
    }
    return contractSuccess(
      Object.freeze({
        kind: "action-accepted" as const,
        bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
        action,
        projectionEpoch: parsed.value.projectionEpoch,
        projectionIdentity: parsed.value.projectionIdentity,
        sessionGeneration: action.sessionGeneration,
        revision: action.revision,
        focusedNodeId: projection.focusedNodeId,
      }),
    );
  }

  cancel(): void {
    if (this.#cancelled) return;
    this.#cancelled = true;
    this.#projection = null;
    this.#projectionEpoch = 0n;
    this.#projectionIdentity = null;
  }

  close(): void {
    this.cancel();
  }
}

export function createAccessibilityBridge(
  options: AccessibilityBridgeOptions | bigint,
): AccessibilityBridge {
  return new AccessibilityBridge(options);
}

export function parseAccessibilityBridgeAction(message: unknown): ContractResult<BridgeAction> {
  const parsed =
    typeof message === "string" ? parseJsonStrict(message) : normalizeJsonValue(message);
  if (!parsed.ok) return failureFromError(parsed.error);
  const compatible = upgradeAccessibilityContractRevision(parsed.value, "BridgeAction");
  if (compatible === null) {
    return unsupportedAccessibilityRevision(parsed.value) ?? malformedAction();
  }
  const validated = validateContractValue("BridgeAction", compatible);
  if (!validated.ok) return failureFromError(validated.error);
  const action = bridgeActionValue(validated.value);
  return action === null ? malformedAction() : contractSuccess(action);
}

export function decodeAccessibilityBridgeMessage(
  message: unknown,
): ContractResult<AccessibilityBridgeMessage> {
  const parsed =
    typeof message === "string" ? parseJsonStrict(message) : normalizeJsonValue(message);
  if (!parsed.ok) return failureFromError(parsed.error);
  if (!isJsonObject(parsed.value)) return malformedMessage();
  const value = parsed.value;
  if (value.bridgeRevision !== ACCESSIBILITY_BRIDGE_REVISION) return malformedMessage();
  if (value.kind === "action") {
    if (
      !hasOnlyKeys(value, [
        "action",
        "bridgeRevision",
        "kind",
        "projectionEpoch",
        "projectionIdentity",
      ])
    )
      return malformedMessage();
    if (
      !isCanonicalUint64(value.projectionEpoch) ||
      !isProjectionIdentity(value.projectionIdentity)
    ) {
      return malformedMessage();
    }
    const action = parseAccessibilityBridgeAction(value.action);
    if (!action.ok) return failureFromError(action.error);
    return contractSuccess(
      Object.freeze({
        bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
        kind: "action",
        action: action.value,
        projectionEpoch: value.projectionEpoch,
        projectionIdentity: value.projectionIdentity,
      }),
    );
  }
  if (value.kind === "resync") {
    if (!hasOnlyKeys(value, ["bridgeRevision", "kind", "sessionGeneration"]))
      return malformedMessage();
    if (value.sessionGeneration !== undefined && typeof value.sessionGeneration !== "string") {
      return malformedMessage();
    }
    if (value.sessionGeneration !== undefined && !isCanonicalUint64(value.sessionGeneration)) {
      return malformedResyncGeneration();
    }
    return contractSuccess(
      Object.freeze({
        bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
        kind: "resync",
        ...(value.sessionGeneration === undefined
          ? {}
          : { sessionGeneration: value.sessionGeneration }),
      }),
    );
  }
  if (value.kind === "snapshot") {
    if (
      !hasOnlyKeys(value, [
        "bridgeRevision",
        "kind",
        "projectionEpoch",
        "projectionIdentity",
        "snapshot",
      ])
    )
      return malformedMessage();
    if (
      !isCanonicalUint64(value.projectionEpoch) ||
      !isProjectionIdentity(value.projectionIdentity)
    ) {
      return malformedMessage();
    }
    const compatible = upgradeAccessibilityContractRevision(
      value.snapshot,
      "AccessibilitySnapshot",
    );
    if (compatible === null) {
      return unsupportedAccessibilityRevision(value.snapshot) ?? malformedMessage();
    }
    const snapshot = validateContractValue("AccessibilitySnapshot", compatible);
    if (!snapshot.ok) return failureFromError(snapshot.error);
    if (!isAccessibilitySnapshot(snapshot.value)) return malformedMessage();
    return contractSuccess(
      Object.freeze({
        bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
        kind: "snapshot",
        projectionEpoch: value.projectionEpoch,
        projectionIdentity: value.projectionIdentity,
        snapshot: snapshot.value,
      }),
    );
  }
  return malformedMessage();
}

export function encodeAccessibilityBridgeMessage(
  message: AccessibilityBridgeMessage,
): ContractResult<string> {
  const normalized = normalizeJsonValue(message);
  if (!normalized.ok) return failureFromError(normalized.error);
  const decoded = decodeAccessibilityBridgeMessage(normalized.value);
  if (!decoded.ok) return decoded;
  try {
    return contractSuccess(serializeCanonicalJson(normalized.value));
  } catch (cause: unknown) {
    return contractFailure({
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "invalid-input",
      operation: "value.canonicalize",
      expected: ["a serializable accessibility bridge message"],
      received: [cause instanceof Error ? `<${cause.name}>` : "<unknown>"],
      remedy: "send a bounded versioned accessibility bridge message",
      context: contractErrorContext({
        contractId: "accessibility",
        contractRevision: ACCESSIBILITY_CONTRACT_REVISION,
      }),
    });
  }
}

function makeProjection(
  snapshot: AccessibilitySnapshot,
  identity: string,
  epoch: bigint,
): AccessibilityBridgeProjection {
  return Object.freeze({
    kind: "accessibility-bridge" as const,
    bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
    projectionEpoch: epoch.toString(),
    projectionIdentity: identity,
    snapshot,
  });
}

function projectionIdentity(snapshot: AccessibilitySnapshot): string {
  const identitySnapshot = Object.freeze({
    spec: snapshot.spec,
    sessionGeneration: snapshot.sessionGeneration,
    revision: snapshot.revision,
    focusedNodeId: snapshot.focusedNodeId,
    nodes: snapshot.nodes,
    textualProjection: snapshot.textualProjection,
    liveUpdates: snapshot.liveUpdates,
    fullResync: false,
  });
  const normalized = normalizeJsonValue(identitySnapshot);
  if (!normalized.ok) throw new Error("validated accessibility projection failed normalization");
  return sha256Text(serializeCanonicalJson(normalized.value));
}

function parseAccessibilityBridgeActionEnvelope(message: unknown): ContractResult<
  Readonly<{
    readonly action: BridgeAction;
    readonly projectionEpoch: string;
    readonly projectionIdentity: string;
  }>
> {
  const normalized = normalizeJsonValue(message);
  if (!normalized.ok || !isJsonObject(normalized.value)) return malformedAction();
  if (
    !hasOnlyKeys(normalized.value, ["action", "projectionEpoch", "projectionIdentity"]) ||
    !isCanonicalUint64(normalized.value.projectionEpoch) ||
    !isProjectionIdentity(normalized.value.projectionIdentity)
  ) {
    return malformedAction();
  }
  const action = parseAccessibilityBridgeAction(normalized.value.action);
  if (!action.ok) return failureFromError(action.error);
  return contractSuccess(
    Object.freeze({
      action: action.value,
      projectionEpoch: normalized.value.projectionEpoch,
      projectionIdentity: normalized.value.projectionIdentity,
    }),
  );
}

function bridgeActionValue(value: JsonValue): BridgeAction | null {
  if (!isJsonObject(value) || !isJsonObject(value.spec)) return null;
  const spec = value.spec;
  if (
    spec.contractId !== "accessibility" ||
    spec.revision !== ACCESSIBILITY_CONTRACT_REVISION ||
    typeof value.sessionGeneration !== "string" ||
    typeof value.revision !== "string" ||
    typeof value.nodeId !== "string" ||
    typeof value.action !== "string" ||
    !isBridgeAction(value.action) ||
    (value.value !== null && typeof value.value !== "string")
  ) {
    return null;
  }
  return Object.freeze({
    spec: Object.freeze({ contractId: "accessibility", revision: ACCESSIBILITY_CONTRACT_REVISION }),
    sessionGeneration: value.sessionGeneration,
    revision: value.revision,
    nodeId: value.nodeId,
    action: value.action,
    value: value.value,
  });
}

function upgradeAccessibilityContractRevision(
  value: JsonValue,
  schemaId: "AccessibilitySnapshot" | "BridgeAction",
): JsonValue | null {
  if (!isJsonObject(value) || !isJsonObject(value.spec)) return null;
  if (value.spec.contractId !== "accessibility") return null;
  if (value.spec.revision === ACCESSIBILITY_CONTRACT_REVISION) return value;
  if (!isLegacyAccessibilityContractRevision(value.spec.revision)) return null;
  if (!hasLegacyAccessibilityRoles(value.nodes, value.spec.revision)) return null;
  if (!hasLegacySemanticState(value.nodes, value.spec.revision)) return null;
  if (value.spec.revision === "0.4") {
    if (!hasOnlyKeys(value.spec, ["contractId", "revision"])) return null;
    if (schemaId === "BridgeAction") {
      if (
        !hasOnlyKeys(value, ["spec", "sessionGeneration", "revision", "nodeId", "action", "value"])
      ) {
        return null;
      }
      return Object.freeze({
        spec: Object.freeze({
          contractId: "accessibility",
          revision: ACCESSIBILITY_CONTRACT_REVISION,
        }),
        sessionGeneration: value.sessionGeneration,
        revision: value.revision,
        nodeId: value.nodeId,
        action: value.action,
        value: value.value,
      });
    }
    if (
      !hasOnlyKeys(value, [
        "spec",
        "sessionGeneration",
        "revision",
        "focusedNodeId",
        "nodes",
        "textualProjection",
        "liveUpdates",
        "fullResync",
      ])
    ) {
      return null;
    }
    return Object.freeze({
      spec: Object.freeze({
        contractId: "accessibility",
        revision: ACCESSIBILITY_CONTRACT_REVISION,
      }),
      sessionGeneration: value.sessionGeneration,
      revision: value.revision,
      focusedNodeId: value.focusedNodeId,
      nodes: value.nodes,
      textualProjection: value.textualProjection,
      liveUpdates: value.liveUpdates,
      fullResync: value.fullResync,
    });
  }
  return Object.freeze({
    ...value,
    spec: Object.freeze({ contractId: "accessibility", revision: ACCESSIBILITY_CONTRACT_REVISION }),
  });
}

function isLegacyAccessibilityContractRevision(
  value: JsonValue,
): value is LegacyAccessibilityContractRevision {
  return LEGACY_ACCESSIBILITY_CONTRACT_REVISIONS.some((revision) => revision === value);
}

function unsupportedAccessibilityRevision(value: JsonValue): ContractResult<never> | null {
  if (!isJsonObject(value) || !isJsonObject(value.spec)) return null;
  const revision = value.spec.revision;
  if (
    value.spec.contractId !== "accessibility" ||
    typeof revision !== "string" ||
    SUPPORTED_ACCESSIBILITY_CONTRACT_REVISIONS.some((supported) => supported === revision)
  ) {
    return null;
  }
  return contractFailure({
    code: "SYTUI_CONTRACT_REVISION_UNSUPPORTED",
    class: "contract-mismatch",
    operation: "compatibility.negotiate",
    expected: [
      `accessibility contract revision ${SUPPORTED_ACCESSIBILITY_CONTRACT_REVISIONS.join(", ")}`,
    ],
    received: [revision],
    remedy: `send accessibility contract ${ACCESSIBILITY_CONTRACT_REVISION} or a supported legacy revision`,
    retryability: "after-correction",
    terminalOutcome: "rejected",
    context: contractErrorContext({
      contractId: "accessibility",
      contractRevision: ACCESSIBILITY_CONTRACT_REVISION,
    }),
  });
}

function hasLegacyAccessibilityRoles(
  nodes: JsonValue | undefined,
  revision: LegacyAccessibilityContractRevision,
): boolean {
  if (!Array.isArray(nodes)) return true;
  const roles = ACCESSIBILITY_ROLES_BY_LEGACY_REVISION[revision];
  return nodes.every(
    (node) => isJsonObject(node) && isSemanticRole(node.role) && roles.has(node.role),
  );
}

/** Accessibility 0.7 added `mixed` checked and the pressed, invalid, readOnly and required state keys. */
const STATE_KEYS_ADDED_07 = Object.freeze(["invalid", "pressed", "readOnly", "required"]);
/** Accessibility 0.8 added these state keys. */
const STATE_KEYS_ADDED_08 = Object.freeze([
  "activeDescendant",
  "current",
  "level",
  "modal",
  "multiselectable",
  "orientation",
  "posInSet",
  "setSize",
  "sort",
]);

function hasLegacySemanticState(
  nodes: JsonValue | undefined,
  revision: LegacyAccessibilityContractRevision,
): boolean {
  if (!Array.isArray(nodes)) return true;
  const has07 = revision === "0.7";
  const forbidden = has07 ? STATE_KEYS_ADDED_08 : [...STATE_KEYS_ADDED_07, ...STATE_KEYS_ADDED_08];
  return nodes.every((node) => {
    if (!isJsonObject(node)) return true;
    const state = node.state;
    if (!isJsonObject(state)) return true;
    return (has07 || state.checked !== "mixed") && forbidden.every((key) => !(key in state));
  });
}

function isAccessibilitySnapshot(value: unknown): value is AccessibilitySnapshot {
  if (!isJsonObject(value) || !isJsonObject(value.spec)) return false;
  return (
    value.spec.contractId === "accessibility" &&
    value.spec.revision === ACCESSIBILITY_CONTRACT_REVISION &&
    typeof value.sessionGeneration === "string" &&
    typeof value.revision === "string" &&
    (value.focusedNodeId === null || typeof value.focusedNodeId === "string") &&
    Array.isArray(value.nodes) &&
    Array.isArray(value.textualProjection) &&
    Array.isArray(value.liveUpdates) &&
    typeof value.fullResync === "boolean"
  );
}

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(value: JsonObject, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}

function isBridgeAction(value: string): value is BridgeAction["action"] {
  return (
    value === "activate" ||
    value === "decrement" ||
    value === "focus" ||
    value === "increment" ||
    value === "set-value"
  );
}

function isCanonicalUint64(value: unknown): value is string {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,19})$/u.test(value)) return false;
  return BigInt(value) <= UINT64_MAX;
}

function isProjectionIdentity(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
}

function validateGeneration(value: bigint): string {
  if (typeof value !== "bigint" || value < 0n || value > UINT64_MAX) {
    throw new AccessibilityBridgeConfigurationError(
      typeof value === "bigint" ? "out-of-range generation" : "non-bigint generation",
    );
  }
  return String(value);
}

function staleGeneration<Value>(received: unknown, expected: string): ContractResult<Value> {
  return contractFailure({
    code: "SYTUI_STALE_GENERATION",
    class: "stale-generation",
    operation: "schema.validate",
    expected: [`session generation ${expected}`],
    received: [typeof received === "bigint" ? String(received) : "<message generation>"],
    remedy: "discard the stale message and request a full accessibility resync",
    retryability: "never",
    context: contractErrorContext({
      contractId: "accessibility",
      contractRevision: ACCESSIBILITY_CONTRACT_REVISION,
    }),
  });
}

function staleRevision<Value>(received: string, expected: string): ContractResult<Value> {
  return contractFailure({
    code: "SYTUI_BASE_REVISION_MISMATCH",
    class: "contract-mismatch",
    operation: "schema.validate",
    expected: [`current accessibility revision ${expected}`],
    received: [received],
    remedy: "discard the stale action and request a full accessibility resync",
    context: contractErrorContext({
      contractId: "accessibility",
      contractRevision: ACCESSIBILITY_CONTRACT_REVISION,
    }),
  });
}

function staleProjection<Value>(): ContractResult<Value> {
  return contractFailure({
    code: "SYTUI_BASE_REVISION_MISMATCH",
    class: "contract-mismatch",
    operation: "schema.validate",
    expected: ["the current accessibility projection identity and epoch"],
    received: ["<superseded accessibility projection>"],
    remedy: "discard the superseded action and request a full accessibility resync",
    retryability: "never",
    context: contractErrorContext({
      contractId: "accessibility",
      contractRevision: ACCESSIBILITY_CONTRACT_REVISION,
    }),
  });
}

function crossReference<Value>(expected: string, received: string): ContractResult<Value> {
  return contractFailure({
    code: "SYTUI_CROSS_REFERENCE_INVALID",
    class: "invalid-input",
    operation: "schema.validate",
    expected: [expected],
    received: [received],
    remedy: "use a node and action from the current accessibility projection",
    context: contractErrorContext({
      contractId: "accessibility",
      contractRevision: ACCESSIBILITY_CONTRACT_REVISION,
    }),
  });
}

function undeclaredAction<Value>(action: string): ContractResult<Value> {
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: ["an action declared by the projected accessibility node"],
    received: [action],
    remedy: "refresh the projection before sending the native action",
    context: contractErrorContext({
      contractId: "accessibility",
      contractRevision: ACCESSIBILITY_CONTRACT_REVISION,
    }),
  });
}

function unavailable<Value>(received: string): ContractResult<Value> {
  return contractFailure({
    code: "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
    class: "unavailable-capability",
    operation: "schema.validate",
    expected: ["an active optional accessibility bridge"],
    received: [received],
    remedy: "enable a cooperating native host or continue without accessibility actions",
    terminalOutcome: "unavailable",
    context: contractErrorContext({
      contractId: "accessibility",
      contractRevision: ACCESSIBILITY_CONTRACT_REVISION,
    }),
  });
}

function malformedAction(): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_SCHEMA_VALIDATION_FAILED",
    class: "invalid-input",
    operation: "schema.validate",
    expected: ["a closed accessibility BridgeAction"],
    received: ["<malformed BridgeAction>"],
    remedy: "send every declared BridgeAction field with its versioned value",
    context: contractErrorContext({
      contractId: "accessibility",
      contractRevision: ACCESSIBILITY_CONTRACT_REVISION,
    }),
  });
}

function malformedMessage(): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    class: "invalid-input",
    operation: "boundary.parse",
    expected: ["a closed versioned accessibility bridge message"],
    received: ["<malformed bridge message>"],
    remedy: "send one action, snapshot, or resync message for bridge revision 0.1",
    context: contractErrorContext({
      contractId: "accessibility",
      contractRevision: ACCESSIBILITY_CONTRACT_REVISION,
    }),
  });
}

function malformedResyncGeneration(): ContractResult<never> {
  return contractFailure({
    code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
    class: "invalid-input",
    operation: "boundary.parse",
    expected: ["a canonical unsigned 64-bit resync session generation"],
    received: ["<malformed resync session generation>"],
    remedy: "send a decimal session generation from 0 through 18446744073709551615",
    context: contractErrorContext({
      contractId: "accessibility",
      contractRevision: ACCESSIBILITY_CONTRACT_REVISION,
    }),
  });
}

function failureFromError<Value>(error: ContractError): ContractResult<Value> {
  return Object.freeze({ ok: false, error });
}
