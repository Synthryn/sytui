import { describe, expect, it } from "vitest";
import { checkboxMark, radioMark } from "../../src/components/shared/selection-marks.ts";

const classOf = (element: { props: unknown }): string => {
  const props = element.props;
  return typeof props === "object" && props !== null && "className" in props
    ? String(props.className)
    : "";
};

const drawn = (element: { props: unknown }) => JSON.stringify(element.props);

describe("selection marks", () => {
  it("draws an off box or disc as a plain fill, since a ring in one row paints as two bars", () => {
    for (const isDisabled of [false, true]) {
      for (const isInvalid of [false, true]) {
        const state = { isSelected: false, isDisabled, isInvalid };
        expect(classOf(checkboxMark(state, false, "cells"))).not.toContain("ring");
        expect(classOf(radioMark(state, "cells"))).not.toContain("ring");
      }
    }
  });

  it("draws an unselected box and disc with different marks on cells", () => {
    const off = { isSelected: false, isDisabled: false, isInvalid: false };
    expect(drawn(checkboxMark(off, false, "cells"))).toContain("[ ]");
    expect(drawn(radioMark(off, "cells"))).toContain("( )");
  });

  it.each([
    [false, '" "'],
    [true, "●"],
  ])("gives a pixel radio content so that it has a height, selected %s", (isSelected, content) => {
    const state = { isSelected, isDisabled: false, isInvalid: false };
    expect(drawn(radioMark(state, "pixels"))).toContain(content);
  });

  it("gives an off pixel box content so that it has a height", () => {
    const off = { isSelected: false, isDisabled: false, isInvalid: false };
    expect(drawn(checkboxMark(off, false, "pixels"))).toContain('" "');
  });

  it("marks a focused pixel mark apart from a resting one", () => {
    const state = { isSelected: false, isDisabled: false, isInvalid: false, isFocusVisible: true };
    const resting = { ...state, isFocusVisible: false };
    expect(classOf(checkboxMark(state, false, "pixels"))).not.toBe(
      classOf(checkboxMark(resting, false, "pixels")),
    );
    expect(classOf(radioMark(state, "pixels"))).not.toBe(classOf(radioMark(resting, "pixels")));
  });

  it.each([
    ["disabled", { isSelected: false, isDisabled: true, isInvalid: false }],
    ["disabled and invalid", { isSelected: false, isDisabled: true, isInvalid: true }],
    ["invalid", { isSelected: false, isDisabled: false, isInvalid: true }],
    ["read-only", { isSelected: false, isDisabled: false, isInvalid: false, isReadOnly: true }],
  ])("keeps the outline of an empty %s pixel box", (_name, state) => {
    expect(classOf(checkboxMark(state, false, "pixels"))).toContain("inset-ring-1");
    expect(classOf(radioMark(state, "pixels"))).toContain("inset-ring-1");
  });
});
