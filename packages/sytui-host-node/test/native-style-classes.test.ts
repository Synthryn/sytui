import { describe, expect, it } from "vitest";

import { NativeLoaderError } from "../src/native-loader-error.ts";
import { nativeStyleClassClassifier } from "../src/native-style-classes.ts";

describe("native style class classifier shim", () => {
  it("passes the source through and freezes a valid classification", () => {
    const calls: unknown[] = [];
    const classify = nativeStyleClassClassifier((...args) => {
      calls.push(args);
      return { accepted: "p-1", unsupported: [{ token: "bogus", reason: "unknown" }] };
    }, "artifact");
    const result = classify("p-1 bogus");
    expect(calls).toEqual([["p-1 bogus"]]);
    expect(result).toEqual({
      accepted: "p-1",
      unsupported: [{ token: "bogus", reason: "unknown" }],
    });
    expect(Object.isFrozen(result)).toBe(true);
  });

  it.each([
    null,
    { accepted: 1, unsupported: [] },
    { accepted: "", unsupported: [{ token: "x" }] },
  ])("fails closed on a malformed result %j", (output) => {
    const classify = nativeStyleClassClassifier(() => output, "artifact");
    expect(() => classify("p-1")).toThrow(NativeLoaderError);
  });

  it("refuses a non-string source before crossing the boundary", () => {
    let called = false;
    const classify = nativeStyleClassClassifier(() => {
      called = true;
      return { accepted: "", unsupported: [] };
    }, "artifact");
    expect(() => void Reflect.apply(classify, undefined, [1])).toThrow(TypeError);
    expect(called).toBe(false);
  });
});
