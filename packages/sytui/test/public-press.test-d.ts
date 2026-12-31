import { expectTypeOf, test } from "vitest";
import type {
  ButtonProps,
  LinkProps,
  ListBoxItemProps,
  MenuItemProps,
  RowProps,
  SwitchProps,
  TabProps,
  TreeItemProps,
} from "../src/index.ts";

test("onClick takes no handler and its type names onPress", () => {
  type Word = "SyTUI has no onClick: use onPress" | undefined;
  expectTypeOf<ButtonProps["onClick"]>().toEqualTypeOf<Word>();
  expectTypeOf<LinkProps["onClick"]>().toEqualTypeOf<Word>();
  expectTypeOf<SwitchProps["onClick"]>().toEqualTypeOf<Word>();
});

test("onClick on an item names what stands for it there", () => {
  type Word = "SyTUI has no onClick: use onAction or onSelectionChange" | undefined;
  expectTypeOf<ListBoxItemProps["onClick"]>().toEqualTypeOf<Word>();
  expectTypeOf<MenuItemProps["onClick"]>().toEqualTypeOf<Word>();
  expectTypeOf<TreeItemProps["onClick"]>().toEqualTypeOf<Word>();
  expectTypeOf<RowProps["onClick"]>().toEqualTypeOf<Word>();
  expectTypeOf<TabProps["onClick"]>().toEqualTypeOf<Word>();
});
