import { splitStyleUtilityToken } from "@sytui/core";

import type { UIElement, UIPropValue } from "./types.ts";
import { recordValue } from "./semantic-values.ts";

/** Inputs used by semantic lowering after native-only motion utilities move to the host. */
export function semanticStyleInputs(
  value: UIPropValue | undefined,
  className: UIPropValue | undefined,
): Readonly<{
  readonly value: UIPropValue | undefined;
  readonly className: UIPropValue | undefined;
}> {
  const classNameParts = splitMotionUtilities(className);
  const semanticClassName =
    typeof className === "string"
      ? classNameParts.motion.length === 0
        ? className
        : classNameParts.visual
      : className;
  const source = recordValue(value);
  if (source === null || source.utilities === undefined) {
    return Object.freeze({ value, className: semanticClassName });
  }
  const utilities = splitMotionUtilities(source.utilities);
  if (utilities.motion.length === 0) {
    return Object.freeze({ value, className: semanticClassName });
  }
  const { utilities: _utilities, ...withoutUtilities } = source;
  return Object.freeze({
    value: Object.freeze({
      ...withoutUtilities,
      ...(utilities.visual === undefined ? {} : { utilities: utilities.visual }),
    }),
    className: semanticClassName,
  });
}

/** Preserve host-owned motion declarations on the native retained element. */
export function motionClassNameFor(element: UIElement): string | undefined {
  const className = splitMotionUtilities(element.props.className).motion;
  const style = recordValue(element.props.style);
  const styleMotion = splitMotionUtilities(style?.utilities).motion;
  const utilities = [...className, ...styleMotion];
  return utilities.length === 0 ? undefined : utilities.join(" ");
}

function splitMotionUtilities(value: UIPropValue | undefined): {
  readonly visual: string | undefined;
  readonly motion: readonly string[];
} {
  if (typeof value !== "string" && !Array.isArray(value)) {
    return { motion: [], visual: undefined };
  }
  const visual: string[] = [];
  const motion: string[] = [];
  for (const token of utilityTokens(value)) {
    (isMotionUtility(token) ? motion : visual).push(token);
  }
  return {
    motion: Object.freeze(motion),
    visual: visual.length === 0 ? undefined : visual.join(" "),
  };
}

function utilityTokens(value: unknown): readonly string[] {
  const tokens: string[] = [];
  const append = (candidate: unknown): void => {
    if (typeof candidate === "string") {
      for (const token of candidate.split(/\s+/u)) if (token.length > 0) tokens.push(token);
      return;
    }
    if (Array.isArray(candidate)) for (const item of candidate) append(item);
  };
  append(value);
  return tokens;
}

function isMotionUtility(token: string): boolean {
  const utility = splitStyleUtilityToken(token).utility;
  return (
    utility === "transition" ||
    utility.startsWith("transition-") ||
    utility.startsWith("duration-") ||
    utility.startsWith("delay-") ||
    utility.startsWith("ease-") ||
    utility.startsWith("animate-")
  );
}
