import { describe, expect, it } from "vitest";

import {
  applyMotionUtility,
  createMotionState,
  MOTION_CANONICAL_TOKENS,
  motionPolicy,
  setMotionPolicy,
  validateMotionUtility,
  type MotionUtilityTarget,
} from "../src/utility-motion.ts";

function target(policy?: Parameters<typeof createMotionState>[0]): MotionUtilityTarget {
  return { motion: createMotionState(policy) };
}

describe("motion utility family", () => {
  it("admits every canonical motion token and its value patterns", () => {
    const samples: Readonly<Record<(typeof MOTION_CANONICAL_TOKENS)[number], string>> = {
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
      "transition-*": "transition-[opacity]",
      "animate-bounce": "animate-bounce",
      "animate-none": "animate-none",
      "animate-ping": "animate-ping",
      "animate-pulse": "animate-pulse",
      "animate-spin": "animate-spin",
    };
    for (const token of MOTION_CANONICAL_TOKENS) {
      expect(validateMotionUtility(samples[token]), token).toBe(true);
    }
  });

  it("retains transition properties with bounded timing metadata", () => {
    const value = target();
    expect(applyMotionUtility(value, "transition-colors")).toBe(true);
    expect(applyMotionUtility(value, "duration-300")).toBe(true);
    expect(applyMotionUtility(value, "delay-[0.25s]")).toBe(true);
    expect(applyMotionUtility(value, "ease-in-out")).toBe(true);

    expect(value.motion?.transition).toMatchObject({
      properties: [
        "color",
        "background-color",
        "border-color",
        "outline-color",
        "text-decoration-color",
        "fill",
        "stroke",
      ],
      durationMs: 300,
      delayMs: 250,
      easing: "ease-in-out",
      status: "enabled",
    });
  });

  it("retains arbitrary timing functions without silently dropping them", () => {
    const value = target();
    applyMotionUtility(value, "ease-[cubic-bezier(0.4,0,0.2,1)]");
    expect(value.motion?.transition.easing).toEqual({
      kind: "cubic-bezier",
      x1: 0.4,
      y1: 0,
      x2: 0.2,
      y2: 1,
    });

    applyMotionUtility(value, "ease-[custom-curve]");
    expect(value.motion?.transition.easing).toEqual({
      kind: "unsupported",
      value: "custom-curve",
    });
    expect(value.motion?.diagnostics).toContainEqual(
      expect.objectContaining({ code: "SYTUI_MOTION_UNSUPPORTED_VALUE" }),
    );
    applyMotionUtility(value, "transition-[display]");
    expect(value.motion?.diagnostics.some((entry) => entry.detail.includes("display"))).toBe(true);
  });

  it("provides deterministic built-in keyframes and diagnoses custom CSS keyframes", () => {
    const value = target();
    applyMotionUtility(value, "animate-spin");
    expect(value.motion?.animation).toMatchObject({
      name: "spin",
      durationMs: 1_000,
      easing: "linear",
      iterationCount: "infinite",
      status: "enabled",
    });
    expect(value.motion?.animation.keyframes).toHaveLength(2);

    applyMotionUtility(value, "animate-[wiggle_1s_ease-in-out_infinite]");
    expect(value.motion?.animation.name).toBe("wiggle");
    expect(value.motion?.diagnostics).toContainEqual(
      expect.objectContaining({ code: "SYTUI_MOTION_ANIMATION_UNAVAILABLE" }),
    );
  });

  it("collapses decorative timelines under reduced motion without using a clock", () => {
    const reduced = target(motionPolicy(true));
    applyMotionUtility(reduced, "transition");
    applyMotionUtility(reduced, "duration-700");
    applyMotionUtility(reduced, "animate-pulse");
    expect(reduced.motion?.transition).toMatchObject({
      durationMs: 0,
      delayMs: 0,
      easing: "linear",
      status: "simplified",
    });
    expect(reduced.motion?.animation).toMatchObject({
      durationMs: 0,
      delayMs: 0,
      iterationCount: 1,
      status: "simplified",
    });
    expect(reduced.motion?.diagnostics).toContainEqual(
      expect.objectContaining({ code: "SYTUI_MOTION_SIMPLIFIED" }),
    );
  });

  it("rejects unsafe timing and property values", () => {
    expect(() => validateMotionUtility("duration-[99999ms]")).toThrow("SYTUI");
    expect(() => validateMotionUtility("delay-1.5")).toThrow("SYTUI");
    expect(() => validateMotionUtility("transition-[opacity,]")).toThrow("SYTUI");
  });

  it("can suppress an existing timeline explicitly", () => {
    const value = target();
    applyMotionUtility(value, "animate-bounce");
    setMotionPolicy(value, "disabled");
    expect(value.motion?.animation).toMatchObject({
      durationMs: 0,
      delayMs: 0,
      iterationCount: 0,
      status: "disabled",
    });
    expect(value.motion?.diagnostics).toContainEqual(
      expect.objectContaining({ code: "SYTUI_MOTION_DISABLED" }),
    );
  });
});
