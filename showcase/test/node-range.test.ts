import { expect, test } from "vitest";
import { NODE_RANGE, supportsNode } from "../src/node-range.ts";
import manifest from "../package.json" with { type: "json" };

test("refuses a Node before or between the supported lines, and lets a newer one run", () => {
  expect(NODE_RANGE).toBe(manifest.engines.node);
  expect(
    ["18.20.4", "22.22.0", "23.11.1", "24.14.9", "25.9.0"].filter((version) =>
      supportsNode(version),
    ),
  ).toEqual([]);
  const supported = ["22.22.1", "22.23.0", "24.15.0", "26.0.0", "27.1.0"];
  expect(supported.filter((version) => supportsNode(version))).toEqual(supported);
});
