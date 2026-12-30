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
    const result = compile([{ id: "app.save", title: "Save", source: "application" }]);
    expect(result).toMatchObject({ ok: false });
    expect(result).toHaveProperty("error.received", ["app.save", "no keys"]);
  });

  it.each(["id", "title", "source", "keys"])("names a missing %s and how to add it", (field) => {
    const command = { id: "app.save", title: "Save", source: "application", keys: "ctrl+s" };
    const result = compile([{ ...command, [field]: undefined }]);
    expect(result).toHaveProperty("error.expected", [expect.stringMatching(`^${field}: `)]);
    expect(result).toHaveProperty("error.remedy", expect.stringContaining(field));
  });

  it.each([
    ["a command", [{ id: "a.k", title: "K", source: "application", keys: "k", kyes: 1 }]],
    ["a layer", { layers: [{ id: "a.k", commands: [], kyes: 1 }] }],
  ])("refuses a field it does not know on %s", (_, input) => {
    expect(compile(input)).toMatchObject({
      ok: false,
      error: { received: ["a.k", "kyes"], remedy: 'remove "kyes", or correct its spelling' },
    });
  });

  it("takes a compiled command again with other keys", () => {
    const first = compileKeymap([{ id: "a.k", title: "K", source: "application", keys: "k" }]);
    if (!first.ok) throw new Error("the keymap did not compile");
    const again = first.value.commands.map((command) => ({ ...command, keys: "j" }));
    expect(compileKeymap(again)).toMatchObject({ ok: true });
  });
});
