import type { StyleVariantAttributes } from "./style.ts";
import { validateVariantContext } from "./style-variant-validation.ts";
import {
  DEFAULT_STYLE_BREAKPOINTS,
  DEFAULT_STYLE_CONTAINER_BREAKPOINTS,
  PSEUDO_VARIANT_REASONS,
  UNSUPPORTED_VARIANT_REASON,
} from "./style-variant-tables.ts";
import {
  hasVariantValue,
  splitAttributePredicate,
  stateValueKey,
} from "./style-variant-primitives.ts";
import { breakpointValue, parseStyleVariantArray } from "./style-variant-parser.ts";
import type {
  ParsedStyleUtility,
  ParsedStyleVariant,
  StyleVariantComposition,
  StyleVariantContext,
  StyleVariantEvaluation,
  StyleVariantRelationshipContext,
} from "./style-variants.ts";

/** Resolve a built-in breakpoint value for value-aware cascade ordering. */
export function styleVariantCascadeValue(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
): number | null {
  if (parsed.kind === "container")
    return breakpointValue(parsed, {
      ...DEFAULT_STYLE_CONTAINER_BREAKPOINTS,
      ...context.containerBreakpoints,
    });
  return parsed.kind === "responsive"
    ? breakpointValue(parsed, { ...DEFAULT_STYLE_BREAKPOINTS, ...context.breakpoints })
    : null;
}

/** Evaluate a parsed prefix against bounded terminal/style evidence. */
export function evaluateStyleVariant(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
): StyleVariantEvaluation {
  validateVariantContext(context);
  return evaluateStyleVariantUnchecked(parsed, context);
}

function evaluateStyleVariantUnchecked(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
): StyleVariantEvaluation {
  const inactive = (reason: string): StyleVariantEvaluation =>
    Object.freeze({ variant: parsed, status: "inactive", reason });
  const unsupported = (reason: string): StyleVariantEvaluation =>
    Object.freeze({ variant: parsed, status: "unsupported", reason });
  const active = (): StyleVariantEvaluation =>
    Object.freeze({ variant: parsed, status: "active", reason: null });

  switch (parsed.kind) {
    case "dark":
      return evaluateDark(context, active, inactive, unsupported);
    case "direction":
      return evaluateDirection(parsed, context, active, inactive, unsupported);
    case "motion":
      return evaluateMotion(parsed, context, active, inactive, unsupported);
    case "capability":
      return evaluateCapability(parsed.name, context, active, inactive, unsupported);
    case "state":
      return evaluateState(parsed, context, active, inactive, unsupported);
    case "responsive":
      return evaluateBreakpoint(
        parsed,
        context.viewportWidth,
        { ...DEFAULT_STYLE_BREAKPOINTS, ...context.breakpoints },
        active,
        inactive,
        unsupported,
      );
    case "container":
      return evaluateContainer(parsed, context, active, inactive, unsupported);
    case "unsupported":
      return unsupported(UNSUPPORTED_VARIANT_REASON);
    case "condition":
      return hasVariantValue(context.conditions, parsed.name)
        ? active()
        : inactive("named condition is inactive");
    case "group":
      return evaluateRelationship(parsed, context.group, active, inactive, unsupported);
    case "peer":
      return evaluateRelationship(parsed, context.peer, active, inactive, unsupported);
    case "pseudo":
      return unsupported(
        PSEUDO_VARIANT_REASONS[parsed.name] ?? "browser pseudo-element semantics are unavailable",
      );
    case "has":
      return unsupported(
        parsed.value === "*"
          ? "has relationship requires an executable selector predicate"
          : "has relationship evidence is unavailable",
      );
    case "aria":
      return unsupported("ARIA predicates are not wired to a Rust style runtime");
    case "data":
      return evaluateAttribute(parsed, context.data, "data", active, inactive, unsupported);
    case "supports":
      return unsupported("feature-support predicates are not wired to a Rust style runtime");
    case "arbitrary":
      return unsupported("arbitrary selectors are not evaluated by the cell runtime");
  }
}

/** Evaluate all prefixes in source order, stopping at the first inactive branch. */
export function composeStyleVariants(
  utility: ParsedStyleUtility | readonly string[],
  context: StyleVariantContext,
): StyleVariantComposition {
  validateVariantContext(context);
  const parsed = isParsedStyleUtility(utility) ? utility : parseStyleVariantArray(utility);
  const evaluations: StyleVariantEvaluation[] = [];
  // Local state is the outer gate. This preserves a fallback when a later
  // capability or relationship variant cannot be observed by the runtime.
  const stateEvaluations = new Map<ParsedStyleVariant, StyleVariantEvaluation>();
  for (const current of parsed.variants) {
    if (current.kind !== "state") continue;
    const evaluation = evaluateStyleVariantUnchecked(current, context);
    if (evaluation.status !== "active") {
      return Object.freeze({
        utility: parsed,
        evaluations: Object.freeze([evaluation]),
        status: evaluation.status,
      });
    }
    stateEvaluations.set(current, evaluation);
  }
  for (const current of parsed.variants) {
    const evaluation =
      stateEvaluations.get(current) ?? evaluateStyleVariantUnchecked(current, context);
    evaluations.push(evaluation);
    if (evaluation.status !== "active") {
      return Object.freeze({
        utility: parsed,
        evaluations: Object.freeze(evaluations),
        status: evaluation.status,
      });
    }
  }
  return Object.freeze({
    utility: parsed,
    evaluations: Object.freeze(evaluations),
    status: "active",
  });
}

/** Alias for consumers that describe composition as matching. */
export const evaluateStyleVariants = composeStyleVariants;

function isParsedStyleUtility(
  value: ParsedStyleUtility | readonly string[],
): value is ParsedStyleUtility {
  return !Array.isArray(value);
}

function evaluateDark(
  context: StyleVariantContext,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (context.colorScheme === undefined) return unsupported("color-scheme evidence is unavailable");
  return context.colorScheme === "dark" ? active() : inactive("color scheme is light");
}

function evaluateDirection(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (context.direction === undefined) return unsupported("text direction evidence is unavailable");
  return context.direction === parsed.name ? active() : inactive("text direction does not match");
}

function evaluateMotion(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (context.reducedMotion === undefined) {
    return unsupported("motion preference evidence is unavailable");
  }
  return (parsed.name === "motion-reduce") === context.reducedMotion
    ? active()
    : inactive("motion preference does not match");
}

function evaluateState(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (context.state === undefined) return unsupported("local state evidence is unavailable");
  const stateKey = stateValueKey(parsed.name);
  const state = Object.hasOwn(context.state, parsed.name)
    ? context.state[parsed.name]
    : context.state[stateKey];
  if (state !== true) return inactive("local state is inactive");
  return parsed.name === "hover" && context.mouse !== true
    ? inactive("mouse capability is inactive")
    : active();
}

function evaluateCapability(
  name: string,
  context: StyleVariantContext,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (name === "mouse") {
    return context.mouse === undefined
      ? unsupported("mouse capability evidence is unavailable")
      : context.mouse
        ? active()
        : unsupported("mouse capability is inactive");
  }
  if (context.colorDepth === undefined) {
    return unsupported("color-depth capability evidence is unavailable");
  }
  const expected = name === "mono" ? "monochrome" : name;
  return context.colorDepth === expected
    ? active()
    : unsupported("color-depth capability does not match");
}

function evaluateBreakpoint(
  parsed: ParsedStyleVariant,
  width: number | undefined,
  breakpoints: Readonly<Record<string, number>>,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (width === undefined) return unsupported("responsive measurement is unavailable");
  const breakpoint = breakpointValue(parsed, breakpoints);
  if (breakpoint === null) return unsupported("responsive breakpoint is unavailable");
  const isMax = parsed.name.startsWith("max:");
  return (isMax ? width < breakpoint : width >= breakpoint)
    ? active()
    : inactive("responsive breakpoint is inactive");
}

function evaluateContainer(
  parsed: ParsedStyleVariant,
  context: StyleVariantContext,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (parsed.value !== null) {
    if (context.containerName === undefined) {
      return unsupported("named container evidence is unavailable");
    }
    if (context.containerName !== parsed.value) {
      return inactive("named container does not match");
    }
  }
  return evaluateBreakpoint(
    parsed,
    context.containerWidth,
    {
      ...DEFAULT_STYLE_CONTAINER_BREAKPOINTS,
      ...context.containerBreakpoints,
    },
    active,
    inactive,
    unsupported,
  );
}

function evaluateRelationship(
  parsed: ParsedStyleVariant,
  relationship: StyleVariantRelationshipContext | undefined,
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (relationship === undefined) {
    return unsupported(`${parsed.kind} relationship evidence is unavailable`);
  }
  if (parsed.value === "*") {
    return unsupported(`${parsed.kind} relationship requires an executable predicate`);
  }
  if (parsed.value?.startsWith("aria:") === true || parsed.value?.startsWith("data:") === true) {
    const separator = parsed.value.indexOf(":");
    const attributeKind = parsed.value.slice(0, separator);
    const attribute = parsed.value.slice(separator + 1);
    if (attributeKind === "aria") {
      return unsupported("ARIA relationship predicates are not wired to a Rust style runtime");
    }
    if (!attribute.includes("=")) {
      return unsupported(`${parsed.kind} data predicates require data-[key=value]`);
    }
    const [name, expected] = splitAttributePredicate(attribute);
    const kind = attributeKind === "aria" ? "aria" : "data";
    const values = kind === "aria" ? relationship.aria : relationship.data;
    if (name === null) {
      return evaluateAttributeValue(values, attribute, null, kind, active, inactive);
    }
    return evaluateAttributeValue(values, name, expected, kind, active, inactive);
  }
  const [attribute, expected] = splitAttributePredicate(parsed.value ?? "");
  if (attribute !== null) {
    const values = relationship.aria ?? relationship.data;
    return evaluateAttributeValue(values, attribute, expected, "data", active, inactive);
  }
  if (parsed.value !== null && /^[.#:[>&]/u.test(parsed.value)) {
    return unsupported(`${parsed.kind} selector predicates are not wired to a Rust style runtime`);
  }
  if (relationship.state === undefined) {
    return unsupported(`${parsed.kind} relationship state evidence is unavailable`);
  }
  const stateName = parsed.value ?? "";
  const state = Object.hasOwn(relationship.state, stateName)
    ? relationship.state[stateName]
    : relationship.state[stateValueKey(stateName)];
  return state ? active() : inactive(`${parsed.kind} state is inactive`);
}

function evaluateAttribute(
  parsed: ParsedStyleVariant,
  attributes: StyleVariantAttributes | undefined,
  kind: "aria" | "data",
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
  unsupported: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (kind === "aria") return unsupported("ARIA predicates are not wired to a Rust style runtime");
  if (attributes === undefined) return unsupported(`${kind} attribute evidence is unavailable`);
  if (parsed.value === "*" || parsed.value === null || !parsed.value.includes("=")) {
    return unsupported("data presence predicates require data-[key=value]");
  }
  const [name, expected] = splitAttributePredicate(parsed.value ?? "");
  if (name === null) {
    return evaluateAttributeValue(attributes, parsed.value ?? "", null, kind, active, inactive);
  }
  return evaluateAttributeValue(attributes, name, expected, kind, active, inactive);
}

function evaluateAttributeValue(
  attributes: StyleVariantAttributes | undefined,
  name: string,
  expected: string | null,
  kind: "aria" | "data",
  active: () => StyleVariantEvaluation,
  inactive: (reason: string) => StyleVariantEvaluation,
): StyleVariantEvaluation {
  if (attributes === undefined) return inactive("attribute is absent");
  const value = attributes[name];
  if (value === undefined) return inactive("attribute is absent");
  return expected === null
    ? kind === "data" || value === true || value === "true"
      ? active()
      : inactive("attribute is false")
    : String(value) === expected
      ? active()
      : inactive("attribute value does not match");
}
