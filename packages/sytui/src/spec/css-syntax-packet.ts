import { parseCssStylesheet } from "./css-stylesheet.ts";
import type { CssBlockItem, CssRuleBlock, CssSourceRange } from "./css-stylesheet-types.ts";
import type { CssResult, CssToken } from "./css-syntax-tokens.ts";
import { cssFailureAt, cssSuccess, CssParseException } from "./css-result.ts";
import {
  STYLESHEET_SYNTAX_DIGEST,
  STYLESHEET_SYNTAX_LIMITS as limits,
  STYLESHEET_SYNTAX_NODE_TAGS as nodes,
  STYLESHEET_SYNTAX_AT_RULE_TAGS as atRules,
  STYLESHEET_SYNTAX_TOKEN_TAGS as tokens,
  STYLESHEET_SYNTAX_REVISION as revision,
} from "./generated/stylesheet-syntax.ts";

const encoder = new TextEncoder();
const digest = Uint8Array.from(STYLESHEET_SYNTAX_DIGEST.match(/../gu) ?? [], (byte) =>
  Number.parseInt(byte, 16),
);

/** Encode syntax only; matching and value interpretation belong to the native engine. */
export function encodeCssStylesheetSyntax(source: string): CssResult<Uint8Array> {
  const parsed = parseCssStylesheet(source, {
    valueMode: "syntax",
    maxBytes: limits.sourceBytes,
    maxTokens: limits.tokens,
    maxTokenBytes: limits.textBytes,
    maxNodes: limits.nodes,
    maxNesting: limits.nesting,
    maxRules: limits.rules,
    maxSelectors: limits.selectors,
    maxComments: limits.comments,
  });
  if (!parsed.ok) return parsed;
  try {
    const preflight = new SyntaxWriter(null);
    preflight.sheet(source, parsed.value.nodes);
    const output = new Uint8Array(preflight.position);
    new SyntaxWriter(output).sheet(source, parsed.value.nodes);
    return cssSuccess(output);
  } catch (error) {
    if (error instanceof CssParseException) return Object.freeze({ ok: false, error: error.error });
    throw error;
  }
}

class SyntaxWriter {
  position = 0;
  readonly output: Uint8Array | null;
  readonly view: DataView | null;

  constructor(output: Uint8Array | null) {
    this.output = output;
    this.view = output === null ? null : new DataView(output.buffer);
  }

  sheet(source: string, items: readonly CssBlockItem[]): void {
    for (const byte of [83, 89, 67, 83]) this.integer(byte, 1);
    this.integer(revision.major, 2);
    this.integer(revision.minor, 2);
    for (const byte of digest) this.integer(byte, 1);
    this.text(source, limits.sourceBytes);
    this.list(items, (item) => this.node(item));
  }

  integer(value: number, width = 4): void {
    if (width === 1) this.view?.setUint8(this.position, value);
    else if (width === 2) this.view?.setUint16(this.position, value, true);
    else this.view?.setUint32(this.position, value, true);
    this.position += width;
    this.bound();
  }

  bound(): void {
    if (this.position <= limits.packetBytes) return;
    fail("bounded stylesheet syntax packet");
  }

  text(value: string, maximum: number = limits.textBytes): void {
    let bytes = 0;
    for (const character of value) {
      const point = character.codePointAt(0) ?? 0;
      bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    }
    if (bytes > maximum) fail("bounded stylesheet syntax text");
    this.integer(bytes);
    if (this.output !== null)
      encoder.encodeInto(value, this.output.subarray(this.position, this.position + bytes));
    this.position += bytes;
    this.bound();
  }

  span(value: CssSourceRange): void {
    this.integer(value.start);
    this.integer(value.end);
  }

  list<Value>(values: readonly Value[], write: (value: Value) => void): void {
    const start = this.position;
    this.integer(0);
    this.integer(values.length);
    for (const value of values) write(value);
    this.view?.setUint32(start, this.position - start - 8, true);
  }

  node(node: CssBlockItem): void {
    this.integer(nodes[node.kind], 1);
    this.span(node);
    switch (node.kind) {
      case "comment":
        return;
      case "declaration": {
        const declaration = node.declaration;
        this.text(declaration.property);
        this.span({ start: declaration.valueStart, end: declaration.valueEnd });
        this.integer(declaration.important ? 1 : 0, 1);
        this.tokenList(declaration.valueTokens);
        return;
      }
      case "at-rule":
        this.integer(atRules[node.atRule], 1);
        this.span(node.prelude);
        this.tokenList(node.prelude.tokens);
        this.integer(node.block === null ? 0 : 1, 1);
        if (node.block !== null) this.block(node.block);
        return;
      case "style-rule":
      case "keyframe":
        this.list(node.selector.selectors, (selector) => {
          this.span(selector);
          this.tokenList(selector.tokens);
        });
        this.block(node.block);
    }
  }

  block(block: CssRuleBlock): void {
    this.span(block);
    this.span({ start: block.contentStart, end: block.contentEnd });
    this.list(block.items, (item) => this.node(item));
  }

  tokenList(values: readonly CssToken[]): void {
    this.list(values, (token) => {
      if (token.kind === "eof") fail("non-EOF syntax token");
      this.integer(tokens[token.kind], 1);
      this.span(token);
      switch (token.kind) {
        case "ident":
        case "at-keyword":
        case "hash":
        case "string":
        case "url":
        case "delim":
          this.text(token.value);
          break;
        case "function":
          this.text(token.name);
          break;
        case "number":
        case "percentage":
          this.text(token.representation);
          break;
        case "dimension":
          this.text(token.representation);
          this.text(token.unit);
          break;
        case "whitespace":
        case "comment":
        case "colon":
        case "semicolon":
        case "comma":
        case "open-paren":
        case "close-paren":
        case "open-bracket":
        case "close-bracket":
        case "open-brace":
        case "close-brace":
          break;
      }
    });
  }
}

function fail(expected: string): never {
  const result = cssFailureAt("SYTUI_STYLE_LIMIT_EXCEEDED", 0, 0, expected);
  if (!result.ok) throw new CssParseException(result.error);
  throw new Error("unreachable stylesheet syntax failure");
}
