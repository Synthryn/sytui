import { expectTypeOf, test } from "vitest";

import { cx, type SytuiComposedClassName } from "../src/index.ts";

test("compositions that can be empty are not marked present", () => {
  expectTypeOf(cx("col", false, ["gap-1"])).toExtend<SytuiComposedClassName>();
  expectTypeOf(cx("")).not.toExtend<SytuiComposedClassName>();
  expectTypeOf(cx(" \t\n")).not.toExtend<SytuiComposedClassName>();
});
