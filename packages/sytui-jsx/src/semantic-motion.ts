import {
  DEFAULT_THEME,
  parseStyleUtilityToken,
  splitStyleUtilityToken,
  type StyleState,
} from "@sytui/core";

import type { UIElement, UIPropValue } from "./types.ts";
import { recordValue } from "./semantic-values.ts";

const MAX_UTILITY_TOKENS = 256;
const MAX_ALIAS_DEPTH = 32;

type UtilityAliases = Readonly<Record<string, string>>;

/** Inputs used by semantic lowering after canonical native-motion partitioning. */
export function semanticStyleInputs(
  value: UIPropValue | undefined,
  className: UIPropValue | undefined,
  aliases: UtilityAliases = DEFAULT_THEME.utilityAliases ?? {},
): Readonly<{
  readonly value: UIPropValue | undefined;
  readonly className: UIPropValue | undefined;
}> {
  const classNameParts = splitMotionUtilities(className, aliases);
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
  const utilities = splitMotionUtilities(source.utilities, aliases);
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

/** Preserve only active host-owned motion declarations on the native element. */
export function motionClassNameFor(
  element: UIElement,
  state: StyleState,
  aliases: UtilityAliases = DEFAULT_THEME.utilityAliases ?? {},
): string | undefined {
  const className = splitMotionUtilities(element.props.className, aliases).motion;
  const style = recordValue(element.props.style);
  const styleMotion = splitMotionUtilities(style?.utilities, aliases).motion;
  const active = [...className, ...styleMotion].flatMap((token) => activeMotionToken(token, state));
  return active.length === 0 ? undefined : active.join(" ");
}

function activeMotionToken(token: string, state: StyleState): readonly string[] {
  const parsed = parseStyleUtilityToken(token);
  const prefixes: string[] = [];
  for (const variant of parsed.variants) {
    if (variant.kind !== "state") {
      prefixes.push(variant.raw);
      continue;
    }
    const value = stateValue(variant.name, state);
    if (value === false) return [];
    if (value === undefined) prefixes.push(variant.raw);
  }
  return [`${prefixes.length === 0 ? "" : `${prefixes.join(":")}:`}${parsed.utility}`];
}

function stateValue(name: string, state: StyleState): boolean | undefined {
  switch (name) {
    case "focus":
      return state.focus;
    case "focus-within":
      return state.focusWithin;
    case "focus-visible":
      return state.focusVisible;
    case "hover":
      return state.hover;
    case "selected":
      return state.selected;
    case "active":
      return state.active;
    case "disabled":
      return state.disabled;
    default:
      return undefined;
  }
}

function splitMotionUtilities(
  value: UIPropValue | undefined,
  aliases: UtilityAliases,
): {
  readonly visual: string | undefined;
  readonly motion: readonly string[];
} {
  if (typeof value !== "string" && !Array.isArray(value)) {
    return { motion: [], visual: undefined };
  }
  const visual: string[] = [];
  const motion: string[] = [];
  for (const token of canonicalUtilityTokens(value, aliases)) {
    (isMotionUtility(token) ? motion : visual).push(token);
  }
  return {
    motion: Object.freeze(motion),
    visual: visual.length === 0 ? undefined : visual.join(" "),
  };
}

function canonicalUtilityTokens(value: unknown, aliases: UtilityAliases): readonly string[] {
  const tokens: string[] = [];
  const append = (candidate: unknown): void => {
    if (typeof candidate === "string") {
      for (const token of candidate.split(/\s+/u)) {
        if (token.length === 0) continue;
        expandAlias(token, aliases, [], tokens);
      }
      return;
    }
    if (Array.isArray(candidate)) for (const item of candidate) append(item);
  };
  append(value);
  return tokens;
}

function expandAlias(
  token: string,
  aliases: UtilityAliases,
  stack: readonly string[],
  output: string[],
): void {
  if (output.length >= MAX_UTILITY_TOKENS) {
    throw new RangeError(`style utility alias expansion exceeds ${MAX_UTILITY_TOKENS} tokens`);
  }
  const split = splitStyleUtilityToken(token);
  const alias = aliases[split.utility];
  if (alias === undefined) {
    output.push(token);
    return;
  }
  if (stack.length >= MAX_ALIAS_DEPTH || stack.includes(split.utility)) {
    throw new RangeError("style utility alias expansion contains a cycle or exceeds its depth");
  }
  const prefix = split.prefixes.length === 0 ? "" : `${split.prefixes.join(":")}:`;
  const parts = alias.split(/\s+/u).filter((part) => part.length > 0);
  if (parts.length === 0) throw new RangeError("style utility alias expansion must not be empty");
  for (const part of parts)
    expandAlias(`${prefix}${part}`, aliases, [...stack, split.utility], output);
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
