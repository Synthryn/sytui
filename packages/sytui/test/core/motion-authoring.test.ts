import { describe, expect, it } from "vitest";

import {
  createMotionAuthoring,
  type MotionAuthoringInput,
  type MotionStyleValue,
} from "../../src/core/motion-authoring.ts";

// These declarations must stay aligned with the canonical StyleIR records;
// the Rust boundary rejects them before any motion compilation occurs.
const invalidEmptyPropertyReference: MotionAuthoringInput = {
  // @ts-expect-error property references must contain exactly `id` or `name`.
  transitions: [{ properties: [{}] }],
};
const invalidAmbiguousPropertyReference: MotionAuthoringInput = {
  // @ts-expect-error property references cannot contain both identities.
  transitions: [{ properties: [{ id: 1, name: "opacity" }] }],
};
// @ts-expect-error canonical integer values retain exact decimal strings.
const invalidNumericInteger: MotionStyleValue = { kind: "integer", value: 1 };
// @ts-expect-error canonical fixed-point values retain exact decimal strings.
const invalidNumericFixedPoint: MotionStyleValue = { kind: "fixed-point", raw: 1, scale: 3 };
const invalidNumericFraction: MotionStyleValue = {
  kind: "fraction",
  // @ts-expect-error canonical fractions retain exact decimal strings.
  numerator: 1,
  // @ts-expect-error canonical fractions retain exact decimal strings.
  denominator: 2,
};
void invalidEmptyPropertyReference;
void invalidAmbiguousPropertyReference;
void invalidNumericInteger;
void invalidNumericFixedPoint;
void invalidNumericFraction;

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
