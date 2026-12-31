import { describe, expect, it } from "vitest";
import { composeRenderProps } from "../src/index.ts";

interface Values {
  readonly isPressed: boolean;
}

const prefixed = (previous: string | undefined): string => `px-1 ${previous ?? "-"}`;

describe("composeRenderProps", () => {
  it("wraps what a render function returns for the values it got", () => {
    const composed = composeRenderProps<string, Values, string>(
      ({ isPressed }) => `pressed:${String(isPressed)}`,
      (previous, values) => `${previous} ${String(values.isPressed)}`,
    );
    expect(composed({ isPressed: true })).toBe("pressed:true true");
    expect(composed({ isPressed: false })).toBe("pressed:false false");
  });

  it("hands a plain value, or none, to the wrapper as it is", () => {
    expect(composeRenderProps("bold", prefixed)({ isPressed: false })).toBe("px-1 bold");
    expect(composeRenderProps(undefined, prefixed)({ isPressed: false })).toBe("px-1 -");
  });
});
