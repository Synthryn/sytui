import { createHash, type Hash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import {
  admitCanonicalContractValue,
  canonicalizeContractJson,
  canonicalizeContractValue,
  getContractSchemaDocument,
  SCHEMA_DOCUMENTS,
  SCHEMA_ENTRYPOINTS,
  SEMANTIC_ROLE_VALUES,
  sha256CanonicalJson,
  sha256Text,
  type JsonValue,
} from "../../src/spec/index.ts";
import {
  normalizeJsonValue,
  parseJsonStrict,
  serializeCanonicalJson,
} from "../../src/spec/json.ts";
import { validateContractValue } from "../../src/spec/validation.ts";
import {
  artifactRoot,
  manifestUrl,
  revisionLedgerUrl,
  type HashUpdate,
  requireHashPrototype,
  hashChunkLength,
  replacementDescriptor,
  readJson,
  requireSuccess,
  requireFailure,
  requireContractError,
  requireUnknownObject,
  requireLedgerDigest,
  requireValidVector,
  requireVectorObject,
  requireInvalidValueVector,
  reverseObjectKeys,
  countClosedObjectSchemas,
  expectDeepFrozen,
  vectors,
  schemaReport,
  expectedEntrypoints,
} from "./closed-contract-support.ts";

describe("SyTUI closed JSON Schema contract", () => {
  it("keeps every schema object closed and every projected entrypoint covered", () => {
    const coveredEntrypoints = new Set<string>();
    expect(schemaReport.documents).toHaveLength(7);
    for (const record of schemaReport.documents) {
      const text = readFileSync(new URL(record.path, artifactRoot), "utf8");
      const parsed = requireSuccess(parseJsonStrict(text));
      expect(parsed).toEqual(SCHEMA_DOCUMENTS[record.contractId]);
      expect(sha256Text(serializeCanonicalJson(parsed))).toBe(record.canonicalSha256);
      expect(countClosedObjectSchemas(parsed)).toBe(record.closedObjectSchemas);
      expect(record.entrypoints).toEqual(expectedEntrypoints[record.contractId]);
      expect(new Set(record.entrypoints).size).toBe(record.entrypoints.length);
      for (const entrypoint of record.entrypoints) coveredEntrypoints.add(entrypoint);
    }
    expect(coveredEntrypoints).toEqual(new Set(Object.keys(SCHEMA_ENTRYPOINTS)));
    expect(new Set(vectors.cases.map((fixture) => fixture.schemaId))).toEqual(
      new Set(Object.keys(SCHEMA_ENTRYPOINTS)),
    );
  });

  it("admits explicit pointer-only bindings while requiring the route field", () => {
    const pointerOnly = vectors.cases.filter((fixture) => fixture.id === "scene-pointer-only")[0];
    expect(validateContractValue("SceneSnapshot", pointerOnly?.value).ok).toBe(true);
    const omittedRoutes = requireInvalidValueVector("keyboard-routes-omitted");
    expect(requireFailure(validateContractValue("SceneSnapshot", omittedRoutes.value))).toBe(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
    );
  });

  it("admits explicit pointer-inert bindings while requiring the route field", () => {
    const keyboardOnly = vectors.cases.filter((fixture) => fixture.id === "scene-keyboard-only")[0];
    expect(validateContractValue("SceneSnapshot", keyboardOnly?.value).ok).toBe(true);
    const omittedRoutes = requireInvalidValueVector("pointer-routes-omitted");
    expect(requireFailure(validateContractValue("SceneSnapshot", omittedRoutes.value))).toBe(
      "SYTUI_SCHEMA_VALIDATION_FAILED",
    );
  });

  it("records the 0.14 to accessibility 0.8 core 0.15 identity transition against the revision ledger", () => {
    expect(schemaReport.contractRevision).toBe("sytui.core:0.15");
    expect(schemaReport.identityDecision).toEqual({
      kind: "new-minor-revision",
      from: "sytui.core:0.14",
      to: "sytui.core:0.15",
      previousManifestDigest: "ea1e5ab57f8975df964879b618f534257b4e7fd491d97bcf600a1f8bbb071cff",
      reason:
        "Extend the closed semantic vocabulary with the menuitemcheckbox, menuitemradio, alertdialog, and navigation roles and the optional activeDescendant, current, level, modal, multiselectable, orientation, posInSet, setSize, and sort state fields",
    });
    expect(schemaReport.identityDecision.previousManifestDigest).toBe(
      requireLedgerDigest(readJson(revisionLedgerUrl), "0.14"),
    );
    expect(vectors.schemaCatalogDigest).toBe(schemaReport.catalogDigest);
  });

  it.each(SEMANTIC_ROLE_VALUES)(
    "accepts the %s semantic role in scene and accessibility contracts",
    (role) => {
      const fixture = requireValidVector("SceneSnapshot");
      const canonicalJson = fixture.canonicalJson.replace('"role":"checkbox"', `"role":"${role}"`);
      expect(canonicalizeContractJson("SceneSnapshot", canonicalJson).ok).toBe(true);
      const accessibilityFixture = requireValidVector("AccessibilitySnapshot");
      const accessibilityJson = accessibilityFixture.canonicalJson.replace(
        /"role":"[^"]+"/u,
        `"role":"${role}"`,
      );
      expect(canonicalizeContractJson("AccessibilitySnapshot", accessibilityJson).ok).toBe(true);
    },
  );

  it("matches every concrete schema hash to the current trusted manifest", () => {
    const manifest = requireUnknownObject(readJson(manifestUrl), "current manifest is malformed");
    const schemaHashes = requireUnknownObject(
      manifest.schemaHashes,
      "current schema hashes are malformed",
    );
    expect(manifest.manifestDigest).toBe(schemaReport.manifestDigest);
    expect(schemaReport.documents.map((record) => record.contractId).toSorted()).toEqual(
      Object.keys(expectedEntrypoints).toSorted(),
    );
    expect(Object.keys(schemaHashes).toSorted()).toEqual(
      Object.keys(expectedEntrypoints).toSorted(),
    );
    for (const record of schemaReport.documents) {
      expect(schemaHashes[record.contractId]).toBe(record.canonicalSha256);
    }
  });

  it("deeply freezes documents, definitions, arrays, and entrypoint records", () => {
    expectDeepFrozen(SCHEMA_DOCUMENTS);
    expectDeepFrozen(SCHEMA_ENTRYPOINTS);
    expect(() => {
      Object.defineProperty(SCHEMA_DOCUMENTS["sytui.core"].$defs, "Injected", {
        value: { type: "null" },
      });
    }).toThrow(/object is not extensible|Cannot define property/u);
    expect(() => {
      Object.defineProperty(SCHEMA_ENTRYPOINTS.SceneSnapshot, "definition", {
        value: "Injected",
      });
    }).toThrow(/Cannot redefine property|object is not extensible/u);
  });
});

describe("standalone JSON Schema Uint64 range", () => {
  it("matches the built-in validator through the complete accessibility document", () => {
    const document = getContractSchemaDocument("AccessibilitySnapshot");
    expect(document).toBe(SCHEMA_DOCUMENTS.accessibility);
    expect(document.$ref).toBe("#/$defs/AccessibilitySnapshot");

    const validate = new Ajv2020({ allErrors: true }).compile(document);
    const fixture = requireVectorObject("AccessibilitySnapshot");
    for (const sessionGeneration of ["0", "42", "18446744073709551615"]) {
      const candidate = { ...fixture, sessionGeneration };
      expect(validate(candidate)).toBe(true);
      expect(validateContractValue("AccessibilitySnapshot", candidate).ok).toBe(true);
    }

    const invalidValues = [
      ["18446744073709551616", "SYTUI_ID_OUT_OF_RANGE"],
      ["99999999999999999999", "SYTUI_ID_OUT_OF_RANGE"],
      ["100000000000000000000", "SYTUI_SCHEMA_VALIDATION_FAILED"],
      ["", "SYTUI_SCHEMA_VALIDATION_FAILED"],
      ["00", "SYTUI_SCHEMA_VALIDATION_FAILED"],
      ["-1", "SYTUI_SCHEMA_VALIDATION_FAILED"],
      ["1e2", "SYTUI_SCHEMA_VALIDATION_FAILED"],
      ["not-decimal", "SYTUI_SCHEMA_VALIDATION_FAILED"],
    ] as const;
    for (const [sessionGeneration, expectedCode] of invalidValues) {
      const candidate = { ...fixture, sessionGeneration };
      expect(validate(candidate)).toBe(false);
      const result = validateContractValue("AccessibilitySnapshot", candidate);
      expect(requireFailure(result)).toBe(expectedCode);
      expect(requireContractError(result).received).toEqual(["<invalid-at:$.sessionGeneration>"]);
    }
  });
});

describe("SyTUI canonical boundary values", () => {
  it.each(vectors.cases)("round trips canonical vector $id with a stable hash", (fixture) => {
    const first = requireSuccess(canonicalizeContractValue(fixture.schemaId, fixture.value));
    const reordered = requireSuccess(
      canonicalizeContractValue(fixture.schemaId, reverseObjectKeys(fixture.value)),
    );
    const roundTrip = requireSuccess(
      canonicalizeContractJson(fixture.schemaId, fixture.canonicalJson),
    );

    expect(first.canonicalJson).toBe(fixture.canonicalJson);
    expect(first.sha256).toBe(fixture.sha256);
    expect(reordered.sha256).toBe(fixture.sha256);
    expect(roundTrip.sha256).toBe(fixture.sha256);
    const validated = requireSuccess(validateContractValue(fixture.schemaId, fixture.value));
    expect(Object.isFrozen(validated)).toBe(true);
  });

  it("returns the validated value with its canonical representation", () => {
    const fixture = requireValidVector("SceneSnapshot");
    const admitted = requireSuccess(admitCanonicalContractValue(fixture.schemaId, fixture.value));

    expect(admitted.value).toEqual(
      requireSuccess(validateContractValue(fixture.schemaId, fixture.value)),
    );
    expect(admitted.canonicalJson).toBe(fixture.canonicalJson);
    expect(admitted.sha256).toBe(fixture.sha256);
  });

  it("uses RFC 8785 string ordering and ECMAScript number serialization", () => {
    const parsed = requireSuccess(
      parseJsonStrict('{"numbers":[1e-7,4.50,0.002,-0],"\\r":"carriage","1":"one","€":"euro"}'),
    );
    expect(serializeCanonicalJson(parsed)).toBe(
      '{"\\r":"carriage","1":"one","numbers":[1e-7,4.5,0.002,0],"€":"euro"}',
    );
  });

  it("accepts every valid surrogate pair and rejects every unpaired range", () => {
    const pairs = [
      String.fromCharCode(0xd800, 0xdc00),
      String.fromCharCode(0xd801, 0xdc01),
      String.fromCharCode(0xdbff, 0xdfff),
    ];
    for (const pair of pairs) {
      const value: JsonValue = { [pair]: pair };
      const normalized = requireSuccess(normalizeJsonValue(value));
      expect(sha256CanonicalJson(normalized)).toBe(sha256Text(serializeCanonicalJson(normalized)));
    }

    for (const codeUnit of [0xd800, 0xd801, 0xdbff, 0xdc00, 0xdc01, 0xdfff]) {
      const value: JsonValue = { [String.fromCharCode(codeUnit)]: String.fromCharCode(codeUnit) };
      expect(() => sha256CanonicalJson(value)).toThrow(TypeError);
      expect(normalizeJsonValue(value).ok).toBe(false);
    }
  });

  it("streams exact canonical hash bytes across Unicode and chunk boundaries", () => {
    const values: JsonValue[] = [
      null,
      false,
      1e-7,
      { "\r": "carriage", "1": "one", "€": "euro" },
      ["\u0000\b\t\n\f\r\u001f", "😀", "a😀b"],
    ];
    for (const length of [8_190, 8_191, 8_192, 8_193]) {
      values.push(`${"x".repeat(length)}😀${"y".repeat(length)}`);
    }
    for (const value of values) {
      const normalized = requireSuccess(normalizeJsonValue(value));
      const canonicalJson = serializeCanonicalJson(normalized);
      expect(sha256CanonicalJson(normalized)).toBe(sha256Text(canonicalJson));
    }
    for (let seed = 0; seed < 256; seed += 1) {
      const value: JsonValue = {
        array: Array.from({ length: seed % 8 }, () => `😀${String.fromCharCode(seed % 32)}`),
        object: {
          [`key-${seed}`]: `value-${seed}\u0000😀`,
          "\u0000": seed,
        },
      };
      const normalized = requireSuccess(normalizeJsonValue(value));
      expect(sha256CanonicalJson(normalized)).toBe(sha256Text(serializeCanonicalJson(normalized)));
    }
  });

  it("keeps mixed large Unicode and control hashes byte-identical", () => {
    const unicodeControl = '😀\u0000\u0001\b\t\n\f\r\u001f\\"'.repeat(8_192);
    expect(unicodeControl.length).toBeGreaterThanOrEqual(65_536);
    const value: JsonValue = {
      mixed: `${unicodeControl}${"x".repeat(1_000_000 - unicodeControl.length)}`,
      nested: [unicodeControl, "plain😀text"],
    };
    const normalized = requireSuccess(normalizeJsonValue(value));
    const canonicalJson = serializeCanonicalJson(normalized);
    expect(sha256CanonicalJson(normalized)).toBe(sha256Text(canonicalJson));
  });

  it("keeps every native hash update within the bounded chunk size", () => {
    const sampleHash = createHash("sha256");
    const prototype: unknown = Object.getPrototypeOf(sampleHash);
    const hashPrototype = requireHashPrototype(prototype);
    const originalUpdate = hashPrototype.update;
    const chunks: number[] = [];
    hashPrototype.update = function (this: Hash, ...args: Parameters<HashUpdate>) {
      chunks.push(hashChunkLength(args[0]));
      return originalUpdate.call(this, ...args);
    };
    try {
      const escaped = "\u0001".repeat(100_000);
      sha256CanonicalJson({ [escaped]: escaped });
    } finally {
      hashPrototype.update = originalUpdate;
    }
    expect(chunks.length).toBeGreaterThan(1);
    expect(Math.max(...chunks)).toBeLessThanOrEqual(8_192);
  });

  it("rejects effectful and non-JSON hash inputs without reading accessors", () => {
    let getterReads = 0;
    const getter = Object.defineProperty({}, "value", {
      enumerable: true,
      get: () => {
        getterReads += 1;
        return "secret";
      },
    });
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    const sparse: unknown[] = [];
    sparse.length = 2;
    sparse[1] = 1;
    const proxy = new Proxy(
      { value: 1 },
      {
        getPrototypeOf: () => {
          throw new Error("proxy trap");
        },
        ownKeys: () => {
          throw new Error("proxy trap");
        },
      },
    );
    const invalidValues: readonly unknown[] = [
      new Date(),
      new Map([["value", 1]]),
      proxy,
      getter,
      cycle,
      { value: undefined },
      { [Symbol("value")]: 1 },
      Object.create({ inherited: true }),
      sparse,
      "\ud800",
    ];
    for (const value of invalidValues) expect(() => sha256CanonicalJson(value)).toThrow(TypeError);
    expect(getterReads).toBe(0);
  });

  it("emits validated descriptor values without rereading caller properties", () => {
    const value = { stable: 1 };
    const original = Object.getOwnPropertyDescriptor;
    Object.getOwnPropertyDescriptor = (target: object, key: PropertyKey) =>
      replacementDescriptor(original, target, key, value);
    try {
      expect(sha256CanonicalJson(value)).toBe(sha256Text(serializeCanonicalJson({ stable: 2 })));
    } finally {
      Object.getOwnPropertyDescriptor = original;
    }
  });
});
