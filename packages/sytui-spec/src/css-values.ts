import {
  CSS_PARSE_LIMITS,
  cssSuccess,
  isCssTrivia,
  parseCssDeclarations,
  tokenizeCss,
  type CssDeclaration,
  type CssParseError,
  type CssParseOptions,
  type CssResult,
  type CssToken,
} from "./css-syntax.ts";
import { cssFailureAt, createCssOffsetMap, cssRawSlice, type CssOffsetMap } from "./css-result.ts";
import type { ContractErrorCode } from "./errors.ts";

export interface CssValueLocation {
  readonly start: number;
  readonly end: number;
  readonly raw: string;
}

export interface CssKeywordValue extends CssValueLocation {
  readonly kind: "keyword";
  readonly value: string;
}
export interface CssStringValue extends CssValueLocation {
  readonly kind: "string";
  readonly value: string;
}
export interface CssNumberValue extends CssValueLocation {
  readonly kind: "number";
  readonly value: number;
  readonly representation: string;
}
export interface CssPercentageValue extends CssValueLocation {
  readonly kind: "percentage";
  readonly value: number;
  readonly representation: string;
}
export interface CssLengthValue extends CssValueLocation {
  readonly kind: "length";
  readonly value: number;
  readonly representation: string;
  readonly unit: string;
}
export interface CssAngleValue extends CssValueLocation {
  readonly kind: "angle";
  readonly value: number;
  readonly representation: string;
  readonly unit: "deg" | "grad" | "rad" | "turn";
}
export interface CssDimensionValue extends CssValueLocation {
  readonly kind: "dimension";
  readonly value: number;
  readonly representation: string;
  readonly unit: string;
}
export interface CssColorHex {
  readonly kind: "hex";
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha: number;
}
export interface CssColorNamed {
  readonly kind: "named";
  readonly name: string;
}
export interface CssColorFunction {
  readonly kind: "function";
  readonly name: string;
  readonly arguments: readonly CssValue[];
}
export type CssColor = CssColorHex | CssColorNamed | CssColorFunction;
export interface CssColorValue extends CssValueLocation {
  readonly kind: "color";
  readonly color: CssColor;
}
export interface CssUrlValue extends CssValueLocation {
  readonly kind: "url";
  readonly value: string;
}
export interface CssVariableValue extends CssValueLocation {
  readonly kind: "var";
  readonly name: string;
  readonly fallback: CssValue | null;
}
export interface CssCalculationValue extends CssValueLocation {
  readonly kind: "calc" | "min" | "max" | "clamp";
  readonly arguments: readonly CssValue[];
}
export interface CssFunctionValue extends CssValueLocation {
  readonly kind: "function";
  readonly name: string;
  readonly arguments: readonly CssValue[];
}
export interface CssListValue extends CssValueLocation {
  readonly kind: "list";
  readonly separator: "space" | "comma" | "mixed";
  readonly values: readonly CssValue[];
}
export interface CssGroupValue extends CssValueLocation {
  readonly kind: "group";
  readonly value: CssValue;
}
export interface CssOperatorValue extends CssValueLocation {
  readonly kind: "operator";
  readonly value: string;
}
export interface CssRawValue extends CssValueLocation {
  readonly kind: "raw";
  readonly value: string;
}

export type CssValue =
  | CssKeywordValue
  | CssStringValue
  | CssNumberValue
  | CssPercentageValue
  | CssLengthValue
  | CssAngleValue
  | CssDimensionValue
  | CssColorValue
  | CssUrlValue
  | CssVariableValue
  | CssCalculationValue
  | CssFunctionValue
  | CssListValue
  | CssGroupValue
  | CssOperatorValue
  | CssRawValue;

export interface CssTypedDeclaration extends CssDeclaration {
  readonly parsed: CssValue;
}

interface Parser {
  readonly source: string;
  readonly offsets: CssOffsetMap;
  readonly tokens: readonly CssToken[];
  readonly maxDepth: number;
  readonly maxNodes: number;
  index: number;
  depth: number;
  nodes: number;
}

interface Sequence {
  readonly values: readonly CssValue[];
  readonly space: boolean;
  readonly comma: boolean;
}

const LENGTH_UNITS = new Set([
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
type AngleUnit = "deg" | "grad" | "rad" | "turn";
const COLOR_FUNCTIONS = new Set([
  "color",
  "color-mix",
  "contrast-color",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "light-dark",
  "oklab",
  "oklch",
  "rgb",
  "rgba",
]);
export const COLOR_NAMES: ReadonlySet<string> = new Set(
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato transparent turquoise violet wheat white whitesmoke yellow yellowgreen currentcolor".split(
    " ",
  ),
);
const OPERATORS = new Set(["+", "-", "*", "/", "=", "<", ">"]);
const CALC_OPERATORS = new Set(["+", "-", "*", "/"]);

export function parseCssValue(source: string, options: CssParseOptions = {}): CssResult<CssValue> {
  const tokens = tokenizeCss(source, options);
  if (!tokens.ok) return tokens;
  const parser: Parser = {
    source,
    offsets: createCssOffsetMap(source),
    tokens: tokens.value,
    maxDepth: options.maxNesting ?? options.limits?.maxNesting ?? CSS_PARSE_LIMITS.maxNesting,
    maxNodes: options.maxNodes ?? options.limits?.maxNodes ?? CSS_PARSE_LIMITS.maxNodes,
    index: 0,
    depth: 0,
    nodes: 0,
  };
  const sequence = parseSequence(parser, null);
  if (!sequence.ok) return sequence;
  if (sequence.value.values.length === 0)
    return failure("SYTUI_STYLE_INVALID_VALUE", 0, 0, "a non-empty CSS value");
  return cssSuccess(sequenceNode(parser, sequence.value));
}

export function parseCssValueOrThrow(source: string, options: CssParseOptions = {}): CssValue {
  const result = parseCssValue(source, options);
  if (!result.ok) throw new CssValueParseException(result.error);
  return result.value;
}

export function parseCssDeclarationsWithValues(
  source: string,
  options: CssParseOptions = {},
): CssResult<readonly CssTypedDeclaration[]> {
  const declarations = parseCssDeclarations(source, options);
  if (!declarations.ok) return declarations;
  const output: CssTypedDeclaration[] = [];
  for (const declaration of declarations.value) {
    const value = parseCssValue(declaration.value, options);
    if (!value.ok)
      return failure(
        value.error.code,
        declaration.valueStart + value.error.offset,
        declaration.valueStart + value.error.end,
        value.error.expected,
        value.error.received,
      );
    output.push(
      Object.freeze({
        ...declaration,
        parsed: rebaseCssValue(value.value, declaration.valueStart),
      }),
    );
  }
  return cssSuccess(Object.freeze(output));
}

export const parseCssTypedValue = parseCssValue;

export function rebaseCssValue(value: CssValue, offset: number): CssValue {
  const rebasedLocation = { start: value.start + offset, end: value.end + offset };
  switch (value.kind) {
    case "list":
      return {
        ...value,
        ...rebasedLocation,
        values: value.values.map((item) => rebaseCssValue(item, offset)),
      };
    case "var":
      return {
        ...value,
        ...rebasedLocation,
        fallback: value.fallback === null ? null : rebaseCssValue(value.fallback, offset),
      };
    case "calc":
    case "min":
    case "max":
    case "clamp":
    case "function":
      return {
        ...value,
        ...rebasedLocation,
        arguments: value.arguments.map((item) => rebaseCssValue(item, offset)),
      };
    case "group":
      return { ...value, ...rebasedLocation, value: rebaseCssValue(value.value, offset) };
    case "color":
      return value.color.kind === "function"
        ? {
            ...value,
            ...rebasedLocation,
            color: {
              ...value.color,
              arguments: value.color.arguments.map((item) => rebaseCssValue(item, offset)),
            },
          }
        : { ...value, ...rebasedLocation };
    case "angle":
    case "dimension":
    case "keyword":
    case "length":
    case "number":
    case "operator":
    case "percentage":
    case "raw":
    case "string":
    case "url":
      return { ...value, ...rebasedLocation };
  }
}

export class CssValueParseException extends Error {
  readonly error: CssParseError;
  constructor(error: CssParseError) {
    super(error.message);
    this.name = "CssValueParseException";
    this.error = error;
  }
}

function parseSequence(
  parser: Parser,
  stop: "close-paren" | "close-bracket" | null,
): CssResult<Sequence> {
  const values: CssValue[] = [];
  let space = false;
  let comma = false;
  let afterValue = false;
  while (parser.index < parser.tokens.length) {
    const trivia = skipTrivia(parser);
    const token = parser.tokens[parser.index];
    if (token === undefined) break;
    if (stop !== null && token.kind === stop) {
      if (comma && !afterValue)
        return failure(
          "SYTUI_STYLE_INVALID_VALUE",
          token.start,
          token.end,
          "a value after the comma",
        );
      return cssSuccess({ values, space, comma });
    }
    if (token.kind === "comma") {
      if (!afterValue)
        return failure(
          "SYTUI_STYLE_INVALID_VALUE",
          token.start,
          token.end,
          "a value before the comma",
        );
      comma = true;
      afterValue = false;
      parser.index += 1;
      continue;
    }
    if (afterValue || trivia > 0) space = space || afterValue;
    const value = parsePrimary(parser);
    if (!value.ok) return value;
    values.push(value.value);
    afterValue = true;
  }
  if (stop !== null)
    return failure(
      "SYTUI_STYLE_UNCLOSED_DELIMITER",
      byteLength(parser.source),
      byteLength(parser.source),
      "a closing delimiter",
    );
  if (comma && !afterValue)
    return failure(
      "SYTUI_STYLE_INVALID_VALUE",
      byteLength(parser.source),
      byteLength(parser.source),
      "a value after the comma",
    );
  return cssSuccess({ values, space, comma });
}

function skipTrivia(parser: Parser): number {
  let count = 0;
  while (parser.index < parser.tokens.length && isCssTrivia(parser.tokens[parser.index])) {
    parser.index += 1;
    count += 1;
  }
  return count;
}

function parsePrimary(parser: Parser): CssResult<CssValue> {
  const token = parser.tokens[parser.index];
  if (token === undefined)
    return failure(
      "SYTUI_STYLE_INVALID_VALUE",
      byteLength(parser.source),
      byteLength(parser.source),
      "a CSS value",
    );
  if (++parser.nodes > parser.maxNodes)
    return failure(
      "SYTUI_STYLE_LIMIT_EXCEEDED",
      token.start,
      token.end,
      "a bounded CSS value tree",
    );
  parser.index += 1;
  switch (token.kind) {
    case "ident":
      return keywordOrColor(parser, token);
    case "string":
      return node(parser, {
        kind: "string",
        value: token.value,
        ...location(parser, token.start, token.end),
      });
    case "number":
      return node(parser, {
        kind: "number",
        value: token.value,
        representation: token.representation,
        ...location(parser, token.start, token.end),
      });
    case "percentage":
      return node(parser, {
        kind: "percentage",
        value: token.value,
        representation: token.representation,
        ...location(parser, token.start, token.end),
      });
    case "dimension":
      return dimension(parser, token);
    case "hash":
      return hashColor(parser, token);
    case "url":
      return node(parser, {
        kind: "url",
        value: token.value,
        ...location(parser, token.start, token.end),
      });
    case "function":
      return functionValue(parser, token);
    case "open-paren":
      return groupValue(parser, token);
    case "delim":
      return node(
        parser,
        OPERATORS.has(token.value)
          ? {
              kind: "operator",
              value: token.value,
              ...location(parser, token.start, token.end),
            }
          : { kind: "raw", value: token.value, ...location(parser, token.start, token.end) },
      );
    case "at-keyword":
    case "close-brace":
    case "close-bracket":
    case "close-paren":
    case "colon":
    case "comma":
    case "comment":
    case "eof":
    case "open-brace":
    case "open-bracket":
    case "semicolon":
    case "whitespace":
      return failure("SYTUI_STYLE_INVALID_VALUE", token.start, token.end, "a CSS value", token.raw);
  }
}

function keywordOrColor(
  parser: Parser,
  token: Extract<CssToken, { kind: "ident" }>,
): CssResult<CssValue> {
  const lower = token.value.toLowerCase();
  if (COLOR_NAMES.has(lower))
    return node(parser, {
      kind: "color",
      color: { kind: "named", name: token.value },
      ...location(parser, token.start, token.end),
    });
  return node(parser, {
    kind: "keyword",
    value: token.value,
    ...location(parser, token.start, token.end),
  });
}

function dimension(
  parser: Parser,
  token: Extract<CssToken, { kind: "dimension" }>,
): CssResult<CssValue> {
  const unit = token.unit.toLowerCase();
  const base = {
    value: token.value,
    representation: token.representation,
    unit: token.unit,
    ...location(parser, token.start, token.end),
  };
  const angle = angleUnit(unit);
  if (angle !== null) return node(parser, { kind: "angle", ...base, unit: angle });
  if (LENGTH_UNITS.has(unit)) return node(parser, { kind: "length", ...base });
  return node(parser, { kind: "dimension", ...base });
}

function angleUnit(value: string): AngleUnit | null {
  if (value === "deg" || value === "grad" || value === "rad" || value === "turn") return value;
  return null;
}

function hashColor(
  parser: Parser,
  token: Extract<CssToken, { kind: "hash" }>,
): CssResult<CssValue> {
  const digits = token.value.slice(1);
  if (!/^(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.test(digits))
    return node(parser, {
      kind: "raw",
      value: token.value,
      ...location(parser, token.start, token.end),
    });
  const expanded =
    digits.length < 5
      ? digits
          .split("")
          .map((digit) => digit + digit)
          .join("")
      : digits;
  const channel = (offset: number): number =>
    Number.parseInt(expanded.slice(offset, offset + 2), 16);
  return node(parser, {
    kind: "color",
    color: {
      kind: "hex",
      red: channel(0),
      green: channel(2),
      blue: channel(4),
      alpha: expanded.length === 8 ? channel(6) : 255,
    },
    ...location(parser, token.start, token.end),
  });
}

function functionValue(
  parser: Parser,
  token: Extract<CssToken, { kind: "function" }>,
): CssResult<CssValue> {
  if (++parser.depth > parser.maxDepth)
    return failure(
      "SYTUI_STYLE_NESTING_TOO_DEEP",
      token.start,
      token.end,
      "bounded CSS function nesting",
    );
  const body = parseSequence(parser, "close-paren");
  parser.depth -= 1;
  if (!body.ok) return body;
  const close = parser.tokens[parser.index];
  if (close?.kind !== "close-paren")
    return failure(
      "SYTUI_STYLE_UNCLOSED_DELIMITER",
      token.start,
      token.end,
      "a closing parenthesis",
    );
  parser.index += 1;
  const name = token.name.toLowerCase();
  if (
    body.value.values.length === 0 &&
    (name === "var" || name === "calc" || name === "min" || name === "max" || name === "clamp")
  )
    return failure("SYTUI_STYLE_INVALID_VALUE", token.start, close.end, "a non-empty CSS function");
  const args = body.value.comma
    ? body.value.values
    : body.value.values.length === 1
      ? body.value.values
      : [sequenceNode(parser, body.value)];
  const locationValue = location(parser, token.start, close.end);
  if (name === "var") return variableValue(parser, body.value, locationValue);
  if (name === "calc" || name === "min" || name === "max" || name === "clamp") {
    const expected = name === "clamp" ? 3 : name === "calc" ? 1 : 2;
    if (args.length !== expected)
      return failure(
        "SYTUI_STYLE_INVALID_VALUE",
        token.start,
        close.end,
        `${expected} CSS function arguments`,
      );
    if (name === "calc" && !isValidCalcExpression(parser, args[0]))
      return failure(
        "SYTUI_STYLE_INVALID_VALUE",
        token.start,
        close.end,
        "a valid calc expression",
      );
    if (name !== "calc" && !args.every(isCalcOperand))
      return failure(
        "SYTUI_STYLE_INVALID_VALUE",
        token.start,
        close.end,
        "valid calculation arguments",
      );
    return node(parser, { kind: name, arguments: args, ...locationValue });
  }
  if (COLOR_FUNCTIONS.has(name) && !isValidColorFunction(name, body.value, args))
    return failure(
      "SYTUI_STYLE_INVALID_VALUE",
      token.start,
      close.end,
      "a valid CSS color function",
    );
  if (COLOR_FUNCTIONS.has(name))
    return node(parser, {
      kind: "color",
      color: { kind: "function", name: token.name, arguments: args },
      ...locationValue,
    });
  return node(parser, { kind: "function", name: token.name, arguments: args, ...locationValue });
}

function variableValue(
  parser: Parser,
  sequence: Sequence,
  locationValue: CssValueLocation,
): CssResult<CssValue> {
  const first = sequence.values[0];
  if (first?.kind !== "keyword" || !/^--[A-Za-z0-9_-]+$/u.test(first.value))
    return failure(
      "SYTUI_STYLE_INVALID_VARIABLE",
      locationValue.start,
      locationValue.end,
      "a custom property name beginning with --",
    );
  if (sequence.values.length > 1 && !sequence.comma)
    return failure(
      "SYTUI_STYLE_INVALID_VARIABLE",
      locationValue.start,
      locationValue.end,
      "a comma before the var fallback",
    );
  const fallbackValues = sequence.values.slice(1);
  const fallback =
    fallbackValues.length === 0
      ? null
      : fallbackValues.length === 1
        ? fallbackValues[0]
        : sequenceNode(parser, {
            values: fallbackValues,
            comma: sequence.comma,
            space: sequence.space,
          });
  return node(parser, {
    kind: "var",
    name: first.value,
    fallback,
    ...locationValue,
  });
}

function isValidCalcExpression(parser: Parser, value: CssValue | undefined): boolean {
  if (value === undefined) return false;
  if (value.kind !== "list") return isCalcOperand(value);
  let operand = true;
  for (const item of value.values) {
    if (
      operand ? !isCalcOperand(item) : item.kind !== "operator" || !CALC_OPERATORS.has(item.value)
    )
      return false;
    if (!operand && item.kind === "operator" && (item.value === "+" || item.value === "-")) {
      const around = cssRawSlice(
        parser.source,
        Math.max(0, item.start - 1),
        item.end + 1,
        parser.offsets,
      );
      if (!/^\s[+-]\s$/u.test(around)) return false;
    }
    operand = !operand;
  }
  return !operand;
}

function isCalcOperand(value: CssValue): boolean {
  return (
    value.kind === "number" ||
    value.kind === "percentage" ||
    value.kind === "length" ||
    value.kind === "angle" ||
    value.kind === "dimension" ||
    value.kind === "var" ||
    value.kind === "calc" ||
    value.kind === "min" ||
    value.kind === "max" ||
    value.kind === "clamp" ||
    value.kind === "group"
  );
}

function isValidColorFunction(
  name: string,
  sequence: Sequence,
  args: readonly CssValue[],
): boolean {
  if (name === "rgb" || name === "rgba") {
    if (sequence.comma) {
      const expected = name === "rgba" ? 4 : 3;
      return (
        (args.length === expected || (name === "rgb" && args.length === 4)) &&
        args.every(isColorChannel)
      );
    }
    return isValidColorFunctionShape(sequence, args, 3, false, true);
  }
  if (name === "color") return isValidColorFunctionShape(sequence, args, 4, false, false, true);
  if (name === "color-mix")
    return (
      sequence.comma &&
      args.length >= 4 &&
      args[0]?.kind === "keyword" &&
      args[0].value.toLowerCase() === "in"
    );
  if (name === "contrast-color") return args.length === 1 && args[0]?.kind !== "list";
  if (name === "light-dark") return sequence.comma && args.length === 2;
  return isValidColorFunctionShape(sequence, args, 3, name === "hsl" || name === "hsla");
}

function isValidColorFunctionShape(
  sequence: Sequence,
  args: readonly CssValue[],
  required: number,
  allowComma: boolean,
  requireChannels = false,
  allowCustomProfile = false,
): boolean {
  if (sequence.comma)
    return (
      allowComma &&
      (args.length === required || args.length === required + 1) &&
      (!requireChannels || args.every(isColorChannel))
    );
  const value = args[0];
  if (value?.kind !== "list") return false;
  const relative = value.values[0]?.raw.toLowerCase() === "from";
  const values = relative ? value.values.slice(2) : value.values;
  if (allowCustomProfile && !relative && values[0]?.raw.startsWith("--")) {
    const slash = values.findIndex((item) => item.kind === "operator" && item.value === "/");
    return (
      values.length > 1 &&
      (!values.some((item) => item.kind === "operator") ||
        (slash === values.length - 2 && slash > 1 && values[slash + 1]?.kind !== "operator"))
    );
  }
  const alpha = values.length === required + 2;
  return (
    (values.length === required || alpha) &&
    values.slice(0, required).every((item) => item.kind !== "operator") &&
    (!requireChannels || relative || values.slice(0, required).every(isColorChannel)) &&
    (!alpha || (values[required]?.kind === "operator" && values[required].value === "/"))
  );
}

const isColorChannel = (value: CssValue) => value.kind === "number" || value.kind === "percentage";

function groupValue(parser: Parser, token: CssToken): CssResult<CssValue> {
  if (++parser.depth > parser.maxDepth)
    return failure(
      "SYTUI_STYLE_NESTING_TOO_DEEP",
      token.start,
      token.end,
      "bounded CSS group nesting",
    );
  const body = parseSequence(parser, "close-paren");
  parser.depth -= 1;
  if (!body.ok) return body;
  const close = parser.tokens[parser.index];
  if (close?.kind !== "close-paren")
    return failure(
      "SYTUI_STYLE_UNCLOSED_DELIMITER",
      token.start,
      token.end,
      "a closing parenthesis",
    );
  parser.index += 1;
  return node(parser, {
    kind: "group",
    value: sequenceNode(parser, body.value),
    ...location(parser, token.start, close.end),
  });
}

function sequenceNode(parser: Parser, sequence: Sequence): CssValue {
  if (sequence.values.length === 1 && !sequence.comma && !sequence.space) return sequence.values[0];
  const first =
    sequence.values[0] ??
    ({ start: 0, end: 0, raw: "", kind: "raw", value: "" } satisfies CssRawValue);
  const last = sequence.values.at(-1) ?? first;
  return {
    kind: "list",
    separator: sequence.comma && sequence.space ? "mixed" : sequence.comma ? "comma" : "space",
    values: sequence.values,
    start: first.start,
    end: last.end,
    raw: cssRawSlice(parser.source, first.start, last.end, parser.offsets),
  };
}

function node(parser: Parser, value: CssValue): CssResult<CssValue> {
  return cssSuccess(Object.freeze(value));
}

function location(parser: Parser, start: number, end: number): CssValueLocation {
  return { start, end, raw: cssRawSlice(parser.source, start, end, parser.offsets) };
}

function failure(
  code: ContractErrorCode,
  start: number,
  end: number,
  expected: string,
  received = "",
): CssResult<never> {
  return cssFailureAt(code, start, end, expected, received);
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
