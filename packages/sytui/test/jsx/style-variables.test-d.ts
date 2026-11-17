import { expectTypeOf, test } from "vitest";

import type { StyleParameterHandle, StyleParameterValue } from "../../src/jsx/index.ts";

test("handle values are type-directed at the authoring boundary", () => {
  type ColorSet = StyleParameterHandle<{ readonly kind: "color" }>["set"];
  expectTypeOf<StyleParameterValue<"color">>().toExtend<Parameters<ColorSet>[0]>();
  expectTypeOf<{ readonly kind: "integer"; readonly value: 1n }>().not.toExtend<
    Parameters<ColorSet>[0]
  >();
});
