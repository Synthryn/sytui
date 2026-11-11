import {
  ACCESSIBILITY_REVISION,
  contractErrorContext,
  contractFailure,
  isSemanticRole,
  SEMANTIC_ROLE_VALUES,
  type ContractResult,
  type JsonObject,
  type JsonValue,
} from "../spec/index.ts";

export const ACCESSIBILITY_CONTRACT_REVISION = ACCESSIBILITY_REVISION;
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

export function upgradeAccessibilityContractRevision(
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

export function unsupportedAccessibilityRevision(value: JsonValue): ContractResult<never> | null {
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

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hasOnlyKeys(value: JsonObject, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && actual.every((key) => keys.includes(key));
}
