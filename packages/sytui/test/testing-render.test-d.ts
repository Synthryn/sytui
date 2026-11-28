import { expectTypeOf, test } from "vitest";

import type { RenderResult, TestHandle } from "../src/testing.ts";

test("user.type takes text, or a query result followed by text", () => {
  expectTypeOf<RenderResult["user"]["type"]>().toEqualTypeOf<{
    (text: string): Promise<void>;
    (target: TestHandle, text: string): Promise<void>;
  }>();
});

test("user.pointer takes a primary, middle or secondary button", () => {
  expectTypeOf<Parameters<RenderResult["user"]["pointer"]>[0]["button"]>().toEqualTypeOf<
    "primary" | "middle" | "secondary" | undefined
  >();
});
