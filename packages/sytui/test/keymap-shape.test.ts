import { describe, expect, it } from "vitest";
import { compileKeymap } from "../src/keymap.ts";

// An app written in JavaScript can pass anything, so the call goes past the parameter type.
const compile = (input: unknown): unknown => Reflect.apply(compileKeymap, undefined, [input]);

describe("a keymap of the wrong shape", () => {
  it.each([undefined, {}, { layers: {} }, { layers: [{ id: "a" }] }, [null]])(
    "says what a keymap looks like for %j",
    (input) => {
      expect(compile(input)).toMatchObject({
        ok: false,
        error: { expected: ["an array of commands or { layers: [{ id, commands }] }"] },
      });
    },
  );

  it("names the command whose keys are missing", () => {
    const result = compile([{ id: "app.save", title: "Save", source: "app" }]);
    expect(result).toMatchObject({ ok: false });
    expect(result).toHaveProperty("error.received", expect.arrayContaining(["app.save"]));
  });
});
