import { describe, expect, it } from "vitest";

import { createMutableStyle } from "../../src/core/style-utilities.ts";
import { createStyleCompiler } from "../../src/core/style.ts";
import { StyleInputError } from "../../src/core/style-validation.ts";
import {
  applyMotionUtility,
  MAX_MOTION_DELAY_MS,
  MAX_MOTION_DURATION_MS,
  MOTION_CANONICAL_TOKENS,
  MOTION_UNSUPPORTED_PROPERTY_CODE,
  motionAuthoringInput,
  motionPolicy,
  motionUtilityDiagnostic,
  validateMotionUtility,
} from "../../src/core/utility-motion.ts";

const CANONICAL_SAMPLES: Readonly<Record<(typeof MOTION_CANONICAL_TOKENS)[number], string>> = {
  "ease-linear": "ease-linear",
  "ease-*": "ease-[cubic-bezier(0.4,0,0.2,1)]",
  "duration-75": "duration-75",
  "duration-100": "duration-100",
  "duration-150": "duration-150",
  "duration-200": "duration-200",
  "duration-300": "duration-300",
  "duration-500": "duration-500",
  "duration-700": "duration-700",
  "duration-1000": "duration-1000",
  "delay-75": "delay-75",
  "delay-100": "delay-100",
  "delay-150": "delay-150",
  "delay-200": "delay-200",
  "delay-300": "delay-300",
  "delay-500": "delay-500",
  "delay-700": "delay-700",
  "delay-1000": "delay-1000",
  transition: "transition",
  "transition-*": "transition-[opacity,transform]",
  "animate-bounce": "animate-bounce",
  "animate-none": "animate-none",
  "animate-ping": "animate-ping",
  "animate-pulse": "animate-pulse",
  "animate-spin": "animate-spin",
};

describe("motion utility family", () => {
  it("hands active utilities to the Rust-owned motion adapter", () => {
    const calls: unknown[] = [];
    const compilation = {
      policy: "full" as const,
      transitions: [],
      keyframes: [],
      animations: [],
      diagnostics: [],
    };
    const compiler = createStyleCompiler({
      motionAuthoring: {
        compile(input) {
          calls.push(input);
          return compilation;
        },
      },
    });
    const result = compiler.compile({
      utilities: "transition-opacity duration-200 ease-out",
    });

    expect(result).toMatchObject({ ok: true, value: { motion: compilation } });
    expect(calls).toEqual([
      {
        policy: "full",
        transitions: [
          {
            properties: ["opacity"],
            timing: { durationMs: 200, delayMs: 0, easing: "ease-out" },
          },
        ],
      },
    ]);
  });

  it("passes reduced-motion policy to the native adapter", () => {
    let policy: string | undefined;
    const compiler = createStyleCompiler({
      motionAuthoring: {
        compile(input) {
          policy = input.policy;
          return {
            policy: "reduced",
            transitions: [],
            keyframes: [],
            animations: [],
            diagnostics: [],
          };
        },
      },
    });

    expect(
      compiler.compile({
        utilities: "transition-opacity duration-200",
        environment: { reducedMotion: true },
      }),
    ).toMatchObject({ ok: true });
    expect(policy).toBe("reduced");
  });

  it("normalizes native unsupported-property failures", () => {
    const compiler = createStyleCompiler({
      motionAuthoring: {
        compile() {
          throw new Error("SYTUI_MOTION_UNKNOWN_PROPERTY: filter");
        },
      },
    });

    expect(compiler.compile({ utilities: "transition-filter duration-200" })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
  });

  it("keeps transition behavior utilities fail-closed", () => {
    for (const utility of ["transition-discrete", "transition-normal"]) {
      expect(() => validateMotionUtility(utility), utility).toThrow(
        "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      );
      expect(() => motionAuthoringInput([utility]), utility).toThrow(
        "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      );
    }
  });

  it("recognizes every canonical token but fails closed with stable diagnostics", () => {
    for (const token of MOTION_CANONICAL_TOKENS) {
      const utility = CANONICAL_SAMPLES[token];
      expect(() => validateMotionUtility(utility), token).toThrow(StyleInputError);
      expect(() => validateMotionUtility(utility), token).toThrow(
        "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
      );
    }
  });

  it("retains a bounded diagnostic intent without mutating a style", () => {
    const diagnostic = motionUtilityDiagnostic("duration-300");
    expect(diagnostic).toMatchObject({
      code: MOTION_UNSUPPORTED_PROPERTY_CODE,
      property: "transition-duration",
      utility: "duration-300",
    });
    const target = createMutableStyle();
    const before = JSON.stringify(target);
    expect(() => applyMotionUtility(target, "duration-300")).toThrow(
      "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
    );
    expect(JSON.stringify(target)).toBe(before);
  });

  it("returns false for unrelated utilities without touching the target", () => {
    const target = createMutableStyle();
    const before = JSON.stringify(target);
    expect(validateMotionUtility("bg-surface")).toBe(false);
    expect(applyMotionUtility(target, "bg-surface")).toBe(false);
    expect(JSON.stringify(target)).toBe(before);
  });

  it("validates arbitrary timing, easing, transition, and keyframe values before unavailability", () => {
    expect(() => validateMotionUtility(`duration-[${MAX_MOTION_DURATION_MS + 1}ms]`)).toThrow(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
    expect(() => validateMotionUtility(`delay-[${MAX_MOTION_DELAY_MS + 1}ms]`)).toThrow(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    );
    expect(() => validateMotionUtility("delay-1.5")).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
    expect(() => validateMotionUtility("transition-[opacity,]")).toThrow(
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
    );
    expect(() => validateMotionUtility("animate-[]")).toThrow("SYTUI_BOUNDARY_MALFORMED_VALUE");
  });

  it("keeps reduced-motion policy as deterministic evidence for later integration", () => {
    expect(motionPolicy(false)).toBe("full");
    expect(motionPolicy(true)).toBe("reduced");
    expect(motionPolicy(true, true)).toBe("disabled");
  });
});
