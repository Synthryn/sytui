import { describe, expect, it } from "vitest";
import {
  canonicalizeContractValue,
  computeManifestDigest,
  contractErrorContext,
  redactedCauseMetadata,
  verifyManifest,
  type ContractManifest,
} from "../../src/spec/index.ts";
import { contractFailure } from "../../src/spec/errors.ts";
import { normalizeJsonValue, serializeCanonicalJson } from "../../src/spec/json.ts";
import { validateContractValue } from "../../src/spec/validation.ts";
import {
  manifestUrl,
  readJson,
  requireSuccess,
  requireFailure,
  requireContractError,
  requireValidVector,
  requireVectorObject,
  requireInvalidValueVector,
  invalidVectorSnapshot,
  runInvalidVector,
  vectors,
} from "./closed-contract-support.ts";

describe("SyTUI malformed boundary rejection", () => {
  it.each(vectors.invalidCases)("rejects $id before canonical hashing", (fixture) => {
    const before = invalidVectorSnapshot(fixture);
    const result = runInvalidVector(fixture);
    expect(requireFailure(result)).toBe(fixture.expectedCode);
    const after = invalidVectorSnapshot(fixture);
    expect(after).toBe(before);
  });

  it("leaves a prior accepted value and hash unchanged after rejection", () => {
    const acceptedFixture = requireValidVector("SceneSnapshot");
    const rejectedFixture = requireInvalidValueVector("dangling-scene-child");
    const before = requireSuccess(
      canonicalizeContractValue(acceptedFixture.schemaId, acceptedFixture.value),
    );
    expect(
      requireFailure(canonicalizeContractValue(rejectedFixture.schemaId, rejectedFixture.value)),
    ).toBe(rejectedFixture.expectedCode);
    const after = requireSuccess(
      canonicalizeContractValue(acceptedFixture.schemaId, acceptedFixture.value),
    );
    expect(after.sha256).toBe(before.sha256);
    expect(after.canonicalJson).toBe(before.canonicalJson);
  });

  it("redacts secret-like unknown field names from typed failures", () => {
    const scene = requireVectorObject("SceneSnapshot");
    const result = canonicalizeContractValue("SceneSnapshot", {
      ...scene,
      "sk-secret-value": true,
    });
    expect(requireFailure(result)).toBe("SYTUI_SCHEMA_VALIDATION_FAILED");
  });

  it("summarizes terminal-control and oversized field names in diagnostics", () => {
    const scene = requireVectorObject("SceneSnapshot");
    const hostileKey = `future\u001b[31m\u009b${"x".repeat(1024)}`;
    const result = canonicalizeContractValue("SceneSnapshot", {
      ...scene,
      [hostileKey]: true,
    });
    expect(requireFailure(result)).toBe("SYTUI_SCHEMA_VALIDATION_FAILED");
    const error = requireContractError(result);
    const diagnostic = [...error.expected, ...error.received, error.remedy].join(" ");
    expect(diagnostic).not.toContain("[31m");
    expect(diagnostic).not.toContain("x".repeat(128));
  });

  it.each(["__proto__", "constructor"])(
    "rejects inherited schema-map key %s as an unknown field",
    (key) => {
      const scene = requireVectorObject("SceneSnapshot");
      const candidate: { [key: string]: unknown } = { ...scene };
      Object.defineProperty(candidate, key, { enumerable: true, value: true });
      expect(requireFailure(validateContractValue("SceneSnapshot", candidate))).toBe(
        "SYTUI_SCHEMA_VALIDATION_FAILED",
      );
    },
  );

  it("rejects hostile arrays without invoking dynamic methods or accessors", () => {
    let methodInvoked = false;
    const customMethod = [1, 2];
    Object.defineProperty(customMethod, "map", {
      enumerable: false,
      value: () => {
        methodInvoked = true;
        throw new Error("must not run");
      },
    });
    expect(requireFailure(normalizeJsonValue(customMethod))).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(methodInvoked).toBe(false);

    let accessorInvoked = false;
    const accessor: unknown[] = [];
    Object.defineProperty(accessor, "0", {
      enumerable: true,
      get: () => {
        accessorInvoked = true;
        return 1;
      },
    });
    expect(requireFailure(normalizeJsonValue(accessor))).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(accessorInvoked).toBe(false);

    const withSymbol = [1];
    Object.defineProperty(withSymbol, Symbol("field"), { value: 2 });
    const withCustomKey = [1];
    Object.defineProperty(withCustomKey, "field", { value: 2 });
    const sparse: unknown[] = [];
    sparse.length = 1;
    for (const candidate of [withSymbol, withCustomKey, sparse, [undefined]]) {
      expect(requireFailure(normalizeJsonValue(candidate))).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    }
    const overBudget: unknown[] = [];
    overBudget.length = 1_048_577;
    expect(requireFailure(normalizeJsonValue(overBudget))).toBe("SYTUI_BOUNDARY_LIMIT_EXCEEDED");

    const shared = Array.from({ length: 1024 }, () => null);
    const traversalOverBudget = Array.from({ length: 1024 }, () => shared);
    expect(requireFailure(normalizeJsonValue(traversalOverBudget))).toBe(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
  }, 15_000);

  it("returns a typed failure when normalization throws a hostile cause", () => {
    const hostileCause = new Proxy(new Error("hidden"), {
      getOwnPropertyDescriptor: () => {
        throw new Error("must not inspect");
      },
      getPrototypeOf: () => {
        throw new Error("must not inspect");
      },
    });
    const candidate = new Proxy(
      {},
      {
        getPrototypeOf: () => {
          throw hostileCause;
        },
      },
    );
    const result = normalizeJsonValue(candidate);
    expect(requireFailure(result)).toBe("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(requireContractError(result).cause).toEqual({
      kind: "unknown",
      name: "unknown",
      messageLength: null,
      redacted: true,
    });
  });

  it("enforces trusted manifest invariants after closed structural validation", () => {
    const verified = requireSuccess(verifyManifest(readJson(manifestUrl)));
    expect(requireSuccess(validateContractValue("ContractManifest", verified))).toEqual(verified);

    const cases: readonly ContractManifest[] = [
      {
        ...verified,
        revisions: [...verified.revisions.slice(1), ...verified.revisions.slice(0, 1)],
      },
      { ...verified, semanticHash: "f".repeat(64) },
      { ...verified, vectorSetDigest: "e".repeat(64) },
      {
        ...verified,
        artifactDigests: {
          ...verified.artifactDigests,
          canonicalValues: "c".repeat(64),
        },
      },
      { ...verified, manifestDigest: "d".repeat(64) },
    ];
    for (const candidate of cases) {
      expect(requireFailure(validateContractValue("ContractManifest", candidate))).toMatch(
        /^SYTUI_(?:HASH_MISMATCH|MANIFEST_MALFORMED)$/u,
      );
    }

    const changed: ContractManifest = {
      ...verified,
      optionalFeatures: [
        ...verified.optionalFeatures,
        { featureId: "future-critical", revision: "0.1" },
      ],
    };
    const selfConsistent: ContractManifest = {
      ...changed,
      manifestDigest: computeManifestDigest(changed),
    };
    const before = serializeCanonicalJson(requireSuccess(normalizeJsonValue(selfConsistent)));
    expect(requireFailure(validateContractValue("ContractManifest", selfConsistent))).toBe(
      "SYTUI_HASH_MISMATCH",
    );
    expect(serializeCanonicalJson(requireSuccess(normalizeJsonValue(selfConsistent)))).toBe(before);
  });

  it("returns a malformed manifest for throwing accessors and proxies", () => {
    let getterInvoked = false;
    const accessor = {};
    Object.defineProperty(accessor, "contractId", {
      enumerable: true,
      get: () => {
        getterInvoked = true;
        throw new Error("must not run");
      },
    });
    const hostileProxy = new Proxy(
      {},
      {
        ownKeys: () => {
          throw new Error("must not escape");
        },
      },
    );
    for (const candidate of [accessor, hostileProxy]) {
      expect(requireFailure(verifyManifest(candidate))).toBe("SYTUI_MANIFEST_MALFORMED");
    }
    expect(getterInvoked).toBe(false);
  });

  it.each([
    {
      name: "failed writer with pending outcome",
      changes: { acceptedByteOffset: 1, writerState: "failed", outcome: "pending" },
    },
    {
      name: "writing writer with failed outcome",
      changes: { acceptedByteOffset: 1, writerState: "writing", outcome: "failed" },
    },
    {
      name: "recovering writer without reconciliation",
      changes: {
        acceptedByteOffset: 1,
        writerState: "recovering",
        recoveryState: "none",
        outcome: "pending",
      },
    },
    {
      name: "idle writer with accepted bytes",
      changes: { acceptedByteOffset: 1, writerState: "idle", outcome: "pending" },
    },
    {
      name: "failed writer with full acceptance",
      changes: { acceptedByteOffset: 2, writerState: "failed", outcome: "failed" },
    },
  ])("rejects transaction state inconsistency: $name", ({ changes }) => {
    const transaction = requireVectorObject("TerminalTransaction");
    expect(
      requireFailure(
        validateContractValue("TerminalTransaction", {
          ...transaction,
          ...changes,
        }),
      ),
    ).toBe("SYTUI_CROSS_REFERENCE_INVALID");
  });

  it("freezes complete redacted public error context without retaining cause text", () => {
    const result = contractFailure({
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "invalid-input",
      operation: "schema.validate",
      expected: ["safe input"],
      received: ["rejected input"],
      remedy: "correct the input",
      context: contractErrorContext({
        contractId: "sytui.core",
        contractRevision: "0.15",
        instanceId: "7",
        generation: "8",
        correlationId: "9",
        traceId: "10",
        cause: redactedCauseMetadata(new Error("sk-secret-value\u001b")),
      }),
    });
    const error = requireContractError(result);
    expect(error).toMatchObject({
      contractId: "sytui.core",
      contractRevision: "0.15",
      instanceId: "7",
      generation: "8",
      correlationId: "9",
      traceId: "10",
      cause: { kind: "error", name: "Error", redacted: true },
    });
    expect(JSON.stringify(error)).not.toContain("sk-secret-value");
    expect(Object.isFrozen(error.cause)).toBe(true);
  });

  it.each([
    "gho_0123456789abcdefghijklmnopqrstuvwxyz",
    "glpat-0123456789abcdefghijklmnopqrstuvwxyz",
    "xoxb-0123456789-abcdefghijklmnopqrstuvwxyz",
  ])("replaces token-shaped diagnostics with opaque summaries", (secret) => {
    const result = contractFailure({
      code: "SYTUI_SCHEMA_VALIDATION_FAILED",
      class: "invalid-input",
      operation: "schema.validate",
      expected: [`expected ${secret}`],
      received: [`received ${secret}`],
      remedy: "correct the input",
      context: contractErrorContext(),
    });
    const error = requireContractError(result);
    expect(JSON.stringify(error)).not.toContain(secret);
    expect(error.expected[0]).toBe("<redacted>");
    expect(error.received[0]).toBe("<redacted>");
  });

  it.each(["pa\u0000ssword=hunter2", "pa\u202Essword=hunter2"])(
    "redacts credential labels split by terminal controls",
    (secret) => {
      const result = contractFailure({
        code: "SYTUI_SCHEMA_VALIDATION_FAILED",
        class: "invalid-input",
        operation: "schema.validate",
        expected: [`expected ${secret}`],
        received: [`received ${secret}`],
        remedy: "correct the input",
        context: contractErrorContext(),
      });
      const error = requireContractError(result);
      expect(error.expected[0]).toBe("<redacted>");
      expect(error.received[0]).toBe("<redacted>");
      expect(JSON.stringify(error)).not.toContain("hunter2");
      expect(JSON.stringify(error)).not.toMatch(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u);
    },
  );

  it("rejects excessive direct-value depth before schema traversal", () => {
    let nested: unknown = null;
    for (let depth = 0; depth < 514; depth += 1) nested = { child: nested };
    expect(requireFailure(canonicalizeContractValue("ResourceProfile", nested))).toBe(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
  });
});
