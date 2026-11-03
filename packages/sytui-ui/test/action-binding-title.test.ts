import { describe, expect, it } from "vitest";

import { createActionBinding } from "../src/actions.js";

describe("createActionBinding title bound", () => {
  it("keeps long generated titles within the 256-unit public command bound", () => {
    const binding = createActionBinding({ commandId: "x.y", title: `select ${"a".repeat(1000)}` });
    expect((binding.title ?? "").length).toBeLessThanOrEqual(256);
    expect(binding.title).toMatch(/^select a+…$/u);
  });

  it("does not split a surrogate pair at the cut", () => {
    const binding = createActionBinding({ commandId: "x.y", title: `${"a".repeat(254)}😀tail` });
    expect((binding.title ?? "").length).toBeLessThanOrEqual(256);
    expect(binding.title).toBe(`${"a".repeat(254)}…`);
  });

  it("leaves titles at the bound untouched", () => {
    const title = "t".repeat(256);
    expect(createActionBinding({ commandId: "x.y", title }).title).toBe(title);
  });
});
