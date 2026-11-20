import { describe, expect, it, vi } from "vitest";
import { nativeTrustRoot } from "../../src/host/native-package-root.ts";

// Bun's require.resolve throws a ResolveMessage: not an Error instance, but it carries the code.
vi.mock("node:module", () => ({
  createRequire: () => ({
    resolve: () => {
      throw Object.assign(Object.create(null), { code: "MODULE_NOT_FOUND" });
    },
  }),
}));

describe("native trust root under a non-Error resolver failure", () => {
  it("falls back to the host package when the platform package is not installed", () => {
    expect(nativeTrustRoot("/host", "test-cell", undefined, "file:///x/host.js")).toBe("/host");
  });
});
