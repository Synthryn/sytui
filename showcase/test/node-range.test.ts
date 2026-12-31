import { expect, test } from "vitest";
import { supportsNode } from "../src/node-range.ts";
import manifest from "../package.json" with { type: "json" };

test("refuses a Node before or between the supported lines, and lets a newer one run", () => {
  const supports = (version: string): boolean => supportsNode(version, manifest.engines.node);
  expect(["18.20.4", "22.22.0", "23.11.1", "24.14.9", "25.9.0"].filter(supports)).toEqual([]);
  const supported = ["22.22.1", "22.23.0", "24.15.0", "26.0.0", "27.1.0"];
  expect(supported.filter(supports)).toEqual(supported);
});
