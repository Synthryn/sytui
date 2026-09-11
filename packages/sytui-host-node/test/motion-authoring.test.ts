import { describe, expect, it } from "vitest";

import { nativeMotionAuthoring } from "../src/index.ts";

describe("native motion authoring adapter", () => {
  it("keeps the native compile operation as the only host behavior", () => {
    const calls: unknown[] = [];
    const raw = {
      compile(input: unknown): unknown {
        calls.push(input);
        return {
          policy: "full",
          transitions: [],
          keyframes: [],
          animations: [],
          diagnostics: [],
        };
      },
    };
    const adapter = nativeMotionAuthoring(raw);
    const input = { transitions: [{ properties: ["opacity"] }] } as const;

    expect(adapter.compile(input)).toMatchObject({ policy: "full" });
    expect(calls).toEqual([input]);
    expect(Object.isFrozen(adapter)).toBe(true);
  });

  it("rejects a native value without compile", () => {
    expect(() => nativeMotionAuthoring({})).toThrow(
      "the native motion authoring handle has an invalid shape",
    );
  });
});
