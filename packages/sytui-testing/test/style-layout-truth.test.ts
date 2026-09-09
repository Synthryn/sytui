import { describe, expect, it } from "vitest";
import { Text, View } from "@sytui/jsx";

import { testRender } from "../src/component-renderer.ts";

describe("native style layout truth", () => {
  it("retains supported overflow semantics in the native harness", () => {
    const renderer = testRender(
      View({
        children: [
          View({
            children: [Text({ text: "four" })],
            id: 42n,
            style: {
              interaction: { focusable: true },
              layout: { height: { kind: "cells", value: 1 }, width: { kind: "cells", value: 4 } },
            },
          }),
        ],
      }),
      { viewport: { columns: 8, rows: 2 } },
    );
    try {
      const rectMatcher: unknown = expect.objectContaining({ height: 1, width: 4 });
      expect(renderer.native.geometry?.placements).toContainEqual(
        expect.objectContaining({
          rect: rectMatcher,
        }),
      );
      expect(renderer.native.output.byteLength).toBeGreaterThan(0);
    } finally {
      expect(renderer.dispose().ok).toBe(true);
    }
  });
});
