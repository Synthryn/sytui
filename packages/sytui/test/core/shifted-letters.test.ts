import { describe, expect, it } from "vitest";

import { compileKeymap, parseKeySequence } from "../../src/keymap.ts";

describe("upper-case letters in bindings", () => {
  it("keeps g g and G as different commands", () => {
    expect(
      compileKeymap([
        { id: "top", title: "top", source: "application", keys: "g g" },
        { id: "bottom", title: "bottom", source: "application", keys: "G" },
      ]),
    ).toMatchObject({ ok: true });
    expect(parseKeySequence("G")).toEqual(parseKeySequence("shift+g"));
    // Written with a modifier, the case of the letter does not matter.
    expect(parseKeySequence("ctrl+K")).toEqual(parseKeySequence("ctrl+k"));
  });
});
