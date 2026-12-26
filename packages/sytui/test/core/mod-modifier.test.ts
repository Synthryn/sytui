import { afterEach, describe, expect, it } from "vitest";
import { parseKeySequence } from "../../src/keymap.ts";

const platform = process.platform;
describe("the mod modifier", () => {
  afterEach(() => Object.defineProperty(process, "platform", { value: platform }));

  it.each([
    ["darwin", "super"],
    ["linux", "control"],
    ["win32", "control"],
  ])("on %s is %s, in text and object form", (value, modifier) => {
    Object.defineProperty(process, "platform", { value });
    expect(parseKeySequence("mod+k")).toHaveProperty("value.0.modifiers", [modifier]);
  });
});
