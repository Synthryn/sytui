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

  it("rings a focused pixel mark wide enough to be seen around a 16 px box", () => {
    const state = { isSelected: false, isDisabled: false, isInvalid: false, isFocusVisible: true };
    for (const mark of [checkboxMark(state, false, "pixels"), radioMark(state, "pixels")]) {
      expect(classOf(mark)).toContain("ring-4");
    }
  });
});
