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
    expect(parseKeySequence("ctrl+K")).toEqual(parseKeySequence("ctrl+shift+k"));
  });
});
