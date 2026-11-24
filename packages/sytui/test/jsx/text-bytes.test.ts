import { describe, expect, it } from "vitest";
import { encodeText } from "../../src/jsx/mutation-encode-edit.ts";
import { textByteLength } from "../../src/jsx/text-bytes.ts";

describe("textByteLength", () => {
  it.each(["", "plain", "héllo", "日本語", "😀 emoji", "lone \ud800 surrogate", "\udc00"])(
    "matches the size encoding %j produces",
    (text) => {
      expect(textByteLength(text)).toBe(encodeText(text).byteLength);
    },
  );

  it("refuses text past the wire limit and values that are not text", () => {
    expect(() => textByteLength("x".repeat(65_537))).toThrow(/byte limit/u);
    const notText: unknown = 7;
    expect(() => {
      Reflect.apply(textByteLength, undefined, [notText]);
    }).toThrow(/must be a string/u);
  });
});
