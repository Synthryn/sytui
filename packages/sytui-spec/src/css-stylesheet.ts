import {
  CSS_PARSE_LIMITS,
  cssFailureAt,
  cssRawSlice,
  cssSuccess,
  isCssTrivia,
  parseCssDeclarations,
  tokenizeCss,
  type CssParseError,
  type CssParseLimits,
  type CssToken,
  type CssResult,
} from "./css-syntax.ts";
import { createCssOffsetMap, type CssOffsetMap } from "./css-result.ts";
import { createCssSourceMap, type CssSourceMap } from "./css-source-map.ts";
import {
  parseCssDeclarationsWithValues,
  rebaseCssValue,
  type CssTypedDeclaration,
  type CssValue,
} from "./css-values.ts";
export type { CssSourceMap, CssSourcePosition } from "./css-source-map.ts";

/** Limits applied before a stylesheet AST is allocated. */
export interface CssStylesheetParseLimits extends CssParseLimits {
  readonly maxRules: number;
  readonly maxSelectors: number;
  readonly maxComments: number;
}
export const CSS_STYLESHEET_LIMITS: CssStylesheetParseLimits = Object.freeze({
  ...CSS_PARSE_LIMITS,
  maxRules: 2_048,
  maxSelectors: 4_096,
  maxComments: 4_096,
});
export interface CssStylesheetParseOptions extends Partial<CssStylesheetParseLimits> {
  readonly limits?: Partial<CssStylesheetParseLimits>;
}
export interface CssSourceRange {
  readonly start: number;
  readonly end: number;
}
export interface CssSelector extends CssSourceRange {
  readonly kind: "selector";
  readonly raw: string;
  readonly tokens: readonly CssToken[];
  readonly nested: boolean;
}
export interface CssSelectorList extends CssSourceRange {
  readonly kind: "selector-list";
  readonly raw: string;
  readonly selectors: readonly CssSelector[];
}
export interface CssAtRulePrelude extends CssSourceRange {
  readonly kind: "at-rule-prelude";
  readonly raw: string;
  readonly tokens: readonly CssToken[];
}
export interface CssCommentNode extends CssSourceRange {
  readonly kind: "comment";
  readonly raw: string;
  readonly value: string;
}
export interface CssDeclarationNode extends CssSourceRange {
  readonly kind: "declaration";
  readonly declaration: CssTypedDeclaration;
}
export type CssKnownAtRule =
  | "media"
  | "container"
  | "supports"
  | "layer"
  | "theme"
  | "utility"
  | "keyframes";
export interface CssStyleRule extends CssSourceRange {
  readonly kind: "style-rule";
  readonly selector: CssSelectorList;
  readonly block: CssRuleBlock;
}
export interface CssAtRule extends CssSourceRange {
  readonly kind: "at-rule";
  readonly atRule: CssKnownAtRule;
  readonly name: string;
  readonly rawName: string;
  readonly prelude: CssAtRulePrelude;
  readonly block: CssRuleBlock | null;
}
export interface CssKeyframeRule extends CssSourceRange {
  readonly kind: "keyframe";
  readonly selector: CssSelectorList;
  readonly block: CssRuleBlock;
}
export type CssStylesheetNode = CssStyleRule | CssAtRule | CssCommentNode;
export type CssBlockItem =
  | CssDeclarationNode
  | CssStyleRule
  | CssAtRule
  | CssKeyframeRule
  | CssCommentNode;
export interface CssRuleBlock extends CssSourceRange {
  readonly kind: "block";
  readonly contentStart: number;
  readonly contentEnd: number;
  readonly items: readonly CssBlockItem[];
  readonly declarations: readonly CssTypedDeclaration[];
  readonly rules: readonly (CssStyleRule | CssAtRule | CssKeyframeRule)[];
  readonly comments: readonly CssCommentNode[];
}
export interface CssStylesheet extends CssSourceRange {
  readonly kind: "stylesheet";
  readonly source: string;
  readonly bytes: number;
  readonly sourceMap: CssSourceMap;
  readonly nodes: readonly CssStylesheetNode[];
  readonly rules: readonly (CssStyleRule | CssAtRule)[];
  readonly comments: readonly CssCommentNode[];
}
type BlockMode = "root" | "style" | "declarations" | "keyframes";

interface Parser {
  readonly source: string;
  readonly tokens: readonly CssToken[];
  readonly offsets: CssOffsetMap;
  readonly limits: CssStylesheetParseLimits;
  index: number;
  nodes: number;
  rules: number;
  selectors: number;
  comments: number;
}

interface Boundary {
  readonly index: number;
  readonly kind: "semicolon" | "open-brace" | "close-brace" | "eof";
}

interface ParsedBlock {
  readonly block: CssRuleBlock;
}

const KNOWN_AT_RULES: ReadonlySet<string> = new Set([
  "media",
  "container",
  "supports",
  "layer",
  "theme",
  "utility",
  "keyframes",
]);

export function parseCssStylesheet(
  source: string,
  options: CssStylesheetParseOptions = {},
): CssResult<CssStylesheet> {
  const limits = normalizeLimits(options);
  const tokenResult = tokenizeCss(source, limits);
  if (!tokenResult.ok) return tokenResult;
  const offsets = createCssOffsetMap(source);
  const sourceMap = createCssSourceMap(offsets);
  const parser: Parser = {
    source,
    tokens: tokenResult.value,
    offsets,
    limits,
    index: 0,
    nodes: 0,
    rules: 0,
    selectors: 0,
    comments: 0,
  };
  const items = parseItems(parser, "root", 0, null);
  if (!items.ok) return items;
  if (parser.index !== parser.tokens.length)
    return failureAt(
      parser,
      "SYTUI_STYLE_INVALID_VALUE",
      parser.tokens[parser.index],
      "end of stylesheet",
    );
  const nodes = items.value.filter(
    (item): item is CssStylesheetNode => item.kind !== "declaration" && item.kind !== "keyframe",
  );
  const comments = nodes.filter(isComment);
  const rules = nodes.filter(isRule);
  return cssSuccess(
    Object.freeze({
      kind: "stylesheet",
      source,
      bytes: offsets.bytes,
      start: 0,
      end: offsets.bytes,
      sourceMap,
      nodes: Object.freeze(nodes),
      rules: Object.freeze(rules),
      comments: Object.freeze(comments),
    }),
  );
}

export function parseCssStylesheetOrThrow(
  source: string,
  options: CssStylesheetParseOptions = {},
): CssStylesheet {
  const result = parseCssStylesheet(source, options);
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

export const parseStylesheet = parseCssStylesheet;

function parseItems(
  parser: Parser,
  mode: BlockMode,
  depth: number,
  stop: "close-brace" | null,
): CssResult<(CssBlockItem | CssStylesheetNode)[]> {
  const items: (CssBlockItem | CssStylesheetNode)[] = [];
  while (parser.index < parser.tokens.length) {
    const token = parser.tokens[parser.index];
    if (token === undefined) break;
    if (stop !== null && token.kind === stop) break;
    if (token.kind === "close-brace")
      return failureAt(
        parser,
        "SYTUI_STYLE_UNMATCHED_CLOSING_DELIMITER",
        token,
        "a matching opening brace",
      );
    if (isCssTrivia(token)) {
      parser.index += 1;
      if (token.kind === "comment") {
        const comment = parseComment(parser, token);
        if (!comment.ok) return comment;
        items.push(comment.value);
      }
      continue;
    }
    if (token.kind === "at-keyword") {
      const atRule = parseAtRule(parser, depth);
      if (!atRule.ok) return atRule;
      items.push(atRule.value);
      continue;
    }
    const qualified = parseQualified(parser, mode, depth);
    if (!qualified.ok) return qualified;
    items.push(qualified.value);
  }
  if (stop !== null) {
    const close = parser.tokens[parser.index];
    if (close?.kind !== "close-brace")
      return failureAt(parser, "SYTUI_STYLE_UNCLOSED_DELIMITER", close, "a closing brace");
  }
  return cssSuccess(items);
}

function parseQualified(
  parser: Parser,
  mode: BlockMode,
  depth: number,
): CssResult<CssBlockItem | CssStylesheetNode> {
  const start = parser.index;
  const boundary = scanBoundary(parser.tokens, start);
  if (boundary.kind === "eof")
    return failureAt(
      parser,
      "SYTUI_STYLE_INVALID_VALUE",
      parser.tokens[start],
      "a CSS rule or declaration",
    );
  if (boundary.kind === "semicolon" || boundary.kind === "close-brace") {
    if (mode === "root" || mode === "keyframes")
      return failureAt(
        parser,
        "SYTUI_STYLE_INVALID_VALUE",
        parser.tokens[start],
        "a CSS rule with a block",
      );
    const declaration = parseDeclaration(parser, start, boundary.index);
    if (!declaration.ok) return declaration;
    parser.index = boundary.index + (boundary.kind === "semicolon" ? 1 : 0);
    return declaration;
  }
  if (mode === "declarations")
    return failureAt(
      parser,
      "SYTUI_STYLE_UNSUPPORTED_SYNTAX",
      parser.tokens[boundary.index],
      "a declaration block",
    );
  const selector = parseSelectorList(parser, start, boundary.index);
  if (!selector.ok) return selector;
  const rule = parseStyleOrKeyframe(
    parser,
    selector.value,
    boundary.index,
    depth,
    mode === "keyframes",
  );
  if (!rule.ok) return rule;
  return rule;
}

function parseStyleOrKeyframe(
  parser: Parser,
  selector: CssSelectorList,
  openIndex: number,
  depth: number,
  keyframe: boolean,
): CssResult<CssStyleRule | CssKeyframeRule> {
  if (depth >= parser.limits.maxNesting)
    return failureAt(
      parser,
      "SYTUI_STYLE_NESTING_TOO_DEEP",
      parser.tokens[openIndex],
      "bounded stylesheet nesting",
    );
  if (!accountRule(parser, parser.tokens[openIndex]))
    return limitFailure(parser, parser.tokens[openIndex]);
  const parsed = parseBlock(parser, openIndex, keyframe ? "declarations" : "style", depth + 1);
  if (!parsed.ok) return parsed;
  if (keyframe) {
    return cssSuccess(
      Object.freeze({
        kind: "keyframe",
        selector,
        block: parsed.value.block,
        start: selector.start,
        end: parsed.value.block.end,
      }),
    );
  }
  return cssSuccess(
    Object.freeze({
      kind: "style-rule",
      selector,
      block: parsed.value.block,
      start: selector.start,
      end: parsed.value.block.end,
    }),
  );
}

function parseAtRule(parser: Parser, depth: number): CssResult<CssAtRule> {
  const atToken = parser.tokens[parser.index];
  if (atToken?.kind !== "at-keyword")
    return failureAt(parser, "SYTUI_STYLE_TOKENIZER", atToken, "an at-keyword");
  const rawName = atToken.value.slice(1);
  const name = rawName.toLowerCase();
  if (!isKnownAtRule(name))
    return failureAt(
      parser,
      "SYTUI_STYLE_UNSUPPORTED_SYNTAX",
      atToken,
      "one of @media, @container, @supports, @layer, @theme, @utility, or @keyframes",
      atToken.raw,
    );
  const boundary = scanBoundary(parser.tokens, parser.index + 1);
  if (boundary.kind === "eof")
    return failureAt(
      parser,
      "SYTUI_STYLE_INVALID_VALUE",
      parser.tokens.at(-1),
      `a block for @${name}`,
    );
  const prelude = parsePrelude(parser, parser.index + 1, boundary.index);
  if (!prelude.ok) return prelude;
  const validation = validateAtRulePrelude(parser, name, prelude.value, atToken);
  if (!validation.ok) return validation;
  parser.index = boundary.index;
  if (boundary.kind === "semicolon") {
    if (name !== "layer")
      return failureAt(
        parser,
        "SYTUI_STYLE_INVALID_VALUE",
        parser.tokens[boundary.index],
        `a block for @${name}`,
      );
    parser.index += 1;
    return finishAtRule(parser, atToken, rawName, name, prelude.value, null);
  }
  if (boundary.kind === "close-brace")
    return failureAt(
      parser,
      "SYTUI_STYLE_INVALID_VALUE",
      parser.tokens[boundary.index],
      "an at-rule block",
    );
  if (depth >= parser.limits.maxNesting)
    return failureAt(
      parser,
      "SYTUI_STYLE_NESTING_TOO_DEEP",
      parser.tokens[boundary.index],
      "bounded stylesheet nesting",
    );
  parser.index = boundary.index;
  const mode: BlockMode =
    name === "keyframes" ? "keyframes" : name === "theme" || name === "utility" ? "style" : "root";
  const parsed = parseBlock(parser, boundary.index, mode, depth + 1);
  if (!parsed.ok) return parsed;
  return finishAtRule(parser, atToken, rawName, name, prelude.value, parsed.value.block);
}

function finishAtRule(
  parser: Parser,
  atToken: CssToken,
  rawName: string,
  name: CssKnownAtRule,
  prelude: CssAtRulePrelude,
  block: CssRuleBlock | null,
): CssResult<CssAtRule> {
  if (!accountNode(parser, atToken)) return limitFailure(parser, atToken);
  const end = block?.end ?? parser.tokens[parser.index - 1]?.end ?? atToken.end;
  return cssSuccess(
    Object.freeze({
      kind: "at-rule",
      atRule: name,
      name,
      rawName,
      prelude,
      block,
      start: atToken.start,
      end,
    }),
  );
}

function parseBlock(
  parser: Parser,
  openIndex: number,
  mode: BlockMode,
  depth: number,
): CssResult<ParsedBlock> {
  const open = parser.tokens[openIndex];
  if (open?.kind !== "open-brace")
    return failureAt(parser, "SYTUI_STYLE_INVALID_VALUE", open, "an opening brace");
  parser.index = openIndex + 1;
  const items = parseItems(parser, mode, depth, "close-brace");
  if (!items.ok) return items;
  const closeIndex = parser.index;
  const close = parser.tokens[closeIndex];
  if (close?.kind !== "close-brace")
    return failureAt(parser, "SYTUI_STYLE_UNCLOSED_DELIMITER", close, "a closing brace");
  parser.index += 1;
  const blockItems: CssBlockItem[] = items.value;
  const declarations = blockItems.filter(isDeclaration).map((item) => item.declaration);
  const rules = blockItems.filter(isBlockRule);
  const comments = blockItems.filter(isComment);
  const block: CssRuleBlock = Object.freeze({
    kind: "block",
    start: open.start,
    end: close.end,
    contentStart: open.end,
    contentEnd: close.start,
    items: Object.freeze(blockItems),
    declarations: Object.freeze(declarations),
    rules: Object.freeze(rules),
    comments: Object.freeze(comments),
  });
  return cssSuccess({ block });
}

function parseDeclaration(
  parser: Parser,
  startIndex: number,
  endIndex: number,
): CssResult<CssDeclarationNode> {
  const first = parser.tokens[startIndex];
  const boundary = parser.tokens[endIndex];
  if (first === undefined)
    return failureAt(parser, "SYTUI_STYLE_INVALID_VALUE", boundary, "a CSS declaration");
  const rawStart = first.start;
  const rawEnd = boundary?.start ?? parser.offsets.bytes;
  const raw = cssRawSlice(parser.source, rawStart, rawEnd, parser.offsets);
  const result = parseTypedDeclarations(raw, parser);
  if (!result.ok) return rebaseFailure(result, rawStart);
  if (result.value.length !== 1)
    return failureAt(parser, "SYTUI_STYLE_INVALID_VALUE", first, "one CSS declaration");
  const declaration = rebaseDeclaration(
    result.value[0],
    rawStart,
    boundary?.kind === "semicolon" ? boundary.end : undefined,
  );
  if (!accountNode(parser, first)) return limitFailure(parser, first);
  return cssSuccess(
    Object.freeze({
      kind: "declaration",
      declaration,
      start: declaration.start,
      end: declaration.end,
    }),
  );
}

function parseTypedDeclarations(
  source: string,
  parser: Parser,
): CssResult<readonly CssTypedDeclaration[]> {
  const typed = parseCssDeclarationsWithValues(source, parser.limits);
  if (typed.ok || typed.error.code !== "SYTUI_STYLE_INVALID_VALUE") return typed;
  const raw = parseCssDeclarations(source, parser.limits);
  if (!raw.ok || raw.value.length !== 1 || !raw.value[0]?.property.startsWith("--")) return typed;
  const declaration = raw.value[0];
  const parsed: CssValue = {
    kind: "raw",
    value: declaration.rawValue,
    raw: declaration.rawValue,
    start: declaration.valueStart,
    end: declaration.valueEnd,
  };
  return cssSuccess(Object.freeze([Object.freeze({ ...declaration, parsed })]));
}

function rebaseDeclaration(
  declaration: CssTypedDeclaration,
  offset: number,
  end: number | undefined,
): CssTypedDeclaration {
  return Object.freeze({
    ...declaration,
    start: declaration.start + offset,
    end: end ?? declaration.end + offset,
    valueStart: declaration.valueStart + offset,
    valueEnd: declaration.valueEnd + offset,
    parsed: rebaseCssValue(declaration.parsed, offset),
  });
}

function parseComment(parser: Parser, token: CssToken): CssResult<CssCommentNode> {
  if (token.kind !== "comment")
    return failureAt(parser, "SYTUI_STYLE_TOKENIZER", token, "a comment token");
  parser.comments += 1;
  if (parser.comments > parser.limits.maxComments) return limitFailure(parser, token);
  if (!accountNode(parser, token)) return limitFailure(parser, token);
  return cssSuccess(
    Object.freeze({
      kind: "comment",
      raw: token.raw,
      value: token.value,
      start: token.start,
      end: token.end,
    }),
  );
}

function parseSelectorList(
  parser: Parser,
  startIndex: number,
  endIndex: number,
): CssResult<CssSelectorList> {
  const ranges: Array<readonly [number, number]> = [];
  let armStart = startIndex;
  const stack: CssToken["kind"][] = [];
  for (let index = startIndex; index < endIndex; index += 1) {
    const token = parser.tokens[index];
    if (token === undefined) break;
    updateDelimiterStack(stack, token);
    if (token.kind === "comma" && stack.length === 0) {
      ranges.push([armStart, index]);
      armStart = index + 1;
    }
  }
  ranges.push([armStart, endIndex]);
  const selectors: CssSelector[] = [];
  for (const [from, to] of ranges) {
    const significant = trimTokenRange(parser.tokens, from, to);
    if (significant === null)
      return failureAt(
        parser,
        "SYTUI_STYLE_INVALID_VALUE",
        parser.tokens[from],
        "a non-empty selector",
      );
    const [firstIndex, lastIndex] = significant;
    const first = parser.tokens[firstIndex];
    const last = parser.tokens[lastIndex];
    if (first === undefined || last === undefined)
      return failureAt(parser, "SYTUI_STYLE_INVALID_VALUE", parser.tokens[from], "a selector");
    parser.selectors += 1;
    if (parser.selectors > parser.limits.maxSelectors) return limitFailure(parser, first);
    selectors.push(
      Object.freeze({
        kind: "selector",
        raw: cssRawSlice(parser.source, first.start, last.end, parser.offsets),
        tokens: Object.freeze(parser.tokens.slice(from, to)),
        nested: parser.tokens
          .slice(from, to)
          .some((token) => token.kind === "delim" && token.value === "&"),
        start: first.start,
        end: last.end,
      }),
    );
  }
  const first = selectors[0];
  const last = selectors.at(-1);
  if (first === undefined || last === undefined)
    return failureAt(
      parser,
      "SYTUI_STYLE_INVALID_VALUE",
      parser.tokens[startIndex],
      "a selector list",
    );
  if (!accountNode(parser, parser.tokens[startIndex]))
    return limitFailure(parser, parser.tokens[startIndex]);
  return cssSuccess(
    Object.freeze({
      kind: "selector-list",
      raw: cssRawSlice(parser.source, first.start, last.end, parser.offsets),
      selectors: Object.freeze(selectors),
      start: first.start,
      end: last.end,
    }),
  );
}

function parsePrelude(
  parser: Parser,
  startIndex: number,
  endIndex: number,
): CssResult<CssAtRulePrelude> {
  const significant = trimTokenRange(parser.tokens, startIndex, endIndex);
  if (significant === null) {
    const token = parser.tokens[startIndex - 1] ?? parser.tokens[endIndex];
    const position = token?.end ?? parser.offsets.bytes;
    return cssSuccess(
      Object.freeze({
        kind: "at-rule-prelude",
        raw: "",
        tokens: Object.freeze([]),
        start: position,
        end: position,
      }),
    );
  }
  const [firstIndex, lastIndex] = significant;
  const first = parser.tokens[firstIndex];
  const last = parser.tokens[lastIndex];
  if (first === undefined || last === undefined)
    return failureAt(
      parser,
      "SYTUI_STYLE_INVALID_VALUE",
      parser.tokens[startIndex],
      "an at-rule prelude",
    );
  return cssSuccess(
    Object.freeze({
      kind: "at-rule-prelude",
      raw: cssRawSlice(parser.source, first.start, last.end, parser.offsets),
      tokens: Object.freeze(parser.tokens.slice(startIndex, endIndex)),
      start: first.start,
      end: last.end,
    }),
  );
}

function validateAtRulePrelude(
  parser: Parser,
  name: CssKnownAtRule,
  prelude: CssAtRulePrelude,
  token: CssToken,
): CssResult<true> {
  const requiresPrelude =
    name === "media" ||
    name === "container" ||
    name === "supports" ||
    name === "utility" ||
    name === "keyframes";
  if (requiresPrelude && prelude.tokens.every(isCssTrivia))
    return failureAt(parser, "SYTUI_STYLE_INVALID_VALUE", token, `a non-empty @${name} prelude`);
  if (name === "keyframes") {
    const significant = prelude.tokens.filter((candidate) => !isCssTrivia(candidate));
    if (significant.length !== 1 || !["ident", "string"].includes(significant[0]?.kind ?? ""))
      return failureAt(parser, "SYTUI_STYLE_UNSUPPORTED_SYNTAX", token, "one keyframes name");
  }
  return cssSuccess(true);
}

function scanBoundary(tokens: readonly CssToken[], start: number): Boundary {
  const stack: CssToken["kind"][] = [];
  for (let index = start; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) break;
    if (isOpener(token)) {
      stack.push(token.kind);
      continue;
    }
    if (isCloser(token)) {
      if (stack.length > 0) {
        stack.pop();
        continue;
      }
      return { index, kind: "close-brace" };
    }
    if (stack.length === 0) {
      if (token.kind === "semicolon") return { index, kind: "semicolon" };
      if (token.kind === "open-brace") {
        if (isCustomPropertyPrelude(tokens, start, index)) {
          stack.push(token.kind);
          continue;
        }
        return { index, kind: "open-brace" };
      }
    }
  }
  return { index: tokens.length, kind: "eof" };
}

function isCustomPropertyPrelude(tokens: readonly CssToken[], start: number, end: number): boolean {
  const first = tokens.slice(start, end).find((token) => !isCssTrivia(token));
  return (
    first?.kind === "ident" &&
    first.value.startsWith("--") &&
    tokens.slice(start, end).some((token) => token.kind === "colon")
  );
}

function updateDelimiterStack(stack: CssToken["kind"][], token: CssToken): void {
  if (isOpener(token)) stack.push(token.kind);
  else if (isCloser(token)) stack.pop();
}

function trimTokenRange(
  tokens: readonly CssToken[],
  start: number,
  end: number,
): readonly [number, number] | null {
  let first = start;
  while (first < end && isCssTrivia(tokens[first])) first += 1;
  let last = end - 1;
  while (last >= first && isCssTrivia(tokens[last])) last -= 1;
  return first <= last ? [first, last] : null;
}

function isOpener(token: CssToken): boolean {
  return token.kind === "function" || token.kind === "open-paren" || token.kind === "open-bracket";
}

function isCloser(token: CssToken): boolean {
  return (
    token.kind === "close-paren" || token.kind === "close-bracket" || token.kind === "close-brace"
  );
}

function isComment(item: CssStylesheetNode | CssBlockItem): item is CssCommentNode {
  return item.kind === "comment";
}

function isKnownAtRule(value: string): value is CssKnownAtRule {
  return KNOWN_AT_RULES.has(value);
}

function isRule(item: CssStylesheetNode): item is CssStyleRule | CssAtRule {
  return item.kind === "style-rule" || item.kind === "at-rule";
}

function isDeclaration(item: CssBlockItem): item is CssDeclarationNode {
  return item.kind === "declaration";
}

function isBlockRule(item: CssBlockItem): item is CssStyleRule | CssAtRule | CssKeyframeRule {
  return item.kind === "style-rule" || item.kind === "at-rule" || item.kind === "keyframe";
}

function accountNode(parser: Parser, token: CssToken | undefined): boolean {
  parser.nodes += 1;
  return parser.nodes <= parser.limits.maxNodes && token !== undefined;
}

function accountRule(parser: Parser, token: CssToken | undefined): boolean {
  parser.rules += 1;
  return parser.rules <= parser.limits.maxRules && accountNode(parser, token);
}

function limitFailure(parser: Parser, token: CssToken | undefined): CssResult<never> {
  return failureAt(parser, "SYTUI_STYLE_LIMIT_EXCEEDED", token, "bounded stylesheet nodes");
}

function failureAt(
  parser: Parser,
  code: CssParseError["code"],
  token: CssToken | undefined,
  expected: string,
  received = token?.raw ?? "",
): CssResult<never> {
  const offset = token?.start ?? parser.offsets.bytes;
  const end = token?.end ?? offset;
  return cssFailureAt(code, offset, end, expected, received);
}

function rebaseFailure<Value>(result: CssResult<Value>, offset: number): CssResult<Value> {
  if (result.ok) return result;
  return cssFailureAt(
    result.error.code,
    result.error.offset + offset,
    result.error.end + offset,
    result.error.expected,
    result.error.received,
  );
}

function normalizeLimits(options: CssStylesheetParseOptions): CssStylesheetParseLimits {
  const limits: CssStylesheetParseLimits = {
    ...CSS_STYLESHEET_LIMITS,
    maxBytes: options.maxBytes ?? options.limits?.maxBytes ?? CSS_STYLESHEET_LIMITS.maxBytes,
    maxTokens: options.maxTokens ?? options.limits?.maxTokens ?? CSS_STYLESHEET_LIMITS.maxTokens,
    maxTokenBytes:
      options.maxTokenBytes ?? options.limits?.maxTokenBytes ?? CSS_STYLESHEET_LIMITS.maxTokenBytes,
    maxNesting:
      options.maxNesting ?? options.limits?.maxNesting ?? CSS_STYLESHEET_LIMITS.maxNesting,
    maxNodes: options.maxNodes ?? options.limits?.maxNodes ?? CSS_STYLESHEET_LIMITS.maxNodes,
    maxRules: options.maxRules ?? options.limits?.maxRules ?? CSS_STYLESHEET_LIMITS.maxRules,
    maxSelectors:
      options.maxSelectors ?? options.limits?.maxSelectors ?? CSS_STYLESHEET_LIMITS.maxSelectors,
    maxComments:
      options.maxComments ?? options.limits?.maxComments ?? CSS_STYLESHEET_LIMITS.maxComments,
  };
  for (const value of Object.values(limits)) {
    if (!Number.isSafeInteger(value) || value < 1)
      throw new RangeError("CSS limits must be positive integers");
  }
  return Object.freeze(limits);
}
