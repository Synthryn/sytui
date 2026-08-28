import { describe, expect, it } from "vitest";

import { copyRunnerCapabilityScopes, copyRunnerStringList } from "../src/runner-input.ts";

const OBJECT_DEFINE_PROPERTY = Object.defineProperty;
const OBJECT_GET_OWN_PROPERTY_DESCRIPTOR = Object.getOwnPropertyDescriptor;

function replaceIntrinsic(target: object, property: PropertyKey): () => void {
  const descriptor = OBJECT_GET_OWN_PROPERTY_DESCRIPTOR(target, property);
  if (descriptor === undefined) {
    throw new Error(`intrinsic ${String(property)} is not replaceable`);
  }
  OBJECT_DEFINE_PROPERTY(target, property, {
    ...descriptor,
    value: (): never => {
      throw new Error(`tampered intrinsic ${String(property)} was called`);
    },
  });
  return (): void => {
    OBJECT_DEFINE_PROPERTY(target, property, descriptor);
  };
}

describe("runner input copies", () => {
  it("do not consult mutable collection, descriptor, or conversion methods", () => {
    const imports = ["sytui:task/timer"] as const;
    const scopes = [{ capability: "task.timer", scope: "instance" as const }];
    const intrinsics: readonly [object, PropertyKey][] = [
      [Reflect, "apply"],
      [Array, "isArray"],
      [Object, "getOwnPropertyDescriptor"],
      [Object, "hasOwn"],
      [Object, "defineProperty"],
      [Number, "isSafeInteger"],
      [globalThis, "Reflect"],
      [globalThis, "Object"],
      [globalThis, "Array"],
      [globalThis, "Number"],
      [globalThis, "String"],
    ];

    for (const [target, property] of intrinsics) {
      const restore = replaceIntrinsic(target, property);
      let copiedImports: string[];
      let copiedScopes: { capability: string; scope: "instance" }[];
      try {
        copiedImports = copyRunnerStringList(imports);
        copiedScopes = copyRunnerCapabilityScopes(scopes);
      } finally {
        restore();
      }
      expect(copiedImports).toEqual(["sytui:task/timer"]);
      expect(copiedScopes).toEqual([{ capability: "task.timer", scope: "instance" }]);
    }
  });
});
