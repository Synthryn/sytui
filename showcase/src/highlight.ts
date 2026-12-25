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

interface Captures {
  readonly comment: string | undefined;
  readonly string: string | undefined;
  readonly jsxText: string | undefined;
  readonly number: string | undefined;
  readonly component: string | undefined;
  readonly word: string | undefined;
}

function tokenKind(captures: Captures): CodeToken["kind"] {
  if (captures.comment !== undefined) return "comment";
  if (captures.string !== undefined) return "string";
  if (captures.jsxText !== undefined) return "plain";
  if (captures.number !== undefined) return "number";
  if (captures.component !== undefined) return "tag";
  return captures.word !== undefined && KEYWORDS.has(captures.word) ? "keyword" : "plain";
}

/** Colours one line of TypeScript or TSX; it does not parse. */
function highlightLine(line: string): readonly CodeToken[] {
  const tokens: CodeToken[] = [];
  let last = 0;
  for (const match of line.matchAll(PATTERN)) {
    const [text, comment, string, jsxText, number, component, word] = match;
    if (match.index > last) tokens.push({ text: line.slice(last, match.index), kind: "plain" });
    const kind = tokenKind({ comment, string, jsxText, number, component, word });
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

/**
 * One source line as display rows no wider than `width` cells. A row breaks at the last space that
 * fits (else mid-word); continuation rows are indented two cells past the line's own indentation.
 */
export function wrapCode(line: string, width: number): readonly (readonly CodeToken[])[] {
  const tokens = highlightLine(line);
  const room = Math.max(8, width);
  if (line.length <= room) return [tokens];
  const indent = Math.min(line.length - line.trimStart().length + 2, Math.floor(room / 2));
  const rows: (readonly CodeToken[])[] = [];
  let start = 0;
  while (start < line.length) {
    const capacity = start === 0 ? room : room - indent;
    let end = Math.min(line.length, start + capacity);
    let next = end;
    if (end < line.length) {
      const space = line.lastIndexOf(" ", end);
      if (space > start + (start === 0 ? indent : 0)) {
        end = space;
        next = space + 1;
      }
    }
    rows.push(sliceTokens(tokens, start, end, start === 0 ? 0 : indent));
    start = next;
  }
  return rows;
}

export function sliceTokens(
  tokens: readonly CodeToken[],
  from: number,
  to: number,
  indent: number,
): readonly CodeToken[] {
  const slice: CodeToken[] = indent > 0 ? [{ text: " ".repeat(indent), kind: "plain" }] : [];
  let offset = 0;
  for (const token of tokens) {
    const text = token.text.slice(Math.max(0, from - offset), Math.max(0, to - offset));
    if (text !== "") slice.push({ text, kind: token.kind });
    offset += token.text.length;
  }
  return slice;
}

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: "grapheme" });
// shortcut: emoji and East Asian wide ranges only, use the engine's width table if it is exported.
const WIDE =
  /[\p{Emoji_Presentation}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u;

/** Terminal columns a line takes. */
export const cellWidth = (text: string): number =>
  [...GRAPHEMES.segment(text)].reduce((sum, { segment }) => sum + (WIDE.test(segment) ? 2 : 1), 0);

/** The columns `from` to `to` of a line; a wide character cut by an edge leaves a blank. */
export function clipCells(
  tokens: readonly CodeToken[],
  from: number,
  to: number,
): readonly CodeToken[] {
  const clipped: CodeToken[] = [];
  let column = 0;
  for (const token of tokens) {
    let text = "";
    for (const { segment } of GRAPHEMES.segment(token.text)) {
      const end = column + (WIDE.test(segment) ? 2 : 1);
      if (column >= from && end <= to) text += segment;
      else if (end > from && column < to)
        text += " ".repeat(Math.min(end, to) - Math.max(column, from));
      column = end;
    }
    if (text !== "") clipped.push({ text, kind: token.kind });
  }
  return clipped;
}
