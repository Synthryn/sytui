import { tokenizeCss, type CssToken } from "../spec/index.ts";

import type { StyleSpecificity } from "./style-cascade.ts";

export const MAX_STYLE_SELECTOR_TOKENS = 512;

export interface StyleSelectorArm {
  readonly source: string;
  readonly specificity: StyleSpecificity;
}

export interface StyleSelectorAst {
  readonly source: string;
  readonly arms: readonly StyleSelectorArm[];
}

/** Parse the supported bounded selector grammar into specificity-bearing arms. */
export function parseStyleSelector(source: string): StyleSelectorAst {
  if (typeof source !== "string" || source.trim().length === 0) {
    throw new TypeError("CSS selector must not be empty");
  }
  const bytes = new TextEncoder().encode(source).byteLength;
  if (bytes > 4_096) throw new RangeError("CSS selector exceeds its byte limit");
  const tokenResult = tokenizeCss(source, {
    maxBytes: 4_096,
    maxTokens: MAX_STYLE_SELECTOR_TOKENS,
    maxNesting: 32,
  });
  if (!tokenResult.ok) throw new TypeError(tokenResult.error.message);
  const tokens = tokenResult.value;
  if (tokens.length === 0) throw new TypeError("CSS selector must not be empty");
  const arms = splitArms(tokens).map((arm) =>
    Object.freeze({
      source: arm
        .map((token) => token.raw)
        .join("")
        .trim(),
      specificity: parseArm(arm, false),
    }),
  );
  return Object.freeze({ source, arms: Object.freeze(arms) });
}

/** Select one matched arm, or return the sole arm when no list is present. */
export function specificityForSelector(
  selector: string | StyleSelectorAst,
  matchedArm?: number,
  matchedSelector?: string,
): StyleSpecificity {
  const ast = typeof selector === "string" ? parseStyleSelector(selector) : selector;
  let index = matchedArm;
  if (index === undefined && matchedSelector !== undefined) {
    index = ast.arms.findIndex((arm) => arm.source === matchedSelector.trim());
    if (index < 0) throw new TypeError("matched CSS selector arm was not found");
  }
  if (index === undefined) {
    if (ast.arms.length !== 1) {
      throw new TypeError("CSS selector specificity requires a matched selector arm");
    }
    index = 0;
  }
  const arm = ast.arms[index];
  if (arm === undefined) throw new RangeError("matched CSS selector arm is outside its bound");
  return Object.freeze({ ...arm.specificity });
}

function splitArms(tokens: readonly CssToken[]): readonly (readonly CssToken[])[] {
  const arms: CssToken[][] = [];
  let current: CssToken[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (isOpening(token)) depth += 1;
    else if (isClosing(token)) depth -= 1;
    if (token.kind === "comma" && depth === 0) {
      if (withoutTrivia(current).length === 0)
        throw new TypeError("CSS selector list arm is empty");
      arms.push(current);
      current = [];
      continue;
    }
    current.push(token);
    if (depth < 0) throw new TypeError("CSS selector delimiters are unbalanced");
  }
  if (depth !== 0 || withoutTrivia(current).length === 0) {
    throw new TypeError("CSS selector delimiters are unbalanced or empty");
  }
  arms.push(current);
  return Object.freeze(arms.map((arm) => Object.freeze(arm)));
}

function parseArm(tokens: readonly CssToken[], allowLeadingCombinator: boolean): StyleSpecificity {
  const values = withoutTrivia(tokens);
  if (values.length === 0) throw new TypeError("CSS selector arm is empty");
  let index = 0;
  let specificity = zeroSpecificity();
  let compoundStarted = false;
  let leading = true;
  let whitespace = false;
  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined) break;
    if (isTrivia(token)) {
      whitespace = compoundStarted;
      index += 1;
      continue;
    }
    if (isCombinator(token)) {
      if (!compoundStarted && !(allowLeadingCombinator && leading)) {
        throw new TypeError("CSS selector combinator is misplaced");
      }
      index += 1;
      compoundStarted = false;
      whitespace = false;
      leading = false;
      continue;
    }
    if (whitespace) compoundStarted = false;
    const simple = parseSimple(tokens, index, compoundStarted);
    specificity = addSpecificity(specificity, simple.specificity);
    index = simple.next;
    compoundStarted = true;
    leading = false;
    whitespace = false;
  }
  if (!compoundStarted) throw new TypeError("CSS selector must end with a compound");
  return Object.freeze(specificity);
}

function parseSimple(
  tokens: readonly CssToken[],
  index: number,
  compoundStarted: boolean,
): { readonly next: number; readonly specificity: StyleSpecificity } {
  const token = tokens[index];
  if (token === undefined) throw new TypeError("CSS selector ended unexpectedly");
  if (token.kind === "ident") {
    if (compoundStarted) throw new TypeError("CSS selector type selector is misplaced");
    return { next: index + 1, specificity: { id: 0, classLike: 0, type: 1 } };
  }
  if (token.kind === "hash") {
    return { next: index + 1, specificity: { id: 1, classLike: 0, type: 0 } };
  }
  if (token.kind === "delim" && (token.value === "*" || token.value === "&")) {
    return { next: index + 1, specificity: zeroSpecificity() };
  }
  if (token.kind === "delim" && token.value === ".") {
    if (tokens[index + 1]?.kind !== "ident") throw new TypeError("CSS class selector is malformed");
    return { next: index + 2, specificity: { id: 0, classLike: 1, type: 0 } };
  }
  if (token.kind === "open-bracket") {
    return {
      next: matchingDelimiter(tokens, index, "open-bracket", "close-bracket") + 1,
      specificity: { id: 0, classLike: 1, type: 0 },
    };
  }
  if (token.kind === "colon") return parsePseudo(tokens, index, false);
  throw new TypeError(`unsupported CSS selector token ${token.raw}`);
}

function parsePseudo(
  tokens: readonly CssToken[],
  index: number,
  _doubleColon: boolean,
): { readonly next: number; readonly specificity: StyleSpecificity } {
  let cursor = index + 1;
  let pseudoElement = false;
  if (tokens[cursor]?.kind === "colon") {
    pseudoElement = true;
    cursor += 1;
  }
  const token = tokens[cursor];
  if (token === undefined || (token.kind !== "ident" && token.kind !== "function")) {
    throw new TypeError("CSS pseudo selector is malformed");
  }
  const name = token.kind === "function" ? token.name.toLowerCase() : token.value.toLowerCase();
  if (pseudoElement || isPseudoElement(name)) {
    if (!SUPPORTED_PSEUDO_ELEMENTS.has(name))
      throw new TypeError(`unsupported CSS pseudo-element ${name}`);
    if (token.kind === "function")
      throw new TypeError(`unsupported CSS pseudo-element function ${name}`);
    return { next: cursor + 1, specificity: { id: 0, classLike: 0, type: 1 } };
  }
  if (token.kind === "ident") {
    if (FUNCTION_PSEUDO_CLASSES.has(name)) {
      throw new TypeError(`CSS pseudo-class ${name} requires arguments`);
    }
    if (!SUPPORTED_PSEUDO_CLASSES.has(name))
      throw new TypeError(`unsupported CSS pseudo-class ${name}`);
    return { next: cursor + 1, specificity: { id: 0, classLike: 1, type: 0 } };
  }
  const close = matchingDelimiter(tokens, cursor, "function", "close-paren");
  const content = tokens.slice(cursor + 1, close);
  const specificity = pseudoFunctionSpecificity(name, content);
  return { next: close + 1, specificity };
}

function pseudoFunctionSpecificity(name: string, content: readonly CssToken[]): StyleSpecificity {
  if (name === "where") {
    parseSelectorArms(content, false);
    return zeroSpecificity();
  }
  if (name === "is" || name === "not" || name === "has") {
    const arms = parseSelectorArms(content, name === "has");
    return maximumSpecificity(arms);
  }
  if (
    name === "nth-child" ||
    name === "nth-last-child" ||
    name === "nth-of-type" ||
    name === "nth-last-of-type"
  ) {
    const split = splitNthOf(content);
    validateNthPrelude(split.prelude);
    const nested =
      split.selector.length === 0
        ? zeroSpecificity()
        : maximumSpecificity(parseSelectorArms(split.selector, false));
    return addSpecificity({ id: 0, classLike: 1, type: name.endsWith("of-type") ? 1 : 0 }, nested);
  }
  throw new TypeError(`unsupported CSS pseudo function ${name}`);
}

function parseSelectorArms(
  tokens: readonly CssToken[],
  allowLeadingCombinator: boolean,
): readonly StyleSpecificity[] {
  return splitArms(tokens).map((arm) => parseArm(arm, allowLeadingCombinator));
}

function splitNthOf(tokens: readonly CssToken[]): {
  readonly prelude: readonly CssToken[];
  readonly selector: readonly CssToken[];
} {
  let depth = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (isOpening(token)) depth += 1;
    else if (isClosing(token)) depth -= 1;
    if (depth === 0 && token.kind === "ident" && token.value.toLowerCase() === "of") {
      return { prelude: tokens.slice(0, index), selector: tokens.slice(index + 1) };
    }
  }
  return { prelude: tokens, selector: [] };
}

function validateNthPrelude(tokens: readonly CssToken[]): void {
  const raw = withoutTrivia(tokens)
    .map((token) => token.raw)
    .join("");
  if (!/^(?:odd|even|[+-]?(?:\d+)?n(?:[+-]\d+)?|[+-]?\d+)$/iu.test(raw)) {
    throw new TypeError("unsupported CSS nth-child expression");
  }
}

function matchingDelimiter(
  tokens: readonly CssToken[],
  start: number,
  opener: CssToken["kind"],
  closer: CssToken["kind"],
): number {
  let depth = 0;
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token?.kind === opener) depth += 1;
    else if (token?.kind === closer) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  throw new TypeError("CSS selector delimiter is unbalanced");
}

function maximumSpecificity(values: readonly StyleSpecificity[]): StyleSpecificity {
  let winner = zeroSpecificity();
  for (const value of values) if (compareSpecificity(value, winner) > 0) winner = value;
  return winner;
}

function compareSpecificity(left: StyleSpecificity, right: StyleSpecificity): number {
  return left.id - right.id || left.classLike - right.classLike || left.type - right.type;
}

function addSpecificity(left: StyleSpecificity, right: StyleSpecificity): StyleSpecificity {
  return {
    id: left.id + right.id,
    classLike: left.classLike + right.classLike,
    type: left.type + right.type,
  };
}

function zeroSpecificity(): StyleSpecificity {
  return { id: 0, classLike: 0, type: 0 };
}

function withoutTrivia(tokens: readonly CssToken[]): readonly CssToken[] {
  return tokens.filter((token) => !isTrivia(token));
}

function isTrivia(token: CssToken): boolean {
  return token.kind === "whitespace" || token.kind === "comment";
}

function isOpening(token: CssToken): boolean {
  return (
    token.kind === "function" ||
    token.kind === "open-paren" ||
    token.kind === "open-bracket" ||
    token.kind === "open-brace"
  );
}

function isClosing(token: CssToken): boolean {
  return (
    token.kind === "close-paren" || token.kind === "close-bracket" || token.kind === "close-brace"
  );
}

function isCombinator(token: CssToken): boolean {
  return (
    token.kind === "delim" && (token.value === ">" || token.value === "+" || token.value === "~")
  );
}

function isPseudoElement(name: string): boolean {
  return SUPPORTED_PSEUDO_ELEMENTS.has(name);
}

const SUPPORTED_PSEUDO_ELEMENTS = new Set([
  "after",
  "before",
  "first-letter",
  "first-line",
  "selection",
]);

const SUPPORTED_PSEUDO_CLASSES = new Set([
  "active",
  "checked",
  "default",
  "disabled",
  "empty",
  "enabled",
  "even",
  "first-child",
  "first-of-type",
  "focus",
  "focus-visible",
  "focus-within",
  "hover",
  "in-range",
  "indeterminate",
  "invalid",
  "last-child",
  "last-of-type",
  "link",
  "not",
  "nth-child",
  "nth-last-child",
  "nth-last-of-type",
  "nth-of-type",
  "only-child",
  "only-of-type",
  "open",
  "out-of-range",
  "placeholder-shown",
  "read-only",
  "required",
  "root",
  "target",
  "valid",
  "visited",
  "where",
  "is",
  "has",
]);

const FUNCTION_PSEUDO_CLASSES = new Set([
  "has",
  "is",
  "not",
  "nth-child",
  "nth-last-child",
  "nth-of-type",
  "nth-last-of-type",
  "where",
]);
