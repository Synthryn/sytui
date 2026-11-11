import { describe, expect, it } from "vitest";

import { normalizeJsonValue } from "../../src/spec/index.ts";

function normalized(value: unknown): unknown {
  const result = normalizeJsonValue(value);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null) throw new Error("expected an object");
  return Object.fromEntries(Object.entries(value));
}

describe("normalizeJsonValue clones only when a child differs", () => {
  it("returns a frozen container itself when every child is already normal", () => {
    const tree = Object.freeze({ a: Object.freeze([1, "x", null]), b: Object.freeze({ c: true }) });
    expect(normalized(tree)).toBe(tree);
  });

  it("copies earlier identical children when a later child needs a clone", () => {
    const inner = Object.freeze({ keep: 1 });
    const loose = { n: 2 };
    const object = Object.freeze({ first: inner, second: "s", third: loose });
    const array = Object.freeze([inner, 7, loose]);
    for (const input of [object, array]) {
      const output = normalized(input);
      expect(output).not.toBe(input);
      expect(output).toEqual(input);
      expect(Object.isFrozen(output)).toBe(true);
    }
    const objectOutput = record(normalized(object));
    expect(objectOutput.first).toBe(inner);
    expect(Object.keys(objectOutput)).toEqual(["first", "second", "third"]);
    expect(Object.isFrozen(objectOutput.third)).toBe(true);
    expect(objectOutput.third).not.toBe(loose);
  });

  it("clones an unfrozen container and a frozen null-prototype object", () => {
    const unfrozen = { a: Object.freeze([1]) };
    expect(normalized(unfrozen)).not.toBe(unfrozen);
    const bare = { a: 1 };
    Object.setPrototypeOf(bare, null);
    Object.freeze(bare);
    const output = normalized(bare);
    expect(output).not.toBe(bare);
    expect(output).toEqual({ a: 1 });
  });
});
