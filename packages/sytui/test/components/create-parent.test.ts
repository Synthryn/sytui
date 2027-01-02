import { Children, isValidElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { createParent } from "../../src/components/shared/create-parent.ts";

const countOf = (parent: ReactNode): number =>
  isValidElement<{ children?: ReactNode }>(parent) ? Children.count(parent.props.children) : -1;

describe("an element with a list of children", () => {
  it.each([0, 1, 2, 1_000, 1_001, 200_000])("holds %i of them", (count) => {
    const children = Array.from({ length: count }, (_, index) => index);
    const parent = createParent("div", { key: "a", id: "b" }, children);
    expect(parent.key).toBe("a");
    expect(parent.props).toMatchObject({ id: "b" });
    expect(countOf(parent)).toBe(count);
  });
});
