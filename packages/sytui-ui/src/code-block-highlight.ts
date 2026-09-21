import { graphemeSegments } from "@sytui/controllers";

import {
  MAX_CODE_TOKEN_LENGTH,
  type CodeHighlighter,
  type CodeHighlighterContext,
  type CodeToken,
  type CodeTokenKind,
} from "./code-block-types.ts";

const CODE_HIGHLIGHTER_LIMIT_CODE = "sytui-code-highlighter-limit";

class CodeHighlighterLimitError extends RangeError {
  readonly code = CODE_HIGHLIGHTER_LIMIT_CODE;

  constructor(message: string) {
    super(message);
    this.name = "CodeHighlighterLimitError";
  }
}

/** Default syntax pass intentionally recognizes only bounded lexical forms. */
export const defaultCodeHighlighter: CodeHighlighter = (line, context) => {
  const tokens: CodeToken[] = [];
  const clusters = graphemeClusters(line);
  let clusterIndex = 0;
  let offset = 0;
  while (offset < line.length) {
    const source = line.slice(offset);
    const match = lexicalMatch(source);
    if (match === null) {
      const cluster = clusters[clusterIndex];
      if (cluster === undefined || cluster.start !== offset) {
        throw new RangeError("code highlighter could not preserve a grapheme boundary");
      }
      appendToken(tokens, { kind: "plain", text: cluster.text }, context.maxTokens);
      offset = cluster.end;
      clusterIndex += 1;
      continue;
    }
    appendToken(tokens, match, context.maxTokens);
    offset += match.text.length;
    while (clusters[clusterIndex] !== undefined && (clusters[clusterIndex]?.end ?? 0) <= offset) {
      clusterIndex += 1;
    }
  }
  return Object.freeze(tokens);
};

interface GraphemeCluster {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

interface LexicalMatch {
  readonly kind: CodeTokenKind;
  readonly text: string;
}

/** Highlight one bounded source line and validate provider output. */
export function highlightCodeLine(
  line: string,
  language: string,
  highlighter: CodeHighlighter | undefined,
  lineIndex: number,
  maxTokens: number,
): readonly CodeToken[] {
  const context = {
    ...(language.length === 0 ? {} : { language }),
    lineIndex,
    maxTokens,
    maxTokenLength: MAX_CODE_TOKEN_LENGTH,
  };
  return highlighter === undefined
    ? defaultCodeHighlighter(line, context)
    : invokeHighlighter(highlighter, line, context);
}

/** Build the safe plain-text fallback when a provider exhausts its budget. */
export function plainCodeTokens(line: string): readonly CodeToken[] {
  try {
    return Object.freeze(
      tokenParts(line, MAX_CODE_TOKEN_LENGTH).map((text) =>
        Object.freeze({ kind: "plain" as const, text }),
      ),
    );
  } catch (cause: unknown) {
    if (!(cause instanceof RangeError) && !(cause instanceof TypeError)) throw cause;
    // A single pathological grapheme can be larger than the token bound. The
    // budget receipt is already visible, so retain a safe prefix rather than
    // allowing fallback admission to rethrow the same limit error.
    return Object.freeze([
      { kind: "plain" as const, text: boundedText(line, MAX_CODE_TOKEN_LENGTH) },
    ]);
  }
}

function invokeHighlighter(
  highlighter: CodeHighlighter,
  line: string,
  context: CodeHighlighterContext,
): readonly CodeToken[] {
  let supplied: readonly CodeToken[];
  try {
    supplied = highlighter(line, context);
  } catch (cause: unknown) {
    if (isCodeHighlighterLimitError(cause)) throw cause;
    throw new Error(`code highlighter failed on line ${String(context.lineIndex + 1)}`, {
      cause,
    });
  }
  return admitTokens(supplied, line, context);
}

function admitTokens(
  supplied: readonly CodeToken[],
  line: string,
  context: CodeHighlighterContext,
): readonly CodeToken[] {
  if (!isReadonlyArray(supplied)) throw new RangeError("code highlighter must return an array");
  if (supplied.length > context.maxTokens) {
    throw new CodeHighlighterLimitError(
      `code highlighter exceeded ${String(context.maxTokens)} tokens`,
    );
  }
  const admitted: CodeToken[] = [];
  let reconstructed = "";
  for (let index = 0; index < supplied.length; index += 1) {
    const candidate: unknown = supplied[index];
    if (!isRecord(candidate) || typeof candidate.text !== "string") {
      throw new RangeError(`code highlighter token ${String(index)} is not text`);
    }
    const kind = tokenKind(candidate.kind);
    const text = candidate.text;
    if (candidate.className !== undefined && typeof candidate.className !== "string") {
      throw new RangeError("code token className must be a string");
    }
    const suppliedToken = supplied[index];
    if (suppliedToken === undefined) throw new RangeError("code highlighter token disappeared");
    const remaining = line.length - reconstructed.length;
    validateTokenText(text.length > remaining ? text.slice(0, Math.max(0, remaining)) : text);
    if (text.length > remaining) {
      throw new RangeError("code highlighter emitted text outside the source line");
    }
    reconstructed += text;
    const parts = tokenParts(text, context.maxTokenLength);
    for (const part of parts) {
      if (admitted.length >= context.maxTokens) {
        throw new CodeHighlighterLimitError(
          `code highlighter exceeded ${String(context.maxTokens)} tokens`,
        );
      }
      admitted.push(
        Object.freeze(
          suppliedToken.className === undefined
            ? { kind, text: part }
            : { kind, text: part, className: suppliedToken.className },
        ),
      );
    }
  }
  if (reconstructed !== line) {
    throw new RangeError("code highlighter must cover each source line exactly once");
  }
  return Object.freeze(admitted);
}

function lexicalMatch(source: string): LexicalMatch | null {
  const comment = /^(?:\/\/|#).*$/u.exec(source);
  if (comment !== null) return { kind: "comment", text: comment[0] };
  const string = /^(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*'|`(?:\\.|[^`\\\r\n])*`)/u.exec(
    source,
  );
  if (string !== null) return { kind: "string", text: string[0] };
  const number = /^(?:0x[\da-f]+|\d+(?:\.\d+)?)/iu.exec(source);
  if (number !== null) return { kind: "number", text: number[0] };
  const word = /^[\p{L}_$][\p{L}\p{N}_$\p{M}]*/u.exec(source);
  if (word !== null) {
    const kind: CodeTokenKind = CODE_KEYWORDS.has(word[0])
      ? "keyword"
      : /^\s*\(/u.test(source.slice(word[0].length))
        ? "function"
        : "plain";
    return { kind, text: word[0] };
  }
  const operator = /^(?:===|!==|=>|==|!=|<=|>=|&&|\|\||[=+*/%<>!&|^-])/u.exec(source);
  if (operator !== null) return { kind: "operator", text: operator[0] };
  const punctuation = /^[{}[\]();,.:]/u.exec(source);
  return punctuation === null ? null : { kind: "punctuation", text: punctuation[0] };
}

const CODE_KEYWORDS = new Set<string>([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "default",
  "else",
  "export",
  "extends",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "import",
  "in",
  "interface",
  "let",
  "new",
  "of",
  "return",
  "switch",
  "throw",
  "try",
  "type",
  "var",
  "while",
]);

export function appendToken(tokens: CodeToken[], token: CodeToken, maximum: number): void {
  validateTokenText(token.text);
  for (const part of tokenParts(token.text, MAX_CODE_TOKEN_LENGTH)) {
    const previous = tokens[tokens.length - 1];
    if (previous?.kind === token.kind && previous.className === token.className) {
      const merged = previous.text + part;
      if (merged.length <= MAX_CODE_TOKEN_LENGTH) {
        tokens[tokens.length - 1] = Object.freeze({ ...previous, text: merged });
        continue;
      }
    }
    if (tokens.length >= maximum)
      throw new CodeHighlighterLimitError(`code highlighter exceeded ${String(maximum)} tokens`);
    tokens.push(Object.freeze({ ...token, text: part }));
  }
}

function graphemeClusters(line: string): readonly GraphemeCluster[] {
  return graphemeSegments(line);
}

function validateTokenText(text: string): void {
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (
      codePoint === 0x1b ||
      codePoint === 0x0a ||
      codePoint === 0x0d ||
      codePoint === 0x2028 ||
      codePoint === 0x2029
    ) {
      throw new RangeError("code tokens cannot contain ANSI escapes or line breaks");
    }
  }
}

function tokenParts(text: string, maximum: number): readonly string[] {
  if (text.length <= maximum) return [text];
  const clusters = graphemeClusters(text);
  const parts: string[] = [];
  let current = "";
  for (const cluster of clusters) {
    if (cluster.text.length > maximum) {
      throw new CodeHighlighterLimitError(
        `code token grapheme exceeds ${String(maximum)} characters`,
      );
    }
    if (current.length > 0 && current.length + cluster.text.length > maximum) {
      parts.push(current);
      current = "";
    }
    current += cluster.text;
  }
  if (current.length > 0 || text.length === 0) parts.push(current);
  return parts;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isReadonlyArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

export function isCodeHighlighterLimitError(value: unknown): boolean {
  return (
    value instanceof CodeHighlighterLimitError ||
    (isRecord(value) && value.code === CODE_HIGHLIGHTER_LIMIT_CODE)
  );
}

function tokenKind(value: unknown): CodeTokenKind {
  switch (value) {
    case "plain":
    case "comment":
    case "keyword":
    case "string":
    case "number":
    case "operator":
    case "punctuation":
    case "function":
      return value;
    default:
      throw new RangeError("code highlighter emitted an unknown token kind");
  }
}

export function boundedText(value: string, maximum: number): string {
  let sanitized = "";
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    const replacement = isUnsafeCodePoint(codePoint) ? " " : character;
    if (sanitized.length + replacement.length > maximum) break;
    sanitized += replacement;
    if (sanitized.length === maximum) break;
  }
  return sanitized;
}

function isUnsafeCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0 && codePoint <= 0x08) ||
    codePoint === 0x0b ||
    codePoint === 0x0c ||
    (codePoint >= 0x0d && codePoint <= 0x1f) ||
    codePoint === 0x7f ||
    codePoint === 0x1b ||
    codePoint === 0x2028 ||
    codePoint === 0x2029
  );
}
