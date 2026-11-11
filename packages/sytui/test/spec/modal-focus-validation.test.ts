import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

import { sha256CanonicalJson } from "../../src/spec/canonical-hash.ts";
import {
  normalizeJsonValue,
  parseJsonStrict,
  type JsonObject,
  type JsonValue,
} from "../../src/spec/json.ts";
import {
  MODAL_FOCUS_ENTRYPOINTS,
  MODAL_FOCUS_SCHEMA,
  MAX_MODAL_FOCUS_OBJECT_PROPERTIES,
  type ModalFocusEntrypoint,
} from "../../src/spec/schema-modal-focus.ts";
import {
  MAX_MODAL_FOCUS_REFERENCES,
  MAX_MODAL_FOCUS_SCOPES,
  MAX_MODAL_FOCUS_VALUE_BYTES,
  validateModalFocusAdmission,
  validateModalFocusJson,
} from "../../src/spec/validation-modal-focus.ts";
import type { ValidationIssue } from "../../src/spec/validation-shared.ts";

interface Vector {
  readonly name: string;
  readonly entrypoint: ModalFocusEntrypoint;
  readonly value: JsonValue;
}

interface InvalidVector extends Vector {
  readonly schemaValid: boolean;
  readonly rawJson: string;
}

interface InvalidVectorDefinition extends Vector {
  readonly schemaValid: boolean;
  readonly rawJson?: string;
}

const VALID_IDENTITY: JsonObject = {
  coreRevision: "0.13",
  featureId: "modal-focus-policy",
  featureRevision: "0.1",
  nativeRevision: "0.8",
};

const VALID_WITNESS: JsonObject = {
  ownerGeneration: "1",
  ownerId: "owner-A",
  policyRevision: "2",
  sceneDigest: "af97652926f4fc4f9ae2e631a05c2a4015b1f716690242cc679eb50473dfc8f3",
  sceneRevision: "7",
};

const RECEIPT_DIGESTS = {
  push: "0eb7e036ac23827efce3248e1afb5021ca9b848144a6327e0a51dd390695844b",
  replace: "9a4bbaa8343aebe043b364899e8fd6bf243eb4a788b257df2a825953ee6d43e0",
  pop: "68143f666b8e00aae2cdf608fa3387e4e5454a409c4862e173dc21bdd76c9a65",
} as const;

function node(nodeId: string, generation = "1"): JsonObject {
  return { generation, nodeId };
}

function graph(
  overrides: Readonly<{
    readonly rootScopeId?: string;
    readonly rootParentId?: string | null;
    readonly dialogParentId?: string | null;
    readonly duplicateNode?: boolean;
  }> = {},
): JsonObject {
  return {
    rootScopeId: overrides.rootScopeId ?? "root",
    scopes: [
      {
        id: "root",
        inert: false,
        modal: false,
        nodes: [node("1")],
        parentId: overrides.rootParentId ?? null,
      },
      {
        id: "dialog",
        inert: false,
        modal: true,
        nodes: [node(overrides.duplicateNode === true ? "1" : "2")],
        parentId: overrides.dialogParentId === undefined ? "root" : overrides.dialogParentId,
      },
    ],
  };
}

function mirror(
  overrides: Readonly<{
    readonly activeScopeId?: string;
    readonly rootScopeId?: string;
    readonly modalScopeId?: string;
    readonly capturedInvoker?: JsonValue;
    readonly escapeIds?: readonly string[];
  }> = {},
): JsonObject {
  return {
    activeScopeId: overrides.activeScopeId ?? "dialog",
    escapeIds: overrides.escapeIds ?? ["modal:dialog"],
    focusedNode: node("2"),
    graph: graph(overrides.rootScopeId === undefined ? {} : { rootScopeId: overrides.rootScopeId }),
    modalStack: [
      {
        invoker: overrides.capturedInvoker ?? { node: node("1"), provenance: "focus-implicit" },
        scopeId: overrides.modalScopeId ?? "dialog",
      },
    ],
    selectedNodes: [],
  };
}

function request(operation: string, fields: Readonly<Record<string, JsonValue>> = {}): JsonObject {
  return {
    identity: VALID_IDENTITY,
    operation,
    requestId: "request-A",
    witness: VALID_WITNESS,
    ...fields,
  };
}

function returnValue(operation: "push" | "pop" | "replace"): JsonObject {
  if (operation === "replace") return { kind: "boolean", value: true };
  return { kind: "node", value: node(operation === "pop" ? "2" : "1") };
}

function responsePayload(
  operation: "push" | "pop" | "replace",
  mirrorValue: JsonValue,
  fields: Readonly<Record<string, JsonValue>> = {},
): JsonObject {
  return {
    identity: VALID_IDENTITY,
    mirror: mirrorValue,
    nextPolicyRevision: "3",
    operation,
    requestId: "request-A",
    returnValue: returnValue(operation),
    ticketId: "ticket-A",
    witness: VALID_WITNESS,
    ...fields,
  };
}

function prepared(
  operation: "push" | "pop" | "replace",
  mirrorValue = mirror(),
  receiptDigest?: string,
): JsonObject {
  const payload = responsePayload(operation, mirrorValue);
  return {
    ...payload,
    kind: "prepared",
    receiptDigest: receiptDigest ?? sha256CanonicalJson(payload),
  };
}

function published(
  operation: "push" | "pop" | "replace",
  mirrorValue = mirror(),
  fields: Readonly<Record<string, JsonValue>> = {},
  receiptDigest?: string,
): JsonObject {
  const payload = responsePayload(operation, mirrorValue, fields);
  return {
    ...payload,
    kind: "published",
    publishedSceneRevision: "7",
    receiptDigest: receiptDigest ?? sha256CanonicalJson(payload),
  };
}

const ERROR_REMEDIES = {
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

const validVectors: readonly Vector[] = [
  {
    name: "replace request",
    entrypoint: "ModalFocusRequest",
    value: request("replace", { graph: graph() }),
  },
  {
    name: "push request omits the invoker",
    entrypoint: "ModalFocusRequest",
    value: request("push", { scopeId: "dialog" }),
  },
  {
    name: "push request explicitly uses no invoker",
    entrypoint: "ModalFocusRequest",
    value: request("push", { invoker: { kind: "none" }, scopeId: "dialog" }),
  },
  {
    name: "push request uses an explicit invoker",
    entrypoint: "ModalFocusRequest",
    value: request("push", { invoker: { kind: "explicit", node: node("1") }, scopeId: "dialog" }),
  },
  {
    name: "push request captures the focused invoker",
    entrypoint: "ModalFocusRequest",
    value: request("push", { invoker: { kind: "implicit" }, scopeId: "dialog" }),
  },
  { name: "pop request", entrypoint: "ModalFocusRequest", value: request("pop") },
  {
    name: "cancel request",
    entrypoint: "ModalFocusRequest",
    value: request("cancel", { ticketId: "ticket-A" }),
  },
  {
    name: "recover request",
    entrypoint: "ModalFocusRequest",
    value: request("recover", { ticketId: "ticket-A" }),
  },
  {
    name: "acknowledge request",
    entrypoint: "ModalFocusRequest",
    value: request("acknowledge", {
      receiptDigest: "1fafc979915238fe02a69b18798c7cd1868c3f191f8e5f6f979930424c9ade9f",
      ticketId: "ticket-A",
    }),
  },
  {
    name: "prepared push response",
    entrypoint: "ModalFocusPrepared",
    value: prepared("push", mirror(), RECEIPT_DIGESTS.push),
  },
  {
    name: "published push response",
    entrypoint: "ModalFocusPublished",
    value: published("push", mirror(), {}, RECEIPT_DIGESTS.push),
  },
  ...Object.entries(ERROR_REMEDIES).map(([code, remedy]) => ({
    name: `${code} error response`,
    entrypoint: "ModalFocusError" as const,
    value: {
      code,
      identity: VALID_IDENTITY,
      kind: "error",
      remedy,
      requestId: "request-A",
      ticketId: null,
      witness: VALID_WITNESS,
    },
  })),
  {
    name: "published replace response",
    entrypoint: "ModalFocusPublished",
    value: published("replace", mirror(), {}, RECEIPT_DIGESTS.replace),
  },
  {
    name: "published pop response",
    entrypoint: "ModalFocusPublished",
    value: published("pop", mirror(), {}, RECEIPT_DIGESTS.pop),
  },
];

function rawNumericReturn(operation: "1" | "1.0"): string {
  const receiptDigest =
    operation === "1"
      ? "622919b9e475079026f6c3b0e3650314013d27d08bcfba438031b08d54400286"
      : "961e41afebebbd9df67bc9a99b3ab898bc99e61570aee9b3ae2e75d673fddb9c";
  const serialized = JSON.stringify(
    published("replace", mirror(), { returnValue: { kind: "boolean", value: 1 } }, receiptDigest),
  );
  if (serialized === undefined) throw new Error("published test vector did not serialize");
  return operation === "1" ? serialized : serialized.replace('"value":1', '"value":1.0');
}

const invalidVectorDefinitions: readonly InvalidVectorDefinition[] = [
  {
    name: "null-is-not-absence",
    entrypoint: "ModalFocusRequest",
    value: request("push", { invoker: null, scopeId: "dialog" }),
    schemaValid: false,
  },
  {
    name: "frontend-eligibility",
    entrypoint: "ModalFocusRequest",
    value: { ...request("push", { scopeId: "dialog" }), eligible: true },
    schemaValid: false,
  },
  {
    name: "non-ascii-id",
    entrypoint: "ModalFocusRequest",
    value: request("push", { scopeId: "é" }),
    schemaValid: false,
  },
  {
    name: "wrong-revision",
    entrypoint: "ModalFocusRequest",
    value: request("push", {
      scopeId: "dialog",
      identity: { ...VALID_IDENTITY, nativeRevision: "0.7" },
    }),
    schemaValid: false,
  },
  {
    name: "u64-overflow",
    entrypoint: "ModalFocusRequest",
    value: request("push", {
      scopeId: "dialog",
      witness: { ...VALID_WITNESS, policyRevision: "18446744073709551616" },
    }),
    schemaValid: true,
  },
  {
    name: "missing-parent",
    entrypoint: "ModalFocusRequest",
    value: request("replace", { graph: graph({ dialogParentId: "missing" }) }),
    schemaValid: true,
  },
  {
    name: "cycle",
    entrypoint: "ModalFocusRequest",
    value: request("replace", { graph: graph({ rootParentId: "dialog" }) }),
    schemaValid: true,
  },
  {
    name: "duplicate-node",
    entrypoint: "ModalFocusRequest",
    value: request("replace", { graph: graph({ duplicateNode: true }) }),
    schemaValid: true,
  },
  {
    name: "receipt-u64-overflow",
    entrypoint: "ModalFocusPublished",
    value: published(
      "push",
      mirror(),
      { nextPolicyRevision: "18446744073709551616" },
      RECEIPT_DIGESTS.push,
    ),
    schemaValid: true,
  },
  {
    name: "mirror-root-missing",
    entrypoint: "ModalFocusPublished",
    value: published("push", mirror({ rootScopeId: "missing" }), {}, RECEIPT_DIGESTS.push),
    schemaValid: true,
  },
  {
    name: "mirror-active-missing",
    entrypoint: "ModalFocusPublished",
    value: published("push", mirror({ activeScopeId: "missing" }), {}, RECEIPT_DIGESTS.push),
    schemaValid: true,
  },
  {
    name: "mirror-modal-missing",
    entrypoint: "ModalFocusPublished",
    value: published("push", mirror({ modalScopeId: "missing" }), {}, RECEIPT_DIGESTS.push),
    schemaValid: true,
  },
  {
    name: "push-boolean-return",
    entrypoint: "ModalFocusPublished",
    value: published(
      "push",
      mirror(),
      { returnValue: { kind: "boolean", value: false } },
      RECEIPT_DIGESTS.push,
    ),
    schemaValid: false,
  },
  {
    name: "explicit-null-capture",
    entrypoint: "ModalFocusPublished",
    value: published(
      "push",
      mirror({ capturedInvoker: { node: null, provenance: "argument-explicit" } }),
      {},
      RECEIPT_DIGESTS.push,
    ),
    schemaValid: false,
  },
  {
    name: "aggregate-reference-overflow",
    entrypoint: "ModalFocusPublished",
    value: published(
      "push",
      mirror({ escapeIds: Array.from({ length: MAX_MODAL_FOCUS_REFERENCES }, () => "escape") }),
      {},
      RECEIPT_DIGESTS.push,
    ),
    schemaValid: true,
  },
  {
    name: "busy-wrong-remedy",
    entrypoint: "ModalFocusError",
    value: {
      code: "busy",
      identity: VALID_IDENTITY,
      kind: "error",
      remedy: "attach-compatible-native-provider",
      requestId: "request-A",
      ticketId: null,
      witness: VALID_WITNESS,
    },
    schemaValid: false,
  },
  {
    name: "boolean-is-not-integer",
    entrypoint: "ModalFocusPublished",
    value: published(
      "replace",
      mirror(),
      { returnValue: { kind: "boolean", value: 1 } },
      "622919b9e475079026f6c3b0e3650314013d27d08bcfba438031b08d54400286",
    ),
    rawJson: rawNumericReturn("1"),
    schemaValid: false,
  },
  {
    name: "boolean-is-not-float",
    entrypoint: "ModalFocusPublished",
    value: published(
      "replace",
      mirror(),
      { returnValue: { kind: "boolean", value: 1 } },
      "961e41afebebbd9df67bc9a99b3ab898bc99e61570aee9b3ae2e75d673fddb9c",
    ),
    rawJson: rawNumericReturn("1.0"),
    schemaValid: false,
  },
];

const invalidVectors: readonly InvalidVector[] = invalidVectorDefinitions.map((vector) => ({
  ...vector,
  rawJson: vector.rawJson ?? serializeTestJson(vector.value),
}));

function compiledValidator(entrypoint: ModalFocusEntrypoint) {
  const document = { ...MODAL_FOCUS_SCHEMA, $ref: `#/$defs/${entrypoint}` };
  return new Ajv2020({ allErrors: true }).compile(document);
}

const schemaValidators = new Map(
  MODAL_FOCUS_ENTRYPOINTS.map((entrypoint) => [entrypoint, compiledValidator(entrypoint)]),
);

function validatorFor(entrypoint: ModalFocusEntrypoint) {
  const validator = schemaValidators.get(entrypoint);
  if (validator === undefined) throw new Error(`missing schema validator for ${entrypoint}`);
  return validator;
}

function publishedVariantPropertyCounts(): readonly number[] {
  const variants = MODAL_FOCUS_SCHEMA.$defs.ModalFocusPublished.oneOf;
  if (variants === undefined) throw new Error("published response variants are missing");
  return variants.map((variant) => {
    const properties = variant.properties;
    if (properties === undefined) throw new Error("published response properties are missing");
    return Object.keys(properties).length;
  });
}

function serializeTestJson(value: JsonValue): string {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("test vector did not serialize");
  return serialized;
}

function requireValidationIssue(value: ValidationIssue | null): ValidationIssue {
  if (value === null) throw new Error("expected modal-focus validation to reject the candidate");
  return value;
}

function scopeGraph(scopeCount: number): JsonObject {
  return {
    rootScopeId: "scope-0",
    scopes: Array.from({ length: scopeCount }, (_, index) => ({
      id: `scope-${index}`,
      inert: false,
      modal: false,
      nodes: [],
      parentId: index === 0 ? null : `scope-${index - 1}`,
    })),
  };
}

describe("modal focus schema and bounded admission", () => {
  it("keeps each closed staged entrypoint under the installed 2020-12 validator", () => {
    expect(MODAL_FOCUS_SCHEMA.$ref).toBe("#/$defs/ModalFocusControlResult");
    expect(MODAL_FOCUS_ENTRYPOINTS).toEqual([
      "ModalFocusRequest",
      "ModalFocusPrepared",
      "ModalFocusPublished",
      "ModalFocusError",
      "ModalFocusControlResult",
    ]);
    expect(Object.isFrozen(MODAL_FOCUS_SCHEMA)).toBe(true);
    for (const entrypoint of MODAL_FOCUS_ENTRYPOINTS) {
      expect(MODAL_FOCUS_SCHEMA.$defs[entrypoint]).toBeDefined();
      expect(compiledValidator(entrypoint)).toBeDefined();
    }
    expect(publishedVariantPropertyCounts()).toEqual([
      MAX_MODAL_FOCUS_OBJECT_PROPERTIES,
      MAX_MODAL_FOCUS_OBJECT_PROPERTIES,
      MAX_MODAL_FOCUS_OBJECT_PROPERTIES,
    ]);
  });

  it.each(validVectors)("admits canonical valid vector: $name", (vector) => {
    expect(validatorFor(vector.entrypoint)(vector.value)).toBe(true);
    expect(validateModalFocusAdmission(vector.entrypoint, vector.value)).toBeNull();
  });

  it.each(invalidVectors)("rejects canonical invalid vector: $name", (vector) => {
    const candidate = requireParsedJson(vector.rawJson);
    expect(
      validatorFor(vector.entrypoint)(candidate),
      "the installed JSON Schema validator must evaluate every canonical vector",
    ).toBe(vector.schemaValid);
    expect(validateModalFocusAdmission(vector.entrypoint, candidate)).not.toBeNull();
    expect(validateModalFocusJson(vector.entrypoint, vector.rawJson)).not.toBeNull();
  });

  it("keeps null distinct from absence in invoker provenance", () => {
    expect(
      validateModalFocusAdmission(
        "ModalFocusPublished",
        published("push", mirror({ capturedInvoker: { node: null, provenance: "scope-null" } })),
      ),
    ).toBeNull();
    expect(
      validateModalFocusAdmission(
        "ModalFocusPublished",
        published(
          "push",
          mirror({ capturedInvoker: { node: null, provenance: "focus-implicit" } }),
        ),
      ),
    ).toBeNull();
    expect(
      validateModalFocusAdmission("ModalFocusRequest", request("push", { scopeId: "dialog" })),
    ).toBeNull();
    expect(
      validateModalFocusAdmission(
        "ModalFocusRequest",
        request("push", { invoker: null, scopeId: "dialog" }),
      ),
    ).not.toBeNull();
  });

  it("admits at most 256 scopes and 65,536 aggregate references", () => {
    expect(
      validateModalFocusAdmission(
        "ModalFocusRequest",
        request("replace", { graph: scopeGraph(MAX_MODAL_FOCUS_SCOPES) }),
      ),
    ).toBeNull();
    expect(
      validateModalFocusAdmission(
        "ModalFocusRequest",
        request("replace", { graph: scopeGraph(MAX_MODAL_FOCUS_SCOPES + 1) }),
      ),
    ).not.toBeNull();

    const exactlyMaxReferences = published(
      "push",
      mirror({ escapeIds: Array.from({ length: MAX_MODAL_FOCUS_REFERENCES - 8 }, () => "escape") }),
    );
    expect(validatorFor("ModalFocusPublished")(exactlyMaxReferences)).toBe(true);
    expect(validateModalFocusAdmission("ModalFocusPublished", exactlyMaxReferences)).toBeNull();
  });

  it("bounds raw UTF-8 bytes before parsing and accepts the exact 1 MiB limit", () => {
    const validJson = serializeTestJson(request("push", { scopeId: "dialog" }));
    const exactLimit = `${" ".repeat(MAX_MODAL_FOCUS_VALUE_BYTES - validJson.length)}${validJson}`;
    expect(validateModalFocusJson("ModalFocusRequest", exactLimit)).toBeNull();
    expect(
      requireValidationIssue(validateModalFocusJson("ModalFocusRequest", `${exactLimit} `)).code,
    ).toBe("SYTUI_BOUNDARY_LIMIT_EXCEEDED");
  });

  it("rejects an oversized unknown array before enumerating or reading its entries", () => {
    let ownKeysCalls = 0;
    let descriptorCalls = 0;
    let getterCalls = 0;
    const entries = Array.from({ length: 500_000 }, () => null);
    Object.defineProperty(entries, "0", {
      configurable: true,
      enumerable: true,
      get() {
        getterCalls += 1;
        return null;
      },
    });
    const guardedEntries = new Proxy(entries, {
      ownKeys(target) {
        ownKeysCalls += 1;
        return Reflect.ownKeys(target);
      },
      getOwnPropertyDescriptor(target, key) {
        descriptorCalls += 1;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    });
    const candidate = { ...request("push", { scopeId: "dialog" }), extra: guardedEntries };

    expect(
      requireValidationIssue(validateModalFocusAdmission("ModalFocusRequest", candidate)).code,
    ).toBe("SYTUI_BOUNDARY_LIMIT_EXCEEDED");
    expect(ownKeysCalls).toBe(0);
    expect(descriptorCalls).toBe(1);
    expect(getterCalls).toBe(0);
  });

  it("keeps generic normalization limits unchanged when modal limits are omitted", () => {
    const genericArray = Array.from({ length: MAX_MODAL_FOCUS_REFERENCES + 1 }, () => null);
    expect(normalizeJsonValue(genericArray).ok).toBe(true);
    expect(
      requireValidationIssue(validateModalFocusAdmission("ModalFocusRequest", genericArray)).code,
    ).toBe("SYTUI_BOUNDARY_LIMIT_EXCEEDED");
  });

  it("counts serialized UTF-8 bytes at the opt-in boundary without limiting default calls", () => {
    const exactLimit = { x: "a".repeat(MAX_MODAL_FOCUS_VALUE_BYTES - 8) };
    const overLimit = { x: "a".repeat(MAX_MODAL_FOCUS_VALUE_BYTES - 7) };
    expect(
      normalizeJsonValue(exactLimit, { maxSerializedBytes: MAX_MODAL_FOCUS_VALUE_BYTES }).ok,
    ).toBe(true);
    expect(
      normalizeJsonValue(overLimit, { maxSerializedBytes: MAX_MODAL_FOCUS_VALUE_BYTES }).ok,
    ).toBe(false);
    expect(normalizeJsonValue(overLimit).ok).toBe(true);
  });

  it("rejects a response whose canonical receipt no longer matches its payload", () => {
    const candidate = published("push");
    const changed = {
      ...candidate,
      returnValue: { kind: "node", value: null },
    };
    expect(validatorFor("ModalFocusPublished")(changed)).toBe(true);
    expect(validateModalFocusAdmission("ModalFocusPublished", changed)).not.toBeNull();
  });

  it("validates control-result cancellation, acknowledgement, publication, and error variants", () => {
    const results: readonly JsonValue[] = [
      {
        identity: VALID_IDENTITY,
        kind: "cancelled",
        reason: "caller",
        requestId: "request-A",
        ticketId: "ticket-A",
        witness: VALID_WITNESS,
      },
      {
        identity: VALID_IDENTITY,
        kind: "acknowledged",
        receiptDigest: "1".repeat(64),
        requestId: "request-A",
        ticketId: "ticket-A",
        witness: VALID_WITNESS,
      },
      published("push"),
      {
        code: "busy",
        identity: VALID_IDENTITY,
        kind: "error",
        remedy: "retry-after-native-idle",
        requestId: "request-A",
        ticketId: null,
        witness: VALID_WITNESS,
      },
    ];
    for (const result of results) {
      expect(validatorFor("ModalFocusControlResult")(result)).toBe(true);
      expect(validateModalFocusAdmission("ModalFocusControlResult", result)).toBeNull();
    }
  });
});

function requireParsedJson(json: string): JsonValue {
  const parsed = parseJsonStrict(json);
  if (!parsed.ok)
    throw new Error(`canonical invalid vector is not valid JSON: ${parsed.error.code}`);
  return parsed.value;
}
