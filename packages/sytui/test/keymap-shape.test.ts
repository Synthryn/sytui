import { describe, expect, it } from "vitest";
import { compileKeymap } from "../src/keymap.ts";

const compile = (input: unknown) =>
  // @ts-expect-error an app written in JavaScript can pass anything
  compileKeymap(input);

describe("a keymap of the wrong shape", () => {
  it.each([undefined, {}, { layers: {} }, { layers: [{ id: "a" }] }, [null]])(
    "says what a keymap looks like for %j",
    (input) => {
      const result = compile(input);
      expect(result.ok ? [] : result.error.expected).toEqual([
        "an array of commands or { layers: [{ id, commands }] }",
      ]);
    },
  );

  it("names the command whose keys are missing", () => {
    const result = compile([{ id: "app.save", title: "Save", source: "app" }]);
    expect(result.ok ? [] : result.error.received).toContain("app.save");
  });
});
