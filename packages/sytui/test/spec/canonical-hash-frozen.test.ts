import { describe, expect, it } from "vitest";

import { sha256CanonicalJson } from "../../src/spec/index.ts";

describe("canonical hash of frozen leaf objects", () => {
  it("hashes a frozen leaf the same on every call and like its unfrozen twin", () => {
    const frozen = Object.freeze({ kind: "head", spanId: "s1", offset: 3, linkId: null });
    const plain = { offset: 3, linkId: null, spanId: "s1", kind: "head" };
    const expected = sha256CanonicalJson([plain, plain]);
    expect(sha256CanonicalJson([frozen, frozen])).toBe(expected);
    expect(sha256CanonicalJson([frozen, frozen])).toBe(expected);
  });

  it("keeps rejecting a frozen leaf that is not canonical after it was cached", () => {
    const leaf = Object.freeze({ id: "a" });
    sha256CanonicalJson(leaf);
    expect(() => sha256CanonicalJson({ nested: Object.freeze({ id: "\ud800" }) })).toThrow(
      "unpaired surrogate",
    );
  });

  it("still counts cached leaves against the node limit", () => {
    const leaf = Object.freeze({ a: 1, b: 2 });
    const many = Array.from({ length: 300_000 }, () => leaf);
    sha256CanonicalJson(many);
    const tooMany = Array.from({ length: 1_048_576 / 3 + 10 }, () => leaf);
    expect(() => sha256CanonicalJson(tooMany)).toThrow(/canonical hash limit/);
  });
});
