import { CSS_PARSE_LIMITS, parseCssValue, type CssColor, type CssValue } from "@sytui/spec";

const CSS_VALUE_LENGTH_UNITS = new Set([
  "cap",
  "ch",
  "cm",
  "cqb",
  "cqh",
  "cqi",
  "cqmax",
  "cqmin",
  "cqw",
  "c",
  "em",
  "ex",
  "in",
  "lh",
  "mm",
  "pc",
  "pt",
  "px",
  "q",
  "rem",
  "rlh",
  "svb",
  "svh",
  "svi",
  "svmax",
  "svmin",
  "svw",
  "vb",
  "vh",
  "vi",
  "vmax",
  "vmin",
  "vw",
]);
const CSS_VALUE_ANGLE_UNITS = new Set(["deg", "grad", "rad", "turn"]);
export function isValidatedCssValue(value: unknown): value is CssValue {
  const budget: CssValueValidationBudget = { active: new Set(), nodes: 0 };
  if (!validateCssValueShape(value, 0, budget)) return false;
  const raw = ownValue(value, "raw");
  if (typeof raw !== "string") return false;
  const parsed = parseCssValue(raw, {
    maxBytes: CSS_PARSE_LIMITS.maxBytes,
    maxNesting: CSS_PARSE_LIMITS.maxNesting,
    maxNodes: CSS_PARSE_LIMITS.maxNodes,
  });
  return parsed.ok && cssValueMatches(value, parsed.value);
}

interface CssValueValidationBudget {
  readonly active: Set<object>;
  nodes: number;
}

function validateCssValueShape(
  value: unknown,
  depth: number,
  budget: CssValueValidationBudget,
): value is CssValue {
  if (value === null || typeof value !== "object") return false;
  if (depth > CSS_PARSE_LIMITS.maxNesting || budget.nodes >= CSS_PARSE_LIMITS.maxNodes) {
    return false;
  }
  if (budget.active.has(value)) return false;
  budget.active.add(value);
  budget.nodes += 1;
  try {
    if (!validateCssValueLocation(value)) return false;
    const kind = ownValue(value, "kind");
    if (typeof kind !== "string") return false;
    return validateCssValueKind(value, kind, depth, budget);
  } finally {
    budget.active.delete(value);
  }
}

function validateCssValueKind(
  value: object,
  kind: string,
  depth: number,
  budget: CssValueValidationBudget,
): boolean {
  switch (kind) {
    case "keyword":
    case "string":
    case "url":
    case "operator":
    case "raw":
      return typeof ownValue(value, "value") === "string";
    case "number":
    case "percentage":
      return validateNumberValue(value);
    case "length":
      return validateLengthValue(value);
    case "angle":
      return validateAngleValue(value);
    case "dimension":
      return validateDimensionValue(value);
    case "color":
      return validateCssColor(ownValue(value, "color"), depth + 1, budget);
    case "var":
      return validateVariableValue(value, depth, budget);
    case "calc":
    case "min":
    case "max":
    case "clamp":
      return validateCalculationValue(value, kind, depth, budget);
    case "function":
      return validateFunctionValue(value, depth, budget);
    case "list":
      return validateListValue(value, depth, budget);
    case "group":
      return validateCssValueShape(ownValue(value, "value"), depth + 1, budget);
    default:
      return false;
  }
}

function validateNumberValue(value: object): boolean {
  return (
    finiteNumber(ownValue(value, "value")) && nonEmptyString(ownValue(value, "representation"))
  );
}

function validateLengthValue(value: object): boolean {
  const unit = ownValue(value, "unit");
  return (
    validateNumberValue(value) &&
    typeof unit === "string" &&
    CSS_VALUE_LENGTH_UNITS.has(unit.toLowerCase())
  );
}

function validateAngleValue(value: object): boolean {
  const unit = ownValue(value, "unit");
  return (
    validateNumberValue(value) &&
    typeof unit === "string" &&
    CSS_VALUE_ANGLE_UNITS.has(unit.toLowerCase())
  );
}

function validateDimensionValue(value: object): boolean {
  return validateNumberValue(value) && nonEmptyString(ownValue(value, "unit"));
}

function validateVariableValue(
  value: object,
  depth: number,
  budget: CssValueValidationBudget,
): boolean {
  const name = ownValue(value, "name");
  const fallback = ownValue(value, "fallback");
  return (
    typeof name === "string" &&
    /^--[A-Za-z0-9_-]+$/u.test(name) &&
    (fallback === null || validateCssValueShape(fallback, depth + 1, budget))
  );
}

function validateCalculationValue(
  value: object,
  kind: string,
  depth: number,
  budget: CssValueValidationBudget,
): boolean {
  const expected = kind === "clamp" ? 3 : kind === "calc" ? 1 : 2;
  return validateCssValueArguments(value, expected, depth + 1, budget);
}

function validateFunctionValue(
  value: object,
  depth: number,
  budget: CssValueValidationBudget,
): boolean {
  return (
    nonEmptyString(ownValue(value, "name")) &&
    validateCssValueArguments(value, undefined, depth + 1, budget)
  );
}

function validateListValue(
  value: object,
  depth: number,
  budget: CssValueValidationBudget,
): boolean {
  const separator = ownValue(value, "separator");
  const values = ownValue(value, "values");
  if (!Array.isArray(values) || values.length > CSS_PARSE_LIMITS.maxNodes) return false;
  if (values.length === 0 && ownValue(value, "raw") !== "") return false;
  if (separator !== "space" && separator !== "comma" && separator !== "mixed") return false;
  for (const child of values) {
    if (!validateCssValueShape(child, depth + 1, budget)) return false;
  }
  return true;
}

function validateCssValueLocation(value: object): boolean {
  const start = ownValue(value, "start");
  const end = ownValue(value, "end");
  const raw = ownValue(value, "raw");
  if (
    typeof start !== "number" ||
    typeof end !== "number" ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end < start ||
    typeof raw !== "string"
  ) {
    return false;
  }
  const bytes = new TextEncoder().encode(raw).byteLength;
  return bytes <= CSS_PARSE_LIMITS.maxBytes && end - start === bytes;
}

function validateCssValueArguments(
  value: object,
  expected: number | undefined,
  depth: number,
  budget: CssValueValidationBudget,
): boolean {
  const argumentsValue = ownValue(value, "arguments");
  if (!Array.isArray(argumentsValue) || argumentsValue.length === 0) return false;
  if (expected !== undefined && argumentsValue.length !== expected) return false;
  if (argumentsValue.length > CSS_PARSE_LIMITS.maxNodes) return false;
  for (const argument of argumentsValue) {
    if (!validateCssValueShape(argument, depth, budget)) return false;
  }
  return true;
}

function validateCssColor(
  value: unknown,
  depth: number,
  budget: CssValueValidationBudget,
): value is CssColor {
  if (value === null || typeof value !== "object") return false;
  const kind = ownValue(value, "kind");
  if (kind === "hex") {
    return ["red", "green", "blue", "alpha"].every((channel) =>
      byteNumber(ownValue(value, channel)),
    );
  }
  if (kind === "named") return nonEmptyString(ownValue(value, "name"));
  if (kind !== "function") return false;
  return (
    nonEmptyString(ownValue(value, "name")) &&
    validateCssValueArguments(value, undefined, depth, budget)
  );
}

function cssValueMatches(value: CssValue, parsed: CssValue): boolean {
  if (value.kind !== parsed.kind || value.raw !== parsed.raw) return false;
  switch (value.kind) {
    case "keyword":
    case "string":
    case "url":
    case "operator":
    case "raw":
      return matchesStringValue(value, parsed);
    case "number":
    case "percentage":
      return matchesNumericValue(value, parsed);
    case "length":
    case "angle":
    case "dimension":
      return matchesDimensionValue(value, parsed);
    case "color":
      return matchesColorValue(value, parsed);
    case "var":
      return matchesVariableValue(value, parsed);
    case "calc":
    case "min":
    case "max":
    case "clamp":
    case "function":
      return matchesArgumentsValue(value, parsed);
    case "list":
      return matchesListValue(value, parsed);
    case "group":
      return matchesGroupValue(value, parsed);
  }
}

type CssStringValue = Extract<
  CssValue,
  { readonly kind: "keyword" | "string" | "url" | "operator" | "raw" }
>;
type CssNumericValue = Extract<CssValue, { readonly kind: "number" | "percentage" }>;
type CssDimensionValue = Extract<CssValue, { readonly kind: "length" | "angle" | "dimension" }>;
type CssArgumentsValue = Extract<
  CssValue,
  { readonly kind: "calc" | "min" | "max" | "clamp" | "function" }
>;

function matchesStringValue(value: CssStringValue, parsed: CssValue): boolean {
  return parsed.kind === value.kind && value.value === parsed.value;
}

function matchesNumericValue(value: CssNumericValue, parsed: CssValue): boolean {
  return (
    parsed.kind === value.kind &&
    Object.is(value.value, parsed.value) &&
    value.representation === parsed.representation
  );
}

function matchesDimensionValue(value: CssDimensionValue, parsed: CssValue): boolean {
  return (
    parsed.kind === value.kind &&
    Object.is(value.value, parsed.value) &&
    value.representation === parsed.representation &&
    value.unit === parsed.unit
  );
}

function matchesColorValue(
  value: Extract<CssValue, { readonly kind: "color" }>,
  parsed: CssValue,
): boolean {
  return parsed.kind === "color" && cssColorMatches(value.color, parsed.color);
}

function matchesVariableValue(
  value: Extract<CssValue, { readonly kind: "var" }>,
  parsed: CssValue,
): boolean {
  return (
    parsed.kind === "var" &&
    value.name === parsed.name &&
    (value.fallback === null
      ? parsed.fallback === null
      : parsed.fallback !== null && cssValueMatches(value.fallback, parsed.fallback))
  );
}

function matchesArgumentsValue(value: CssArgumentsValue, parsed: CssValue): boolean {
  if (parsed.kind !== value.kind) return false;
  if (value.kind === "function") {
    if (parsed.kind !== "function" || value.name !== parsed.name) return false;
  }
  return cssValueArrayMatches(value.arguments, parsed.arguments);
}

function matchesListValue(
  value: Extract<CssValue, { readonly kind: "list" }>,
  parsed: CssValue,
): boolean {
  return (
    parsed.kind === "list" &&
    value.separator === parsed.separator &&
    cssValueArrayMatches(value.values, parsed.values)
  );
}

function matchesGroupValue(
  value: Extract<CssValue, { readonly kind: "group" }>,
  parsed: CssValue,
): boolean {
  return parsed.kind === "group" && cssValueMatches(value.value, parsed.value);
}

function cssValueArrayMatches(left: readonly CssValue[], right: readonly CssValue[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => {
      const parsed = right[index];
      return parsed !== undefined && cssValueMatches(value, parsed);
    })
  );
}

function cssColorMatches(left: CssColor, right: CssColor): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "hex" && right.kind === "hex") {
    return (
      left.red === right.red &&
      left.green === right.green &&
      left.blue === right.blue &&
      left.alpha === right.alpha
    );
  }
  if (left.kind === "named" && right.kind === "named") return left.name === right.name;
  if (left.kind !== "function" || right.kind !== "function") return false;
  return left.name === right.name && cssValueArrayMatches(left.arguments, right.arguments);
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function byteNumber(value: unknown): value is number {
  return Number.isSafeInteger(value) && typeof value === "number" && value >= 0 && value <= 255;
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function ownValue(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value;
}
