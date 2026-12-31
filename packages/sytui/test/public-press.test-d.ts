import { expectTypeOf, test } from "vitest";
import type { ButtonProps, LinkProps, SwitchProps } from "../src/index.ts";

test("onClick takes no handler and its type names onPress", () => {
  type Word = "SyTUI has no onClick: use onPress" | undefined;
  expectTypeOf<ButtonProps["onClick"]>().toEqualTypeOf<Word>();
  expectTypeOf<LinkProps["onClick"]>().toEqualTypeOf<Word>();
  expectTypeOf<SwitchProps["onClick"]>().toEqualTypeOf<Word>();
});
