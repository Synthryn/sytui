/** One coloured run of a source line. */
export interface CodeToken {
  readonly text: string;
  readonly kind: "plain" | "keyword" | "string" | "tag" | "comment" | "number";
}

const KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "const",
  "else",
  "export",
  "false",
  "from",
  "function",
  "if",
  "import",
  "let",
  "new",
  "null",
  "return",
  "true",
  "type",
  "undefined",
]);

// Order matters: comments and strings first, so their contents are never read as code; then JSX
// text between a tag's `>` and the next `<` on the line, so a child like `Save` is not a tag name.
const PATTERN =
  /(\/\/.*$)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(>[^<>{}]+(?=<))|(\b\d+(?:\.\d+)?\b)|(\b[A-Z][A-Za-z0-9]*\b)|(\b[a-z][A-Za-z0-9]*\b)/gu;

/** Splits one line of TypeScript or TSX into runs for display; it colours, it does not parse. */
export function highlightLine(line: string): readonly CodeToken[] {
  const tokens: CodeToken[] = [];
  let last = 0;
  for (const match of line.matchAll(PATTERN)) {
    const [text, comment, string, jsxText, number, component, word] = match;
    if (match.index > last) tokens.push({ text: line.slice(last, match.index), kind: "plain" });
    const kind: CodeToken["kind"] =
      comment !== undefined
        ? "comment"
        : string !== undefined
          ? "string"
          : jsxText !== undefined
            ? "plain"
            : number !== undefined
              ? "number"
              : component !== undefined
                ? "tag"
                : word !== undefined && KEYWORDS.has(word)
                  ? "keyword"
                  : "plain";
    tokens.push({ text, kind });
    last = match.index + text.length;
  }
  if (last < line.length) tokens.push({ text: line.slice(last), kind: "plain" });
  // Adjacent plain runs merge so a line costs as few text nodes as its colours need.
  const merged: CodeToken[] = [];
  for (const token of tokens) {
    const previous = merged.at(-1);
    if (previous !== undefined && previous.kind === token.kind) {
      merged[merged.length - 1] = { text: previous.text + token.text, kind: token.kind };
    } else merged.push(token);
  }
  return merged;
}
