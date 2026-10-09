import {
  UINT64_CANONICAL_PATTERN,
  SHA256_PATTERN,
  array,
  deepFreeze,
  document,
  enumeration,
  literal,
  nullable,
  object,
  reference,
  string,
} from "./schema-builders.ts";
import type { JsonSchemaDocument, JsonSchemaMap, JsonSchemaNode } from "./schema-types.ts";

export const MAX_MODAL_FOCUS_SCOPES = 256;
export const MAX_MODAL_FOCUS_REFERENCES = 65_536;
// Published responses define the largest closed modal-focus object shape.
export const MAX_MODAL_FOCUS_OBJECT_PROPERTIES = 11;
const ASCII_ID_PATTERN = "^[\\x21-\\x7e]+$";

export const MODAL_FOCUS_ENTRYPOINTS = [
  "ModalFocusRequest",
  "ModalFocusPrepared",
  "ModalFocusPublished",
  "ModalFocusError",
  "ModalFocusControlResult",
] as const;

export type ModalFocusEntrypoint = (typeof MODAL_FOCUS_ENTRYPOINTS)[number];

const OPAQUE_ID = string({ minLength: 1, maxLength: 128, pattern: ASCII_ID_PATTERN });
const UINT64 = string({ minLength: 1, maxLength: 20, pattern: UINT64_CANONICAL_PATTERN });
const DIGEST = string({ minLength: 64, maxLength: 64, pattern: SHA256_PATTERN });
const NODE_IDENTITY = object({ generation: reference("U64"), nodeId: reference("U64") });
const NODE_OR_NULL = nullable(reference("NodeIdentity"));

const MODAL_FOCUS_ERROR_REMEDIES = {
  busy: "retry-after-native-idle",
  cancelled: "retry-new-request",
  "invalid-input": "repair-complete-graph",
  "limit-exceeded": "reduce-policy-size",
  "native-failure": "recreate-native-owner",
  "provider-unavailable": "attach-compatible-native-provider",
  "receipt-mismatch": "recover-exact-published-receipt",
  "revision-mismatch": "use-exact-contract-revisions",
  "stale-witness": "refresh-scene-witness",
  "unknown-ticket": "retain-ticket-until-acknowledged",
} as const;

const MODAL_FOCUS_ERROR = {
  oneOf: Object.entries(MODAL_FOCUS_ERROR_REMEDIES).map(([code, remedy]) =>
    object({
      code: literal(code),
      identity: reference("Identity"),
      kind: literal("error"),
      remedy: literal(remedy),
      requestId: reference("OpaqueId"),
      ticketId: nullable(reference("OpaqueId")),
      witness: reference("Witness"),
    }),
  ),
} satisfies JsonSchemaNode;

function responseVariant(
  kind: "prepared" | "published",
  operation: "push" | "pop" | "replace",
): JsonSchemaNode {
  const properties: JsonSchemaMap = {
    identity: reference("Identity"),
    kind: literal(kind),
    mirror: reference("Mirror"),
    nextPolicyRevision: reference("U64"),
    operation: literal(operation),
    receiptDigest: reference("Digest"),
    requestId: reference("OpaqueId"),
    returnValue: operation === "replace" ? reference("BooleanReturn") : reference("NodeReturn"),
    ticketId: reference("OpaqueId"),
    witness: reference("Witness"),
    ...(kind === "published" ? { publishedSceneRevision: reference("U64") } : {}),
  };
  return object(properties);
}

const MODAL_FOCUS_DEFINITIONS: JsonSchemaMap = {
  CapturedInvoker: {
    oneOf: [
      object({
        node: reference("NodeIdentity"),
        provenance: enumeration("argument-explicit", "scope-explicit"),
      }),
      object({ node: NODE_OR_NULL, provenance: literal("focus-implicit") }),
      object({ node: literal(null), provenance: enumeration("argument-null", "scope-null") }),
    ],
  },
  Digest: DIGEST,
  Graph: object({
    rootScopeId: reference("OpaqueId"),
    scopes: array(reference("Scope"), { maxItems: MAX_MODAL_FOCUS_SCOPES }),
  }),
  Identity: object({
    coreRevision: literal("0.13"),
    featureId: literal("modal-focus-policy"),
    featureRevision: literal("0.1"),
    nativeRevision: literal("0.8"),
  }),
  Invoker: {
    oneOf: [
      object({ kind: literal("implicit") }),
      object({ kind: literal("none") }),
      object({ kind: literal("explicit"), node: reference("NodeIdentity") }),
    ],
  },
  Mirror: object({
    activeScopeId: reference("OpaqueId"),
    escapeIds: array(reference("OpaqueId"), { maxItems: MAX_MODAL_FOCUS_REFERENCES }),
    focusedNode: NODE_OR_NULL,
    graph: reference("Graph"),
    modalStack: array(reference("ModalEntry"), { maxItems: MAX_MODAL_FOCUS_SCOPES }),
    selectedNodes: array(reference("NodeIdentity"), { maxItems: MAX_MODAL_FOCUS_REFERENCES }),
  }),
  ModalEntry: object({
    invoker: reference("CapturedInvoker"),
    scopeId: reference("OpaqueId"),
  }),
  ModalFocusControlResult: {
    oneOf: [
      object({
        identity: reference("Identity"),
        kind: literal("cancelled"),
        reason: enumeration("deadline", "caller", "disposed", "native-failure"),
        requestId: reference("OpaqueId"),
        ticketId: reference("OpaqueId"),
        witness: reference("Witness"),
      }),
      object({
        identity: reference("Identity"),
        kind: literal("acknowledged"),
        receiptDigest: reference("Digest"),
        requestId: reference("OpaqueId"),
        ticketId: reference("OpaqueId"),
        witness: reference("Witness"),
      }),
      reference("ModalFocusPublished"),
      reference("ModalFocusError"),
    ],
  },
  ModalFocusError: MODAL_FOCUS_ERROR,
  ModalFocusPrepared: {
    oneOf: [
      responseVariant("prepared", "replace"),
      responseVariant("prepared", "push"),
      responseVariant("prepared", "pop"),
    ],
  },
  ModalFocusPublished: {
    oneOf: [
      responseVariant("published", "replace"),
      responseVariant("published", "push"),
      responseVariant("published", "pop"),
    ],
  },
  ModalFocusRequest: {
    oneOf: [
      object({
        graph: reference("Graph"),
        identity: reference("Identity"),
        operation: literal("replace"),
        requestId: reference("OpaqueId"),
        witness: reference("Witness"),
      }),
      object(
        {
          identity: reference("Identity"),
          invoker: reference("Invoker"),
          operation: literal("push"),
          requestId: reference("OpaqueId"),
          scopeId: reference("OpaqueId"),
          witness: reference("Witness"),
        },
        ["identity", "operation", "requestId", "scopeId", "witness"],
      ),
      object({
        identity: reference("Identity"),
        operation: literal("pop"),
        requestId: reference("OpaqueId"),
        witness: reference("Witness"),
      }),
      object({
        identity: reference("Identity"),
        operation: literal("cancel"),
        requestId: reference("OpaqueId"),
        ticketId: reference("OpaqueId"),
        witness: reference("Witness"),
      }),
      object({
        identity: reference("Identity"),
        operation: literal("recover"),
        requestId: reference("OpaqueId"),
        ticketId: reference("OpaqueId"),
        witness: reference("Witness"),
      }),
      object({
        identity: reference("Identity"),
        operation: literal("acknowledge"),
        receiptDigest: reference("Digest"),
        requestId: reference("OpaqueId"),
        ticketId: reference("OpaqueId"),
        witness: reference("Witness"),
      }),
    ],
  },
  NodeIdentity: NODE_IDENTITY,
  NodeReturn: object({ kind: literal("node"), value: NODE_OR_NULL }),
  OpaqueId: OPAQUE_ID,
  BooleanReturn: object({ kind: literal("boolean"), value: literal(true) }),
  ReturnValue: { oneOf: [reference("BooleanReturn"), reference("NodeReturn")] },
  Scope: object(
    {
      id: reference("OpaqueId"),
      inert: { type: "boolean" },
      invoker: reference("Invoker"),
      modal: { type: "boolean" },
      nodes: array(reference("NodeIdentity"), { maxItems: MAX_MODAL_FOCUS_REFERENCES }),
      parentId: nullable(reference("OpaqueId")),
    },
    ["id", "inert", "modal", "nodes", "parentId"],
  ),
  U64: UINT64,
  Witness: object({
    ownerGeneration: reference("U64"),
    ownerId: reference("OpaqueId"),
    policyRevision: reference("U64"),
    sceneDigest: reference("Digest"),
    sceneRevision: reference("U64"),
  }),
};

export const MODAL_FOCUS_SCHEMA: JsonSchemaDocument = deepFreeze(
  document(
    "sytui.core-modal-focus-policy-0.1",
    "SyTUI modal focus policy definitions (Core 0.13, Native 0.8 draft)",
    "ModalFocusControlResult",
    MODAL_FOCUS_DEFINITIONS,
    "0.13",
  ),
);
