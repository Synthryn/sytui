import { describe, expect, it } from "vitest";

import { createMotionAuthoring } from "../../src/core/motion-authoring.ts";

describe("Rust-owned motion authoring forwarder", () => {
  it("forwards the complete declaration record without compiling it", () => {
    const calls: unknown[] = [];
    const result = {
      policy: "reduced" as const,
      transitions: [],
      keyframes: [],
      animations: [],
      diagnostics: [],
    };
    const authoring = createMotionAuthoring({
      compile(input) {
        calls.push(input);
        return result;
      },
    });
    const input = {
      policy: "reduced" as const,
      transitions: [{ properties: ["opacity"], timing: { durationMs: 300 } }],
    };

    expect(authoring.compile(input)).toBe(result);
    expect(calls).toEqual([input]);
    expect(Object.isFrozen(authoring)).toBe(true);
  });

  it("propagates native rejection for legacy malformed records", () => {
    const authoring = createMotionAuthoring({
      compile() {
        throw new TypeError("SYTUI_MOTION_INVALID_VALUE");
      },
    });
    const malformed = { transitions: [{ properties: [{}] }] };

    expect(() => {
      Reflect.apply(authoring.compile, undefined, [malformed]);
    }).toThrow("SYTUI_MOTION_INVALID_VALUE");
  });
});
