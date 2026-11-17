import { expectTypeOf, test } from "vitest";

import type { MotionAuthoringInput, MotionStyleValue } from "../../src/core/motion-authoring.ts";

type Transitions<Properties> = {
  readonly transitions: readonly [{ readonly properties: Properties }];
};

// These declarations must stay aligned with the canonical StyleIR records;
// the Rust boundary rejects them before any motion compilation occurs.
test("motion authoring input rejects ambiguous references", () => {
  expectTypeOf<
    Transitions<readonly [{ readonly name: "opacity" }]>
  >().toExtend<MotionAuthoringInput>();
  expectTypeOf<
    Transitions<readonly [{ readonly id?: undefined; readonly name?: undefined }]>
  >().not.toExtend<MotionAuthoringInput>();
  expectTypeOf<
    Transitions<readonly [{ readonly id: 1; readonly name: "opacity" }]>
  >().not.toExtend<MotionAuthoringInput>();
});

test("motion numeric values keep exact decimal strings", () => {
  expectTypeOf<{ readonly kind: "integer"; readonly value: "1" }>().toExtend<MotionStyleValue>();
  expectTypeOf<{ readonly kind: "integer"; readonly value: 1 }>().not.toExtend<MotionStyleValue>();
  expectTypeOf<{
    readonly kind: "fixed-point";
    readonly raw: 1;
    readonly scale: 3;
  }>().not.toExtend<MotionStyleValue>();
  expectTypeOf<{
    readonly kind: "fraction";
    readonly numerator: 1;
    readonly denominator: 2;
  }>().not.toExtend<MotionStyleValue>();
});
