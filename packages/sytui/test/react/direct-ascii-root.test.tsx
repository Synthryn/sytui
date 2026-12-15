import { describe, expect, it } from "vitest";
import { createHarness, decode } from "./direct-helpers.ts";

function rootStyles(ascii: boolean): readonly string[] {
  const h = createHarness({ ascii: () => ascii });
  h.root.render(<div />);
  return decode(h.take())
    .filter((op) => op.kind === "set-style")
    .map(
      (op) => `${op.name}=${String((op.value as { value: unknown }).value)}`,
    );
}

describe("ASCII style environment on the direct root", () => {
  it("sets glyphProfile ascii on the root so every descendant draws ASCII", () => {
    expect(rootStyles(true)).toEqual(["glyphProfile=ascii"]);
  });

  it("leaves the root alone when the environment is not ASCII", () => {
    expect(rootStyles(false)).toEqual([]);
  });
});
