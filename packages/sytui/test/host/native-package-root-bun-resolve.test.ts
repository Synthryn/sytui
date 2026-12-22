import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  const host = mkdtempSync(join(tmpdir(), "sytui-trust-root-"));
  const resolve = (): string => nativeTrustRoot(host, "test-cell", undefined, "file:///x/host.js");

  afterEach(() => rmSync(join(host, "dist"), { force: true, recursive: true }));

  it("reports a missing binary when neither the platform package nor a build is present", () => {
    expect(resolve).toThrow("SYTUI_NATIVE_ARTIFACT_MISSING");
  });

  it("falls back to the host package's own build", () => {
    mkdirSync(join(host, "dist/native"), { recursive: true });
    expect(resolve()).toBe(host);
  });
});
