import { describe, expect, it } from "vitest";
import { checkboxMark, radioMark } from "../../src/components/shared/selection-marks.ts";

const classOf = (element: { props: unknown }): string => {
  const props = element.props;
  return typeof props === "object" && props !== null && "className" in props
    ? String(props.className)
    : "";
};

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

  it("keeps an off box visible against the page: a fill, never the page colour", () => {
    const off = classOf(
      checkboxMark({ isSelected: false, isDisabled: false, isInvalid: false }, false, "cells"),
    );
    expect(off).toContain("bg-border");
  });
});
