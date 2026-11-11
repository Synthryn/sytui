import { describe, expect, it } from "vitest";

import { cx, MAX_CLASS_NAME_LENGTH, MAX_CLASS_NAME_TOKENS } from "../../src/jsx/index.ts";
import { submittedClassName } from "../../src/jsx/class-names.ts";

describe("cx", () => {
  it("composes conditional and nested utility values in order", () => {
    expect(cx("row", false, ["p-1", undefined, ["bg-surface", "fg-text"]])).toBe(
      "row p-1 bg-surface fg-text",
    );
  });

  it("keeps runtime theme aliases available to the canonical compiler", () => {
    expect(cx("card", "focus:border-accent")).toBe("card focus:border-accent");
  });

  it("delegates only the single monochrome prefix family to Rust", () => {
    expect(submittedClassName("rust", "mono:bg-default")).toBe("mono:bg-default");
    expect(submittedClassName("rust", "bold mono:bg-surface")).toBe("bold mono:bg-surface");
    expect(submittedClassName("rust", "mono:not-a-utility")).toBe("mono:not-a-utility");
    expect(submittedClassName("rust", "focus:bg-default")).toBeNull();
    expect(submittedClassName("rust", "focus:mono:bg-default")).toBeNull();
    expect(submittedClassName("rust", "ansi16:bg-default")).toBeNull();
    expect(submittedClassName("rust", "mono:bg-default focus:bg-surface")).toBeNull();
    expect(submittedClassName("rust", "mono:bg-default", { conditions: ["active"] })).toBeNull();
  });

  it("rejects oversized composition before scene admission", () => {
    expect(() => cx(Array.from({ length: MAX_CLASS_NAME_TOKENS + 1 }, () => "row"))).toThrow(
      /at most 256 utility tokens/u,
    );
    expect(() => cx("x".repeat(MAX_CLASS_NAME_LENGTH + 1))).toThrow(/at most 16384 characters/u);
  });
});
