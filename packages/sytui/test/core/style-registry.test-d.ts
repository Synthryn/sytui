import { expectTypeOf, test } from "vitest";

import type {
  StylePropertyReference,
  StylePropertyReferenceMetadata,
  StyleRegistryRegistrationInput,
} from "../../src/core/style-registry.ts";

test("style property references carry exactly one identity", () => {
  expectTypeOf<{ readonly id: 1 }>().toExtend<StylePropertyReference>();
  expectTypeOf<{ readonly name: "opacity" }>().toExtend<StylePropertyReference>();
  expectTypeOf<{
    readonly id?: undefined;
    readonly name?: undefined;
  }>().not.toExtend<StylePropertyReference>();
  expectTypeOf<{
    readonly id: 1;
    readonly name: "opacity";
  }>().not.toExtend<StylePropertyReference>();
});

test("normalized metadata and nested references carry exactly one identity", () => {
  expectTypeOf<{
    readonly id: 1;
    readonly name: undefined;
  }>().toExtend<StylePropertyReferenceMetadata>();
  expectTypeOf<{
    readonly id: 1;
    readonly name: "opacity";
  }>().not.toExtend<StylePropertyReferenceMetadata>();
  expectTypeOf<{
    readonly utilities: readonly [
      {
        readonly name: "ambiguous";
        readonly property: { readonly id: 1; readonly name: "opacity" };
      },
    ];
  }>().not.toExtend<StyleRegistryRegistrationInput>();
});
