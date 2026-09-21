import type { ContractErrorCode } from "./errors.ts";

export interface CssParseLimits {
  readonly maxBytes: number;
  readonly maxTokens: number;
  readonly maxTokenBytes: number;
  readonly maxNesting: number;
  readonly maxNodes: number;
}

export const CSS_PARSE_LIMITS: CssParseLimits = Object.freeze({
  maxBytes: 65_536,
  maxTokens: 4_096,
  maxTokenBytes: 4_096,
  maxNesting: 32,
  maxNodes: 8_192,
});

export interface CssParseOptions extends Partial<CssParseLimits> {
  readonly limits?: Partial<CssParseLimits>;
  readonly includeEof?: boolean;
}

export interface CssParseError {
  readonly code: ContractErrorCode;
  readonly offset: number;
  readonly end: number;
  readonly expected: string;
  readonly received: string;
  readonly message: string;
}

export type CssResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: CssParseError }>;

export interface CssTokenLocation {
  readonly start: number;
  readonly end: number;
  readonly raw: string;
}

export interface CssWhitespaceToken extends CssTokenLocation {
  readonly kind: "whitespace";
}

export interface CssCommentToken extends CssTokenLocation {
  readonly kind: "comment";
  readonly value: string;
}

export interface CssIdentToken extends CssTokenLocation {
  readonly kind: "ident";
  readonly value: string;
}

export interface CssAtKeywordToken extends CssTokenLocation {
  readonly kind: "at-keyword";
  readonly value: string;
}

export interface CssHashToken extends CssTokenLocation {
  readonly kind: "hash";
  readonly value: string;
}

export interface CssStringToken extends CssTokenLocation {
  readonly kind: "string";
  readonly value: string;
}

export interface CssNumberToken extends CssTokenLocation {
  readonly kind: "number";
  readonly value: number;
  readonly representation: string;
}

export interface CssPercentageToken extends CssTokenLocation {
  readonly kind: "percentage";
  readonly value: number;
  readonly representation: string;
}

export interface CssDimensionToken extends CssTokenLocation {
  readonly kind: "dimension";
  readonly value: number;
  readonly representation: string;
  readonly unit: string;
}

export interface CssFunctionToken extends CssTokenLocation {
  readonly kind: "function";
  readonly name: string;
}

export interface CssUrlToken extends CssTokenLocation {
  readonly kind: "url";
  readonly value: string;
}

export interface CssPunctuationToken extends CssTokenLocation {
  readonly kind:
    | "colon"
    | "semicolon"
    | "comma"
    | "open-paren"
    | "close-paren"
    | "open-bracket"
    | "close-bracket"
    | "open-brace"
    | "close-brace";
}

export interface CssDelimToken extends CssTokenLocation {
  readonly kind: "delim";
  readonly value: string;
}

export interface CssEofToken extends CssTokenLocation {
  readonly kind: "eof";
}

export type CssToken =
  | CssWhitespaceToken
  | CssCommentToken
  | CssIdentToken
  | CssAtKeywordToken
  | CssHashToken
  | CssStringToken
  | CssNumberToken
  | CssPercentageToken
  | CssDimensionToken
  | CssFunctionToken
  | CssUrlToken
  | CssPunctuationToken
  | CssDelimToken
  | CssEofToken;

export interface CssSourceInfo {
  readonly source: string;
  readonly byteOffsets: Uint32Array;
  readonly bytes: number;
}

export type InternalToken = CssToken & {
  readonly unitStart: number;
  readonly unitEnd: number;
};

export type SimpleTokenKind =
  | "whitespace"
  | "comment"
  | "ident"
  | "at-keyword"
  | "hash"
  | "string"
  | "function"
  | "url"
  | "colon"
  | "semicolon"
  | "comma"
  | "open-paren"
  | "close-paren"
  | "open-bracket"
  | "close-bracket"
  | "open-brace"
  | "close-brace"
  | "delim";

export interface ScanSuccess<Value> {
  readonly ok: true;
  readonly value: Value;
}

export interface ScanFailure {
  readonly ok: false;
  readonly error: CssParseError;
}

export type ScanResult<Value> = ScanSuccess<Value> | ScanFailure;

export interface ScannedToken {
  readonly token: InternalToken;
  readonly next: number;
}
