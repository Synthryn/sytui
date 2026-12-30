import { describe, expect, it } from "vitest";
import { webClassName, type WebRewrite } from "../../src/react/direct/web-preset.ts";

function rewrite(className: string, holdsContent = true) {
  const rewrites: WebRewrite[] = [];
  const result = webClassName("button", className, holdsContent, (one) => rewrites.push(one));
  return { result, removed: rewrites.map((one) => one.removed) };
}

describe("web preset", () => {
  it("drops a low fixed height that has padding or a border to hold, and says so", () => {
    expect(rewrite("h-9 px-4 py-2")).toEqual({ result: "px-4", removed: ["h-9 py-2"] });
    expect(rewrite("h-8 border px-3")).toEqual({ result: "border px-3", removed: ["h-8"] });
  });

  it("leaves tall heights, bare heights, variants and elements with nothing inside", () => {
    for (const kept of ["h-12 py-1", "h-2 w-full", "md:h-9 py-2", "max-h-9 py-2"]) {
      expect(rewrite(kept)).toEqual({ result: kept, removed: [] });
    }
    expect(rewrite("h-9 py-2", false)).toEqual({ result: "h-9 py-2", removed: [] });
  });
});
