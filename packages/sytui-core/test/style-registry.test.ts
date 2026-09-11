import { describe, expect, it } from "vitest";

import {
  createStyleRegistry,
  CURRENT_STYLE_EXTENSION_REVISION,
  CURRENT_STYLE_REGISTRY_REVISION,
  MAX_STYLE_EXTENSION_UTILITIES,
  MAX_STYLE_REGISTRY_ENTRIES,
  STYLE_EXTENSION_CONTRACT_ID,
  STYLE_REGISTRY_CONTRACT_ID,
  type StyleRegistryNativeRegistryAdapter,
  type StyleRegistryRegistrationInput,
  type StylePropertyReference,
  type StylePropertyReferenceMetadata,
} from "../src/index.ts";
import type { ContractResult } from "@sytui/spec";

const validPropertyReferences: readonly StylePropertyReference[] = [
  1,
  "opacity",
  { id: 1 },
  { name: "opacity" },
  { id: 1, name: undefined },
  { id: undefined, name: "opacity" },
];
const validNestedUtilityReferences: StyleRegistryRegistrationInput = {
  utilities: [
    { name: "opacity-by-id", property: { id: 1, name: undefined } },
    { name: "opacity-by-name", property: { id: undefined, name: "opacity" } },
  ],
};
const validPropertyMetadata: readonly StylePropertyReferenceMetadata[] = [
  { id: 1, name: undefined },
  { id: undefined, name: "opacity" },
];
// @ts-expect-error a property reference must contain an id or name.
const invalidEmptyPropertyReference: StylePropertyReference = {};
// @ts-expect-error a property reference cannot contain both id and name.
const invalidAmbiguousPropertyReference: StylePropertyReference = { id: 1, name: "opacity" };
const invalidNestedUtilityReference: StyleRegistryRegistrationInput = {
  utilities: [
    {
      name: "ambiguous-opacity",
      // @ts-expect-error a nested property reference cannot contain both identities.
      property: { id: 1, name: "opacity" },
    },
  ],
};
// @ts-expect-error normalized metadata cannot contain both id and name.
const invalidAmbiguousPropertyMetadata: StylePropertyReferenceMetadata = {
  id: 1,
  name: "opacity",
};
void validPropertyReferences;
void validNestedUtilityReferences;
void validPropertyMetadata;
void invalidEmptyPropertyReference;
void invalidAmbiguousPropertyReference;
void invalidNestedUtilityReference;
void invalidAmbiguousPropertyMetadata;

const property = {
  id: 2_147_483_649,
  name: "panel-enabled",
  valueType: { kind: "integer", min: "-9223372036854775808", max: "9223372036854775807" },
  initialValue: { kind: "integer", value: "9223372036854775807" },
} as const;

function nativeSnapshot(input: StyleRegistryRegistrationInput): Record<string, unknown> {
  const properties = (input.properties ?? []).map((entry) => ({
    access: entry.access ?? "authorable",
    dependency: entry.dependency ?? "none",
    family: entry.family ?? "paint",
    fallback: entry.fallback ?? "cell",
    generation: entry.generation ?? "static",
    id: entry.id,
    inheritance: entry.inheritance ?? "not-inherited",
    initialValue: entry.initialValue,
    invalidation: entry.invalidation ?? "paint",
    name: entry.name,
    namespace: entry.namespace ?? input.namespace,
    support: "accepted",
    supportReason: null,
    unknownPolicy: entry.unknownPolicy ?? "not-applicable",
    valueType: entry.valueType,
  }));
  return {
    catalogRevision: "0.10",
    extensionContractId: STYLE_EXTENSION_CONTRACT_ID,
    extensionBytes: new Uint8Array([2]),
    extensionIdentity: "b".repeat(16),
    extensionRanges: input.extensionRanges ?? [],
    namespace: input.namespace,
    properties,
    provenance: {
      catalogRevision: "0.10",
      extensionContractId: STYLE_EXTENSION_CONTRACT_ID,
      extensionRevision: input.extensionRevision,
      namespace: input.namespace,
      registryContractId: STYLE_REGISTRY_CONTRACT_ID,
      registryRevision: input.revision,
    },
    registryBytes: new Uint8Array([1]),
    registryIdentity: "a".repeat(16),
    registryRevision: input.revision,
    registryContractId: STYLE_REGISTRY_CONTRACT_ID,
    utilities: [],
    variants: [],
    extensionRevision: input.extensionRevision,
  };
}

function resultValue<Value>(result: ContractResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("typed StyleIR registry facade", () => {
  it("forwards namespaced declarations and preserves decimal metadata", () => {
    expect(STYLE_REGISTRY_CONTRACT_ID).not.toBe(STYLE_EXTENSION_CONTRACT_ID);
    let received: StyleRegistryRegistrationInput | undefined;
    const adapter: StyleRegistryNativeRegistryAdapter = {
      register: (input) => {
        received = input;
        return nativeSnapshot(input);
      },
    };
    const registry = createStyleRegistry(adapter, { namespace: "plugin.styles" });
    const result = registry.register({
      extensionRanges: [{ start: 2_147_483_649, end: 2_147_483_649 }],
      properties: [property],
    });

    expect(result).toMatchObject({
      ok: true,
      value: {
        namespace: "plugin.styles",
        properties: [{ initialValue: property.initialValue, valueType: property.valueType }],
      },
    });
    expect(received).toMatchObject({
      extensionRevision: CURRENT_STYLE_EXTENSION_REVISION,
      namespace: "plugin.styles",
      revision: CURRENT_STYLE_REGISTRY_REVISION,
    });
    const value = resultValue(result);
    expect(Object.isFrozen(value)).toBe(true);
    expect(Object.isFrozen(value.properties[0])).toBe(true);
  });

  it("maps native rejection and forged metadata to closed failures", () => {
    const rejected = createStyleRegistry({
      register: () => {
        throw new Error("style extension property is absent from the style catalog");
      },
    }).register({ namespace: "plugin.styles" });
    expect(rejected).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_UNKNOWN_PROPERTY" } });

    const forged = createStyleRegistry({
      register: () => ({
        ...nativeSnapshot({ namespace: "plugin.styles" }),
        registryContractId: "wrong",
      }),
    }).register({ namespace: "plugin.styles" });
    expect(forged).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_INVALID_VALUE" } });
  });

  it("bounds collections before invoking the native adapter", () => {
    let calls = 0;
    const registry = createStyleRegistry({
      register: (input) => {
        calls += 1;
        return nativeSnapshot(input);
      },
    });
    const result = registry.register({
      namespace: "plugin.styles",
      properties: Array.from({ length: MAX_STYLE_REGISTRY_ENTRIES + 1 }, () => property),
    });
    expect(result).toMatchObject({ ok: false, error: { class: "resource-limit" } });
    expect(calls).toBe(0);
  });

  it("bounds cumulative extension text before cloning utility declarations", () => {
    let calls = 0;
    const registry = createStyleRegistry({
      register: (input) => {
        calls += 1;
        return nativeSnapshot(input);
      },
    });
    const result = registry.register({
      namespace: "plugin.styles",
      utilities: Array.from({ length: MAX_STYLE_EXTENSION_UTILITIES }, (_, index) => ({
        expansion: "p-1 ".repeat(4_096),
        name: `alias-${index}`,
      })),
    });
    expect(result).toMatchObject({ ok: false, error: { class: "resource-limit" } });
    expect(calls).toBe(0);
  });
});
