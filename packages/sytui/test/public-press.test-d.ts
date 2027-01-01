import { expectTypeOf, test } from "vitest";
import type { JSX } from "../src/jsx-runtime.ts";
import type {
  BreadcrumbProps,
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

test("onClick on a breadcrumb names the trail's onAction", () => {
  type Word = "SyTUI has no onClick: use onAction on Breadcrumbs" | undefined;
  expectTypeOf<BreadcrumbProps["onClick"]>().toEqualTypeOf<Word>();
});

test("onAction on an element takes no handler and its type says what to use", () => {
  type Word = "SyTUI calls no onAction on an element: use onClick, or useAction" | undefined;
  expectTypeOf<JSX.IntrinsicElements["div"]["onAction"]>().toEqualTypeOf<Word>();
  expectTypeOf<JSX.IntrinsicElements["button"]["onAction"]>().toEqualTypeOf<Word>();
  expectTypeOf<JSX.IntrinsicElements["overlay"]["onAction"]>().toEqualTypeOf<Word>();
});
