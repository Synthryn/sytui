import { describe, expect, it } from "vitest";
import { View } from "@sytui/jsx";

import { testRender } from "../src/component-renderer.ts";

describe("height sizing truth", () => {
  it("retains cell fallback evidence within the viewport row bounds", () => {
    const renderer = testRender(
      View({
        className: "h-px",
        id: 91n,
        semantics: { name: "Approximate row", role: "button" },
      }),
      { viewport: { columns: 20, rows: 4 } },
    );
    try {
      expect(renderer.output.styleLayoutApproximations.get("91")).toEqual([
        {
          property: "height",
          requested: "1px",
          utility: "h-px",
          value: { kind: "cells", value: 1 },
        },
      ]);
      expect(
        renderer.screen.getByRole("button", { name: "Approximate row" }).node?.bounds,
      ).toMatchObject({
        width: 20,
        height: 1,
      });

      expect(
        renderer.rerender(
          View({
            className: "h-screen",
            id: 91n,
            semantics: { name: "Approximate row", role: "button" },
          }),
        ).ok,
      ).toBe(true);
      expect(renderer.output.styleLayoutApproximations.get("91")).toEqual([
        {
          property: "height",
          requested: "100vh",
          utility: "h-screen",
          value: { kind: "percent", basisPoints: 10_000 },
        },
      ]);
      expect(
        renderer.screen.getByRole("button", { name: "Approximate row" }).node?.bounds,
      ).toMatchObject({
        width: 20,
        height: 4,
      });
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});
