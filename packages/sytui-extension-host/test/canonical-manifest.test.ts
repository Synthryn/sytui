import { normalizeJsonValue, serializeCanonicalJson, sha256Text } from "@sytui/spec";
import { describe, expect, it } from "vitest";

import { canonicalManifestDigest } from "../src/canonical-manifest.ts";
import { detachJsonValue } from "../src/detached-record.ts";

const GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;
const DEFINE_PROPERTY = Object.defineProperty;
const PRIMORDIAL_TARGETS: readonly (readonly [object, PropertyKey])[] = [
  [Object, "getPrototypeOf"],
  [Object, "getOwnPropertyDescriptor"],
  [Object, "keys"],
  [Reflect, "ownKeys"],
  [Array, "isArray"],
  [JSON, "stringify"],
];

function requireValue<Value>(
  result: { readonly ok: true; readonly value: Value } | { readonly ok: false },
): Value {
  if (!result.ok) throw new Error("expected a detached JSON value");
  return result.value;
}

function poisonIntrinsic(target: object, key: PropertyKey): () => void {
  const descriptor = GET_OWN_PROPERTY_DESCRIPTOR(target, key);
  if (descriptor === undefined) throw new Error(`missing primordial descriptor for ${String(key)}`);
  DEFINE_PROPERTY(target, key, {
    ...descriptor,
    value: (): never => {
      throw new Error(`poisoned primordial ${String(key)}`);
    },
  });
  return (): void => {
    DEFINE_PROPERTY(target, key, descriptor);
  };
}

describe("canonical Component manifest hashing", () => {
  it("retains the admitted digest when realm serialization methods are poisoned", () => {
    const candidate: unknown = {
      zeta: [true, { beta: "value", alpha: 3 }],
      alpha: "first",
    };
    const normalized = requireValue(normalizeJsonValue(candidate));
    const detached = requireValue(detachJsonValue(candidate));
    const expected = sha256Text(serializeCanonicalJson(normalized));
    const restorePrimordials = PRIMORDIAL_TARGETS.map(([target, key]) =>
      poisonIntrinsic(target, key),
    );
    try {
      expect(canonicalManifestDigest(detached)).toBe(expected);
    } finally {
      for (const restore of restorePrimordials) restore();
    }
  });
});
